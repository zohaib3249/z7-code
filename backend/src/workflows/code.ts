import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { FlowPlace } from "../../../shared/workflows.ts";
import { git } from "../git/git.ts";
import { parseRemote } from "../git/remote.ts";
import { exec } from "../lib/exec.ts";
import { AppError } from "../lib/errors.ts";
import { realPath } from "../lib/realPath.ts";
import { isSecretPath } from "../tools/guards.ts";

const MAX_BRANCHES = 60;
/** Large files kept elsewhere are not fetched, and nobody can type a password. */
const QUIET = { GIT_LFS_SKIP_SMUDGE: "1" };

const UPLOAD = "--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack";

export interface Code {
  /** A clone of its own, with what is in no commit yet. */
  folder: string;
  branch: string;
  sha: string;
  before: string;
  title: string;
  author: string;
  unsaved: number;
  /** Environments of the branch's folder it starts with, like ".venv" and "node_modules". */
  envs: string[];
  /** That folder. */
  envsFrom: string;
  /** "owner/name", as GitHub calls it. */
  repo: string;
  main: string;
}

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);
/** A file of the repo, never what a link leads to outside of it. */
export function readIn(folder: string, path: string): string | null {
  const full = realPath(join(folder, path));
  if (!inside(full, realPath(folder))) return null;
  try {
    return readFileSync(full, "utf8");
  } catch {
    return null;
  }
}

/** Where a branch is worked on, else the opened folder. A folder on no branch is found by `checkoutIn`'s name for it. */
export const folderOf = async (root: string, branch: string): Promise<string> => (await foldersOf(root, true)).get(branch) ?? root;

/** So long is the name of a commit that a folder is on without a branch. */
const SHORT = 12;
/** The branch open in a folder, else the start of its commit; null = no repo or no commit. */
export async function checkoutIn(folder: string): Promise<string | null> {
  const branch = await branchIn(folder);
  if (branch !== null) return branch;
  const sha = (await git(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).stdout.trim();
  return sha === "" ? null : sha.slice(0, SHORT);
}
const isSha = (name: string) => new RegExp(`^[0-9a-f]{${SHORT}}$`).test(name);

/** The branches here, the one of the opened folder first, then as they were last worked on. `only` = nothing but this one. */
export async function placesOf(root: string, only?: string): Promise<FlowPlace[]> {
  const [refs, folders] = await Promise.all([git(root, ["for-each-ref", "refs/heads", "--sort=-committerdate", `--count=${MAX_BRANCHES}`, "--format=%(refname:short)"]), foldersOf(root)]);
  const names = refs.stdout.split("\n").filter(Boolean);
  const all = [...folders.keys()].filter((b) => !names.includes(b)).concat(names).filter((b) => only === undefined || b === only);
  const places = await Promise.all(all.map(async (branch): Promise<FlowPlace> => {
    const folder = folders.get(branch);
    return { branch, folder: folder === undefined ? null : folder === realPath(root) ? "own" : "copy", unsaved: folder === undefined ? 0 : (await unsavedIn(folder)).length };
  }));
  return [...places.filter((p) => p.folder === "own"), ...places.filter((p) => p.folder !== "own")];
}

/** Null = on none, or no repo. */
export const branchIn = async (folder: string): Promise<string | null> => (await git(folder, ["branch", "--show-current"])).stdout.trim() || null;

/** Branch → the folder it is worked on in. `detached`: those on no branch too, by the start of their commit; the first one wins. */
async function foldersOf(root: string, detached = false): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of (await git(root, ["worktree", "list", "--porcelain"])).stdout.split("\n\n")) {
    const folder = /^worktree (.+)$/m.exec(part)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(part)?.[1] ?? (detached && /^detached$/m.test(part) ? /^HEAD ([0-9a-f]+)$/m.exec(part)?.[1]?.slice(0, SHORT) : undefined);
    if (folder && branch && !/^prunable/m.test(part) && !out.has(branch)) out.set(branch, realPath(await worktreeOf(folder)));
  }
  return out;
}

/** A submodule's own checkout is listed by its git folder, which names where its files are. */
async function worktreeOf(folder: string): Promise<string> {
  if (existsSync(join(folder, ".git")) || !existsSync(join(folder, "config"))) return folder;
  const to = (await git(folder, ["config", "--file", join(folder, "config"), "core.worktree"])).stdout.trim();
  return to === "" ? folder : resolve(folder, to);
}

/** Files that are not as in the last commit. New ones that look like they hold a secret stay out. */
export async function unsavedIn(folder: string): Promise<string[]> {
  const [changed, fresh] = await Promise.all([git(folder, ["diff", "--name-only", "-z", "--no-renames", "--ignore-submodules", "HEAD"]), git(folder, ["ls-files", "-z", "--others", "--exclude-standard"])]);
  const list = (out: string) => out.split("\0").filter((p) => p !== "" && !p.endsWith("/"));
  return [...new Set([...list(changed.stdout), ...list(fresh.stdout).filter((p) => !isSecretPath(p))])];
}

/** The newest commit of each branch. */
export async function headsOf(root: string): Promise<Map<string, { sha: string; at: number }>> {
  const r = await git(root, ["for-each-ref", "refs/heads", "--format=%(objectname) %(committerdate:unix) %(refname:short)"]);
  return new Map(r.stdout.split("\n").filter(Boolean).map((l) => {
    const [sha, at, ...name] = l.split(" ");
    return [name.join(" "), { sha: sha!, at: Number(at) * 1000 }];
  }));
}

/** A clone of its own to run in: nothing a workflow does reaches the user's folder. */
export async function getCode(root: string, to: string, { branch, asCommitted, signal }: { branch: string; /** Without what is in no commit yet. */ asCommitted: boolean; signal: AbortSignal }): Promise<Code> {
  const run = async (cwd: string, args: string[]) => {
    const r = await git(cwd, args, { timeoutMs: null, signal, env: QUIET });
    if (r.code !== 0 && !signal.aborted) {
      console.error(`workflow: git ${args[0]} failed`, r.stderr.slice(-2000));
      throw new AppError("conflict", `The code of the branch “${branch}” could not be copied. Check that there is room on the disk, then run it again.`);
    }
    return r.stdout.trim();
  };
  const sha = (await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).stdout.trim() || (isSha(branch) ? (await git(root, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`])).stdout.trim() : "");
  if (sha === "") throw new AppError("not_found", `There is no branch “${branch}” with a commit on this computer. Pick another branch.`);
  mkdirSync(to, { recursive: true });
  await run(to, ["init", "-q", "-b", branch]);
  await run(to, ["fetch", "-q", "--no-tags", "--depth=2", UPLOAD, root, sha]);
  await run(to, ["checkout", "-q", "-f", "-B", branch, sha]);
  const about = (await run(to, ["log", "-1", "--format=%H%n%P%n%an%n%s"])).split("\n").slice(1);
  const origin = (await git(root, ["remote", "get-url", "origin"])).stdout.trim();
  const name = parseRemote(origin);
  if (name) await run(to, ["remote", "add", "origin", `https://${name.host}/${name.owner}/${name.name}.git`]);
  const main = (await git(root, ["symbolic-ref", "--short", "--quiet", "refs/remotes/origin/HEAD"])).stdout.trim().replace(/^origin\//, "");
  await run(to, ["update-ref", `refs/remotes/origin/${branch}`, sha]);

  let unsaved = 0;
  const folder = asCommitted ? undefined : (await foldersOf(root, true)).get(branch);
  for (const path of folder === undefined ? [] : await unsavedIn(folder)) {
    if (signal.aborted) break;
    const [from, dest] = [join(folder!, path), join(to, path)];
    const now = lstatSync(from, { throwIfNoEntry: false });
    if (now?.isDirectory()) continue; // a repo inside of it
    rmSync(dest, { recursive: true, force: true });
    if (now) {
      // What is in place of a folder now may be a file.
      if (!inside(realPath(dirname(dest)), realPath(to))) continue;
      mkdirSync(dirname(dest), { recursive: true });
      await cp(from, dest, { verbatimSymlinks: true });
    }
    unsaved += 1;
  }
  const envsFrom = folder ?? (await foldersOf(root, true)).get(branch) ?? root;
  const envs = await withEnvs(envsFrom, to, signal);
  return { folder: to, envs, envsFrom, branch, sha, before: about[0]?.split(" ")[0] || "0".repeat(sha.length), author: about[1] ?? "", title: about.slice(2).join(" "), unsaved, repo: name ? `${name.owner}/${name.name}` : `local/${basename(root)}`, main: main || "main" };
}

/** Folders a project installs its packages into; they are in no commit. */
const ENVS = [".venv", "venv", "node_modules"];
/**
 * What is installed in the folder the branch is worked in, so the run starts with it: an install only adds what is
 * missing or different, and needs no internet for the rest. A clone of its own, so the user's stays as it is.
 */
async function withEnvs(from: string, to: string, signal: AbortSignal): Promise<string[]> {
  const found: string[] = [];
  for (const name of ENVS) {
    if (signal.aborted) break;
    if (!lstatSync(join(from, name), { throwIfNoEntry: false })?.isDirectory() || lstatSync(join(to, name), { throwIfNoEntry: false })) continue;
    if (await cloneFolder(join(from, name), join(to, name), signal)) found.push(name);
  }
  return found;
}

/** A venv names its own folder in its scripts and activate files: in a copy they name the copy. `from` = where they may say it was. */
export function moveVenv(from: readonly string[], to: string): void {
  // The same folder can be named through a link (/var and /private/var on a Mac).
  const was = [...new Set(from.flatMap((f) => [f, realPath(f), f.replace(/^\/private(?=\/)/, "")]))].filter((f) => f !== to);
  for (const bin of ["bin", "Scripts"]) {
    const dir = join(to, bin);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = join(dir, name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 1_000_000) continue;
      const text = readFileSync(file, "latin1");
      const named = was.filter((f) => text.includes(f)).sort((a, b) => b.length - a.length);
      if (named.length === 0) continue;
      writeFileSync(file, named.reduce((t, f) => t.split(f).join(to), text), "latin1");
    }
  }
}

/** All earlier commits and the tags too, for a workflow that asks for them. */
export async function deepen(root: string, { folder, sha }: Code, signal: AbortSignal): Promise<void> {
  const shallow = (await git(root, ["rev-parse", "--is-shallow-repository"])).stdout.trim() === "true";
  await git(folder, ["fetch", "-q", "--tags", ...(shallow ? [] : ["--unshallow"]), UPLOAD, root, sha], { timeoutMs: null, signal, env: QUIET });
}

/** The whole folder once more. On a Mac that takes no room until something is changed. */
export async function cloneFolder(from: string, to: string, signal: AbortSignal): Promise<boolean> {
  mkdirSync(to, { recursive: true });
  if (process.platform === "win32") return copied(from, to);
  const r = await exec("cp", [process.platform === "darwin" ? "-cR" : "-R", `${from}/.`, to], { timeoutMs: null, signal });
  return r.code === 0;
}

/** A plain copy of all in a folder, for Windows, where there is no `cp`. Links stay links. */
export function copied(from: string, to: string): boolean {
  try {
    cpSync(from, to, { recursive: true, verbatimSymlinks: true, force: true });
    return true;
  } catch (err) {
    console.error("workflow: a folder could not be copied", err);
    return false;
  }
}
