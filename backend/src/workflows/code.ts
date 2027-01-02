import { cpSync, existsSync, lstatSync, mkdirSync, statSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { FlowEnv, FlowPlace } from "../../../shared/workflows.ts";
import { git } from "../git/git.ts";
import { parseRemote } from "../git/remote.ts";
import { exec } from "../lib/exec.ts";
import { AppError } from "../lib/errors.ts";
import { realPath } from "../lib/realPath.ts";
import { isSecretPath } from "../tools/guards.ts";
import { installed } from "./versions.ts";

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
  /** Environments it starts with, where they are in the code ("ecom-be/.venv", "node_modules"), and the folder each is a copy of. */
  envs: { name: string; from: string; kind: FlowEnv["kind"] }[];
  /** Picked by the user: their programs come first on the path. */
  picked: boolean;
  /** A Python or Node of this computer the user picked for the run. */
  use: { python?: string; node?: string };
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
export async function getCode(root: string, to: string, { branch, asCommitted, signal, envs: chosen = null }: { branch: string; /** Without what is in no commit yet. */ asCommitted: boolean; signal: AbortSignal; /** Folders of environments the user picked; null = those of the branch's folder. */ envs?: readonly string[] | null }): Promise<Code> {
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
  const envs = chosen === null ? await withEnvs(envsFrom, to, signal) : await withPicked(await folderList(root), chosen, to, signal);
  const use: Code["use"] = {};
  for (const path of chosen ?? []) if (statSync(path, { throwIfNoEntry: false })?.isFile()) use[/^python/i.test(basename(path)) ? "python" : "node"] = path;
  return { folder: to, envs, picked: chosen !== null, use, branch, sha, before: about[0]?.split(" ")[0] || "0".repeat(sha.length), author: about[1] ?? "", title: about.slice(2).join(" "), unsaved, repo: name ? `${name.owner}/${name.name}` : `local/${basename(root)}`, main: main || "main" };
}

/** Folders a project installs its packages into; they are in no commit. */
const ENVS = [".venv", "venv", "node_modules"];
/**
 * What is installed in the folder the branch is worked in, so the run starts with it: an install only adds what is
 * missing or different, and needs no internet for the rest. A clone of its own, so the user's stays as it is.
 */
async function withEnvs(from: string, to: string, signal: AbortSignal): Promise<Code["envs"]> {
  const found: Code["envs"] = [];
  for (const name of ENVS) {
    if (signal.aborted) break;
    if (!lstatSync(join(from, name), { throwIfNoEntry: false })?.isDirectory() || lstatSync(join(to, name), { throwIfNoEntry: false })) continue;
    if (await cloneFolder(join(from, name), join(to, name), signal)) found.push({ name, from: join(from, name), kind: name === "node_modules" ? "node" : "python" });
  }
  return found;
}

/** The folders of a repo: its own and those of its branches. */
async function folderList(root: string): Promise<string[]> {
  return [...new Set([root, ...(await foldersOf(root, true)).values()])];
}

/** Those the user picked, each at the same place in the code as in its own folder. One outside of the repo's folders is left out. */
async function withPicked(folders: readonly string[], chosen: readonly string[], to: string, signal: AbortSignal): Promise<Code["envs"]> {
  const found: Code["envs"] = [];
  for (const path of chosen) {
    if (signal.aborted) break;
    // The same folder can be named through a link (/var and /private/var on a Mac).
    const spellings = [path, realPath(path)];
    const home = folders.flatMap((f) => [f, realPath(f)]).filter((f) => spellings.some((p) => p.startsWith(f + sep))).sort((a, b) => b.length - a.length)[0];
    const kind = envKind(path);
    if (home === undefined || kind === null) continue;
    const name = relative(home, spellings.find((p) => p.startsWith(home + sep))!);
    if (lstatSync(join(to, name), { throwIfNoEntry: false })) rmSync(join(to, name), { recursive: true, force: true });
    mkdirSync(dirname(join(to, name)), { recursive: true });
    if (await cloneFolder(path, join(to, name), signal)) found.push({ name, from: path, kind });
  }
  return found;
}

const envKind = (path: string): FlowEnv["kind"] | null => {
  if (basename(path) === "node_modules") return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ? "node" : null;
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && lstatSync(join(path, "pyvenv.cfg"), { throwIfNoEntry: false })?.isFile() ? "python" : null;
};

/** Not looked into for environments: too big, or never one. */
const SKIP = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", ".next", "target", "__pycache__", ".cache"]);
const DEPTH = 3;
const MOST_ENVS = 40;

/** The Python and Node environments in the folders of a repo, to pick from for a run. `usual` = what a run starts with when nothing is picked. */
export async function envsOf(root: string, branch: string): Promise<{ envs: FlowEnv[]; usual: string[] }> {
  const branches = await foldersOf(root, true);
  const mine = branches.get(branch) ?? root;
  const whose = new Map<string, string>([[root, "the repo's folder"], ...[...branches].map(([b, f]) => [f, `branch ${b}`] as [string, string])]);
  const envs: FlowEnv[] = [];
  const look = (home: string, dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (envs.length >= MOST_ENVS) return;
      const path = join(dir, name);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
      const kind = envKind(path);
      if (kind !== null) envs.push({ path, kind, name: relative(home, path), label: kind === "python" ? `Python${pythonVersion(path)}` : "Node packages", where: whose.get(home)! });
      else if (depth < DEPTH && !SKIP.has(name) && !name.startsWith(".")) look(home, path, depth + 1);
    }
  };
  // The branch's own folder first.
  for (const home of [mine, ...[...whose.keys()].filter((f) => f !== mine)]) look(home, home, 1);
  // Then what is installed on this computer, to run with in place of what the workflow asks for.
  const shortHome = (p: string) => (p.startsWith(homedir() + sep) ? `~${p.slice(homedir().length)}` : p);
  for (const kind of ["python", "node"] as const) for (const i of await installed(kind)) envs.push({ path: i.program, kind, name: shortHome(i.program), label: `${kind === "python" ? "Python" : "Node"} ${i.version}`, where: "Installed on this computer", installed: true });
  return { envs, usual: ENVS.map((n) => join(mine, n)).filter((p) => envKind(p) !== null) };
}

function pythonVersion(venv: string): string {
  try {
    const v = /^version(?:_info)?\s*=\s*([\d.]+)/m.exec(readFileSync(join(venv, "pyvenv.cfg"), "utf8"))?.[1];
    return v === undefined ? "" : ` ${v.split(".").slice(0, 2).join(".")}`;
  } catch {
    return "";
  }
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
