import { lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { cp } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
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

/** Where a branch is worked on, else the opened folder. */
export const folderOf = async (root: string, branch: string): Promise<string> => (await foldersOf(root)).get(branch) ?? root;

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

/** Branch → the folder it is worked on in. */
async function foldersOf(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of (await git(root, ["worktree", "list", "--porcelain"])).stdout.split("\n\n")) {
    const folder = /^worktree (.+)$/m.exec(part)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(part)?.[1];
    if (folder && branch && !/^prunable/m.test(part)) out.set(branch, realPath(folder));
  }
  return out;
}

/** Files that are not as in the last commit. New ones that look like they hold a secret stay out. */
async function unsavedIn(folder: string): Promise<string[]> {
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
  const sha = (await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).stdout.trim();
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
  const folder = asCommitted ? undefined : (await foldersOf(root)).get(branch);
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
  return { folder: to, branch, sha, before: about[0]?.split(" ")[0] || "0".repeat(sha.length), author: about[1] ?? "", title: about.slice(2).join(" "), unsaved, repo: name ? `${name.owner}/${name.name}` : `local/${root.split("/").pop()}`, main: main || "main" };
}

/** All earlier commits and the tags too, for a workflow that asks for them. */
export async function deepen(root: string, { folder, sha }: Code, signal: AbortSignal): Promise<void> {
  const shallow = (await git(root, ["rev-parse", "--is-shallow-repository"])).stdout.trim() === "true";
  await git(folder, ["fetch", "-q", "--tags", ...(shallow ? [] : ["--unshallow"]), UPLOAD, root, sha], { timeoutMs: null, signal, env: QUIET });
}

/** The whole folder once more. On a Mac that takes no room until something is changed. */
export async function cloneFolder(from: string, to: string, signal: AbortSignal): Promise<boolean> {
  mkdirSync(to, { recursive: true });
  const r = await exec("cp", [process.platform === "darwin" ? "-cR" : "-R", `${from}/.`, to], { timeoutMs: null, signal });
  return r.code === 0;
}
