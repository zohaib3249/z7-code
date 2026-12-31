import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { AppError } from "../lib/errors.ts";
import type { ExecOptions, ExecResult } from "../lib/exec.ts";
import { realPath } from "../lib/realPath.ts";
import { stampOf } from "../lib/stamp.ts";
import { Together } from "../lib/together.ts";
import { gitProblem } from "./access.ts";
import { git } from "./git.ts";
import { comesBack } from "./inside.ts";

// Repos inside a repo: its submodules, and others that lie in its folder. `git worktree add` leaves their folders empty, so
// a chat's copy gets a worktree of each of them in the same place. The user's own ones are only read; git data is shared.

/** How far down they are looked for; again from each one that is found. Submodules are found at any depth. */
const DEPTH = 3;
const MOST = 30;
/** So many folders are looked at in one go; then others have their turn. */
const AT_ONCE = 200;
/** Of so many repos it is remembered what is in their folders. */
const REMEMBERED = 40;

/** One of them in a chat's copy. */
export interface InnerCopy {
  branch: string;
  /** The branch did not exist before. */
  isNew: boolean;
  /** The branch it goes back into, and the commit it began at. */
  baseBranch: string | null;
  baseSha: string | null;
  /** The last commit its merged pull request had. */
  merged?: string;
}

const isRepo = (folder: string) => existsSync(join(folder, ".git"));
const isFolder = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const read = (file: string) => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

/** The git data of this one worktree, with its index. */
export function gitFolderOf(folder: string): string {
  const own = join(folder, ".git");
  const to = /^gitdir: (.+)$/m.exec(isFolder(own) ? "" : read(own))?.[1];
  return to === undefined ? own : resolve(folder, to);
}

/** The branch that is open there; null = none. */
export async function branchAt(folder: string): Promise<string | null> {
  const head = isRepo(folder) ? read(join(gitFolderOf(folder), "HEAD")) : "";
  if (/^[0-9a-f]{40,64}$/.test(head)) return null;
  const name = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
  // A newer kind of repo keeps it elsewhere and says so with this name.
  if (name !== undefined && name !== ".invalid") return name;
  return (await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;
}

/** Where the git data of a folder lies: the same for all worktrees of one repo. */
export function gitDataOf(folder: string): string {
  const dir = gitFolderOf(folder);
  const common = read(join(dir, "commondir"));
  return realPath(common === "" ? dir : resolve(dir, common));
}

const remotes = new Map<string, { stamp: string; at: number; text: string }>();
/** Settings may take in other files, which are not looked at here. */
const REMOTES_MS = 30_000;

/** The addresses of its remotes, as `git config` writes them. Read again when the settings of the repo or of the user are others. */
export async function remotesIn(root: string): Promise<string> {
  const data = isRepo(root) ? gitDataOf(root) : null;
  const files = data === null ? [] : [join(data, "config"), join(gitFolderOf(root), "config.worktree"), process.env.GIT_CONFIG_GLOBAL ?? join(homedir(), ".gitconfig"), join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "git/config")].map(stampOf);
  const stamp = files.map((f) => f.text).join("\n");
  const known = remotes.get(root);
  if (known && files.length > 0 && known.stamp === stamp && Date.now() - known.at < REMOTES_MS) return known.text;
  const r = await git(root, ["config", "--get-regexp", "^remote\\..*\\.url$"], { timeoutMs: 10_000 });
  // 1 = there is none.
  if ((r.code === 0 || r.code === 1) && files.length > 0 && !files.some((f) => f.fresh)) remember(remotes, root, { stamp, at: Date.now(), text: r.stdout }, REMEMBERED * 4);
  return r.stdout;
}

/** What stood in a folder, and its mark then. */
interface Listed {
  stamp: string;
  /** Those that may hold repos. */
  folders: readonly string[];
  isRepo: boolean;
}
const listed = new Map<string, ReadonlyMap<string, Listed>>();
const submodules = new Map<string, { stamp: string; paths: readonly string[] }>();
const looks = new Together<readonly string[]>();
/** The one kept last stands last. */
function remember<T>(all: Map<string, T>, key: string, what: T, most: number): void {
  all.delete(key);
  all.set(key, what);
  if (all.size > most) all.delete(all.keys().next().value!);
}

/** The places of submodules, whether they are filled or not. They stand in git's index, so it is only read when that is another one. */
export async function submodulesOf(root: string): Promise<string[]> {
  if (!isRepo(root)) return [];
  const { text: stamp, fresh } = stampOf(join(gitFolderOf(root), "index"));
  const known = submodules.get(root);
  if (known && stamp !== "" && known.stamp === stamp) return [...known.paths];
  const r = await git(root, ["ls-files", "-s", "-z"], { maxBytes: 256 * 1024 * 1024 });
  const paths = r.stdout.split("\0").filter((l) => l.startsWith("160000 ")).map((l) => l.slice(l.indexOf("\t") + 1));
  if (r.code === 0 && stamp !== "" && !fresh) remember(submodules, root, { stamp, paths }, REMEMBERED * 4);
  return paths;
}

/**
 * Asks for the submodules of each repo it finds, by its path; null = a moment to breathe. A folder is only read again when
 * something in it came or went, also `.git`: else one look at its time is enough.
 */
function* search(root: string): Generator<string | null, string[], readonly string[]> {
  if (!isRepo(root)) return [];
  const before = listed.get(root);
  const now = new Map<string, Listed>();
  const found = new Set<string>();
  let looked = 0;
  const list = (at: string): Listed | null => {
    const path = join(root, at);
    const { text: stamp, fresh } = stampOf(path);
    let mine = before?.get(at);
    if (!mine || mine.stamp !== stamp) {
      try {
        const entries = readdirSync(path, { withFileTypes: true });
        mine = { stamp, folders: entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !comesBack(e.name)).map((e) => e.name), isRepo: entries.some((e) => e.name === ".git") && isRepo(path) };
      } catch {
        return null;
      }
    }
    if (!fresh) now.set(at, mine);
    return mine;
  };
  function* look(repo: string, over: readonly string[]): Generator<string | null, void, readonly string[]> {
    if (found.size >= MOST) return;
    const more = yield repo;
    const mine = new Set(more.map((path) => under(repo, path)).filter((rel) => isRepo(join(root, rel))));
    function* walk(folders: readonly string[], at: string, depth: number): Generator<null, void, unknown> {
      for (const name of folders) {
        if (++looked % AT_ONCE === 0) yield null;
        const rel = under(at, name);
        // The last ones are not looked into.
        const inIt = depth < DEPTH ? list(rel) : null;
        if (inIt ? inIt.isRepo : isRepo(join(root, rel))) mine.add(rel);
        else if (inIt) yield* walk(inIt.folders, rel, depth + 1);
      }
    }
    yield* walk(list(repo)?.folders ?? [], repo, 1);
    for (const rel of mine) {
      const data = gitDataOf(join(root, rel));
      // A worktree of the repo itself is no repo of its own.
      if (found.has(rel) || over.includes(data)) continue;
      found.add(rel);
      yield* look(rel, [...over, data]);
    }
  }
  yield* look("", [gitDataOf(root)]);
  remember(listed, root, now, REMEMBERED);
  return [...found].sort();
}

/** Repos in this repo's folder, by their path in it, the outer ones first. */
export async function innerRepos(root: string): Promise<string[]> {
  const found = await looks.run(root, async () => {
    const all = search(root);
    let step = all.next();
    while (!step.done) {
      if (step.value === null) await new Promise((r) => setImmediate(r));
      step = all.next(step.value === null ? [] : await submodulesOf(join(root, step.value)));
    }
    return step.value;
  });
  return [...found];
}

/** The ones that are here, without asking git. */
export function innerHere(root: string): string[] {
  const all = search(root);
  let step = all.next();
  while (!step.done) step = all.next([]);
  return step.value;
}

/** For Claude: which folders are repos of their own. "" = none. */
export function innerText(root: string): string {
  const inner = innerHere(root);
  const away = [...read(join(root, ".gitmodules")).matchAll(/^\s*path = (.+)$/gm)].map((m) => m[1]!.trim()).filter((rel) => !isRepo(join(root, rel)));
  const on = (rel: string) => {
    const dir = gitFolderOf(join(root, rel));
    return /^ref: refs\/heads\/(.+)$/.exec(read(join(dir, "HEAD")))?.[1] ?? null;
  };
  const lines: string[] = [];
  if (inner.length > 0) lines.push(`These folders are git repos of their own: ${inner.map((rel) => `${rel} (${on(rel) === null ? "on no branch" : `branch ${on(rel)}`})`).join(", ")}. Commit a change in the repo its file lies in, with \`git -C <folder>\`. Which version of them this repo points to stays as it is, unless you are asked or the rules here say so; then run \`git update-index --no-assume-unchanged <folder>\` before you add it.${inner.some((rel) => on(rel) === null) ? " Where there is no branch, make one named like this chat's before you commit." : ""}`);
  if (away.length > 0) lines.push(`${list(away)}: ${away.length === 1 ? "a repo" : "repos"} of ${away.length === 1 ? "its" : "their"} own, without code here. If it is needed, clone it into its folder, its address is in .gitmodules, and tell the user.`);
  return lines.join("\n");
}

/** The repo inside `root` that a file lies in, seen from there; "" = none. Read without git, so it can be asked often. */
export function innerOf(root: string, path: string): string {
  for (let at = path; at.startsWith(root + sep); at = dirname(at)) if (isRepo(at)) return at.slice(root.length + 1);
  return "";
}

/** Submodules whose code is not on this computer: their folders are empty. */
export async function emptyInner(root: string): Promise<string[]> {
  const all = await submodulesOf(root);
  for (const rel of await innerRepos(root)) all.push(...(await submodulesOf(join(root, rel))).map((p) => `${rel}/${p}`));
  return all.filter((rel) => !isRepo(join(root, rel)));
}

/** The repo a file is in: "" = the outer one, which also says to which commit of the others it points. */
export const repoOf = (path: string, inner: readonly string[]): string => inner.reduce((best, rel) => (rel.length > best.length && path.startsWith(`${rel}/`) ? rel : best), "");
export const within = (path: string, rel: string): string => (rel === "" ? path : path.slice(rel.length + 1));
export const under = (rel: string, path: string): string => (rel === "" ? path : `${rel}/${path}`);
/** Those that lie in this one, seen from it. */
export const partsIn = (rel: string, inner: readonly string[]): string[] => (rel === "" ? [...inner] : inner.filter((r) => r.startsWith(`${rel}/`)).map((r) => within(r, rel)));
/** So git leaves them alone: what is in them is theirs, and which commit of them belongs to the outer repo is for the user to say. */
export const without = (inner: readonly string[]): string[] => inner.map((rel) => `:(exclude,literal)${rel}`);
/** The same for `git add`: it fails when an ignored one is named, and leaves that out by itself. */
export async function withoutAdd(root: string, inner: readonly string[]): Promise<string[]> {
  if (inner.length === 0) return [];
  const ignored = new Set((await git(root, ["check-ignore", "-z", "--stdin"], { input: inner.map((rel) => `${rel}\0`).join("") })).stdout.split("\0"));
  return without(inner.filter((rel) => !ignored.has(rel)));
}

/** What the app knows of a repo by its folder; `Branches` has it. */
export interface RepoTools {
  sha(root: string, ref: string): Promise<string | null>;
  remote(root: string): Promise<{ name: string } | null>;
  mainBranch(root: string): Promise<string | null>;
  /** Gets one branch from GitHub, if it is there. */
  fetchBranch(root: string, branch: string, signal: AbortSignal | undefined): Promise<void>;
  /** Git that may have to fetch big files. */
  online(root: string, args: string[], options: Omit<ExecOptions, "cwd">): Promise<ExecResult>;
}

const NO_LFS = ["-c", "filter.lfs.process=", "-c", "filter.lfs.smudge=", "-c", "filter.lfs.required=false"];

export interface FillInput {
  root: string;
  copy: { path: string; branch: string; isNew: boolean };
  known: Readonly<Record<string, InnerCopy>>;
  /** The copy was just made, or made again. */
  fresh: boolean;
  /** What is made, right away: a branch of ours is never taken for one of the user's later. */
  keep: (rel: string, made: InnerCopy) => void;
  /** Said before; not again with every message. */
  told: Set<string>;
  signal?: AbortSignal | undefined;
}

/** Puts the code of the repos inside into a copy. Quick when all of it is there. The result is for the user. */
export async function fillInner(tools: RepoTools, { root, copy, known, fresh, keep, told, signal }: FillInput): Promise<string[]> {
  const inner = await innerRepos(root);
  const isNews = (rel: string) => !told.has(join(copy.path, rel)) && told.add(join(copy.path, rel)) !== undefined;
  const notes: string[] = [];
  const filled: string[] = [];
  const taken: string[] = [];
  const begun: { rel: string; on: string }[] = [];
  for (const rel of inner) {
    const [from, to] = [join(root, rel), join(copy.path, rel)];
    if (isRepo(to)) continue;
    const outer = repoOf(rel, inner);
    const [mine, theirs] = [await git(join(copy.path, outer), ["ls-files", "-s", "-z", "--", `:(literal)${within(rel, outer)}`]), await git(join(root, outer), ["ls-files", "-s", "-z", "--", `:(literal)${within(rel, outer)}`])];
    const [is, was] = [mine.stdout, theirs.stdout].map((s) => s.startsWith("160000 "));
    // This branch has no such submodule, it has files of its own there, or the plain repo was taken out of the copy.
    if (mine.code !== 0 || (was && !is) || (!is && (mine.stdout !== "" || (known[rel] !== undefined && !fresh)))) continue;
    const head = await tools.sha(from, "HEAD");
    if (head === null) continue;
    const isFree = (lstatSync(to, { throwIfNoEntry: false }) === undefined || isFolder(to)) && namesIn(to).every((name) => PACKAGES_IN.has(name));
    if (!isFree && !isHalfway(copy.path, to)) {
      taken.push(rel);
      continue;
    }
    const on = (await git(from, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim() || null;
    const cutOff = isHalfway(copy.path, to) ? known[rel] : undefined;
    if (!cutOff) {
      await dropHalf(from, copy.path, to);
      // Its folder was deleted by hand; git still has the branch open there.
      if (namesIn(to).length === 0) await rm(to, { recursive: true, force: true });
      if (!existsSync(to)) await forgetAt(from, to);
    }
    const made = cutOff ? { inner: cutOff, note: null, fromUser: false } : await branchFor(tools, from, copy, known[rel], { head, on }, signal);
    keep(rel, made.inner);
    if (made.note) notes.push(`In ${rel} ${made.note}`);
    const failed = await putIn(tools, from, copy.path, to, made.inner.branch, signal);
    if (failed === "taken") {
      await dropBranch(from, made.inner);
      taken.push(rel);
      continue;
    }
    if (failed !== null) {
      if (is) mkdirSync(to, { recursive: true });
      if (signal?.aborted) throw new AppError("conflict", "Stopped.");
      if (gitProblem(failed) === "space") throw new AppError("internal", `There is no room left on this computer for the files of ${rel}. Free some space, then try again.`);
      console.error(`could not fill ${to} (exit ${failed.code}): ${failed.stderr.slice(0, 500)}`);
      notes.push(`The files of ${rel} could not be put into this chat's folder, so it is not whole. Send another message to try again.`);
      continue;
    }
    filled.push(rel);
    const named = /^160000 ([0-9a-f]+)/.exec(mine.stdout)?.[1];
    if (made.fromUser && named !== undefined && named !== head) begun.push({ rel, on: on ?? "no branch" });
  }
  if (!fresh && filled.length > 0) notes.unshift(`The code of ${list(filled)} was missing in this chat's folder. It is there now.`);
  const inTheWay = taken.filter(isNews);
  if (inTheWay.length > 0) notes.push(takenText(inTheWay));
  const away = (await emptyInner(copy.path)).filter((rel) => !inner.includes(rel)).filter(isNews);
  if (away.length > 0) notes.push(`${list(away)} ${away.length === 1 ? "is a repo of its own that is not on this computer, so its folder is empty here. If its code is needed, ask for it in this chat." : "are repos of their own that are not on this computer, so their folders are empty here. If their code is needed, ask for it in this chat."}`);
  if (begun.length > 0) notes.push(`${list(begun.map((b) => b.rel))} ${begun.length === 1 ? "starts" : "start"} from what is open in your folder (${list([...new Set(begun.map((b) => b.on))])}), not from the ${begun.length === 1 ? "version" : "versions"} ${basename(root)} itself points to.`);
  return notes;
}

const takenText = (taken: readonly string[]) => `${list(taken)} ${taken.length === 1 ? "is a repo of its own, but its folder in this chat holds" : "are repos of their own, but their folders in this chat hold"} other files, so ${taken.length === 1 ? "its" : "their"} code was not put there. Start a new chat to have all of it, or move those files away and send another message.`;

/** The submodules' places in the outer repo stay as they are when an agent commits everything. */
export async function holdPointers(copyPath: string): Promise<void> {
  for (const rel of ["", ...(await innerRepos(copyPath))]) {
    const at = join(copyPath, rel);
    const all = (await submodulesOf(at)).filter((p) => isRepo(join(at, p)));
    if (all.length > 0) await git(at, ["update-index", "--assume-unchanged", "-z", "--stdin"], { input: all.map((p) => `${p}\0`).join("") });
  }
}

/** The chat's branch in this repo. The user's own branches stay where they are. */
async function branchFor(tools: RepoTools, root: string, copy: FillInput["copy"], known: InnerCopy | undefined, { head, on }: { head: string; on: string | null }, signal: AbortSignal | undefined): Promise<{ inner: InnerCopy; note: string | null; fromUser: boolean }> {
  const { sha } = tools;
  const make = async (args: string[]) => {
    const r = await git(root, ["branch", ...args]);
    if (r.code !== 0) {
      console.error(`could not make a branch in ${root} (exit ${r.code}): ${r.stderr.slice(0, 500)}`);
      throw new AppError("internal", `Git could not make a branch in ${basename(root)}. Check that no other git program is busy in it, then try again.`);
    }
  };
  const open = new Set((await worktreesOf(root)).map((w) => w.branch));
  if (known && !open.has(known.branch) && (await sha(root, `refs/heads/${known.branch}`)) !== null) return { inner: known, note: null, fromUser: false };
  const [remote, main] = [await tools.remote(root), await tools.mainBranch(root)];
  const wanted = copy.branch;
  const there = remote && `refs/remotes/${remote.name}/${wanted}`;
  let here = await sha(root, `refs/heads/${wanted}`);
  if (here === null && there && !copy.isNew && (await sha(root, there)) === null) await tools.fetchBranch(root, wanted, signal);
  const away = there && (await sha(root, there));
  if (wanted !== main && !open.has(wanted) && (here ?? away)) {
    if (here === null) await make(["--track", "--end-of-options", wanted, there!]);
    here ??= away!;
    const start = main && ((remote && (await sha(root, `refs/remotes/${remote.name}/${main}`))) ?? (await sha(root, `refs/heads/${main}`)));
    const fork = start ? (await git(root, ["merge-base", start, here])).stdout.trim() || null : null;
    return { inner: { branch: wanted, isNew: false, baseBranch: main, baseSha: fork }, note: null, fromUser: false };
  }
  const start = here ?? away ?? head;
  const name = await freeName(root, wanted);
  await make(["--no-track", "--end-of-options", name, start]);
  const from = here ?? away ? wanted : on;
  const goesInto = from !== null && remote && (await sha(root, `refs/remotes/${remote.name}/${from}`)) !== null ? from : (main ?? from);
  const note = name === wanted ? null : `the branch of this chat is called ${name}: ${here ?? away ? `${wanted} itself ${open.has(wanted) ? "is open in another folder of yours" : "is the main branch there"}` : "its name does not fit beside the branches there"}.`;
  return { inner: { branch: name, isNew: true, baseBranch: goesInto, baseSha: start }, note, fromUser: (here ?? away) === null };
}

/** Git takes no "a" beside "a/b", nor two that differ only in case. */
async function freeName(root: string, name: string): Promise<string> {
  const r = await git(root, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"]);
  const taken = r.stdout.split("\n").filter(Boolean).map((ref) => ref.replace(/^refs\/heads\/|^refs\/remotes\/[^/]+\//, "").toLowerCase());
  const start = taken.some((t) => name.toLowerCase().startsWith(`${t}/`)) ? name.replaceAll("/", "-") : name;
  for (let n = 1, tried = start; ; tried = `${start}-${++n}`) {
    const low = tried.toLowerCase();
    if (!taken.some((t) => t === low || t.startsWith(`${low}/`) || low.startsWith(`${t}/`))) return tried;
  }
}

/** What an older copy may have got before it had the code. It stays as it is, and the code comes around it. */
const PACKAGES_IN = new Set([".venv", "venv", "node_modules"]);
const namesIn = (folder: string) => (isFolder(folder) ? readdirSync(folder) : []);

/** Where the files are made ready, beside the copy. Always the same for one folder, so what was cut off is found again. */
const halfOf = (copyPath: string, to: string) => {
  const outer = join(dirname(copyPath), `.inner-${createHash("sha256").update(to).digest("hex").slice(0, 24)}`);
  return { outer, half: join(outer, basename(to)), ready: join(outer, "ready") };
};

/** One was cut off while its files were being moved in. */
const isHalfway = (copyPath: string, to: string) => existsSync(halfOf(copyPath, to).ready);

/**
 * All files are made ready beside the copy first. Then they are moved in, and `.git` last: a folder without it does not
 * count as filled, and the next time goes on from there. What is in the folder already is never touched.
 * Null = its files are there. "taken" = something is in the way, and the folder is as it was.
 */
async function putIn(tools: RepoTools, root: string, copyPath: string, to: string, branch: string, signal: AbortSignal | undefined): Promise<ExecResult | "taken" | null> {
  const { outer, half, ready } = halfOf(copyPath, to);
  if (!existsSync(ready)) {
    await dropHalf(root, copyPath, to);
    const options = { timeoutMs: null, ...(signal === undefined ? {} : { signal }) };
    const add = (before: string[]) => tools.online(root, [...before, "worktree", "add", "--quiet", "--end-of-options", half, branch], options);
    mkdirSync(outer, { recursive: true });
    let r = await add([]);
    if (r.code !== 0 && !signal?.aborted && gitProblem(r) !== "space") {
      await dropHalf(root, copyPath, to);
      mkdirSync(outer, { recursive: true });
      // Most likely the big files: a program for them that fails has many ways to say so.
      r = await add(NO_LFS);
    }
    if (r.code !== 0) {
      await dropHalf(root, copyPath, to);
      return r;
    }
    const coming = new Set(readdirSync(half));
    for (const name of namesIn(to)) {
      const ignored = await git(half, ["check-ignore", "-q", "--", isFolder(join(to, name)) ? `${name}/` : name]);
      if (coming.has(name) || ignored.code !== 0) {
        await dropHalf(root, copyPath, to);
        return "taken";
      }
    }
    writeFileSync(ready, "");
  }
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(half)) {
    if (name === ".git") continue;
    // Somebody put it there since: that one stays, and git shows the difference.
    if (!lstatSync(join(to, name), { throwIfNoEntry: false })) renameSync(join(half, name), join(to, name));
  }
  renameSync(join(half, ".git"), join(to, ".git"));
  await git(root, ["worktree", "repair", "--end-of-options", to]);
  await git(to, ["update-index", "-q", "--refresh"]);
  await rm(outer, { recursive: true, force: true, maxRetries: 3 });
  return null;
}

async function dropHalf(root: string, copyPath: string, to: string): Promise<void> {
  const { outer, half } = halfOf(copyPath, to);
  await forgetAt(root, half);
  await rm(outer, { recursive: true, force: true, maxRetries: 3 });
  await forgetAt(root, half);
}

// ---------- the end of a copy ----------

async function worktreesOf(root: string): Promise<{ path: string; branch: string | null }[]> {
  const r = await git(root, ["worktree", "list", "--porcelain", "-z"]);
  return r.stdout.split("\0\0").filter(Boolean).map((block) => {
    const of = (word: string) => block.split("\0").find((l) => l.startsWith(`${word} `))?.slice(word.length + 1);
    const path = of("worktree") ?? "";
    // Git names a submodule's own folder by its git data.
    return { path: path === gitDataOf(root) ? root : path, branch: of("branch")?.replace("refs/heads/", "") ?? null };
  });
}

/** What git knows of this one folder, and the folder. */
const forgetAt = (root: string, path: string) => git(root, ["worktree", "remove", "--force", "--force", "--end-of-options", path], { timeoutMs: null });

/**
 * A copy goes away, or is gone: so do the worktrees in it, from the repos they belong to. Whoever asks has looked that
 * nothing in them gets lost. A branch the app made and nobody committed to goes too; every other one stays.
 */
export async function removeInner(root: string, copyPath: string, known: Readonly<Record<string, InnerCopy>>): Promise<void> {
  const at = realPath(copyPath);
  for (const rel of (await innerRepos(root)).reverse()) {
    const from = join(root, rel);
    for (const { path } of await worktreesOf(from)) if (path !== from && realPath(path).startsWith(at + sep)) await forgetAt(from, path);
    await dropHalf(from, copyPath, join(copyPath, rel));
    if (known[rel]) await dropBranch(from, known[rel]);
  }
}

/** A branch the app made and nobody committed to. */
async function dropBranch(root: string, { branch, isNew, baseSha }: InnerCopy): Promise<void> {
  const ref = `refs/heads/${branch}`;
  if (!isNew || baseSha === null || (await worktreesOf(root)).some((w) => w.branch === branch)) return;
  // Only while it is still where it began: git itself compares.
  if (await isElsewhere(root, baseSha, ref)) await git(root, ["update-ref", "-d", ref, baseSha]);
}

/** It is also in another branch than this one, by default the one that is open there. */
export async function isElsewhere(root: string, sha: string, but?: string): Promise<boolean> {
  const mine = but ?? (await git(root, ["symbolic-ref", "--quiet", "HEAD"])).stdout.trim();
  const r = await git(root, ["for-each-ref", "--format=%(refname)", `--contains=${sha}`, "refs/heads", "refs/remotes"]);
  return r.stdout.split("\n").some((ref) => ref !== "" && ref !== mine);
}

/** The user's folder was moved. */
export async function repairInner(root: string, copies: readonly string[]): Promise<void> {
  for (const rel of await innerRepos(root)) {
    const paths = copies.map((c) => join(c, rel)).filter((p) => statSync(join(p, ".git"), { throwIfNoEntry: false })?.isFile());
    if (paths.length > 0) await git(join(root, rel), ["worktree", "repair", "--end-of-options", ...paths]);
  }
}

export function list(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
