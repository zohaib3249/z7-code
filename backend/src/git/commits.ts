import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ChangedFile, CommitFile, InnerState, CommitResult, CommitState, LogPage, PastCommit, TextAt, WorkFile } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { exec, type ExecResult } from "../lib/exec.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { Together } from "../lib/together.ts";
import { isSecretPath } from "../tools/guards.ts";
import type { Editing } from "../workspace/editing.ts";
import type { ChatFiles } from "../workspace/files.ts";
import { MAX_TEXT, plainLines, readText } from "../workspace/textFile.ts";
import type { Branches } from "./branches.ts";
import { lockedGit } from "../lib/lock.ts";
import { git } from "./git.ts";
import { gitFolderOf, innerRepos, partsIn, repoOf, under, within, withoutAdd } from "./inner.ts";
import { inMark, NO_SECRETS, type Snapshots } from "./snapshots.ts";

const SHOWN = 2000;
const PAGE = 50;
/** A repo's own checks may run at every commit. */
const COMMIT_MS = 15 * 60_000;
const SHA = /^[0-9a-f]{40,64}$/;
const [RS, US] = ["\x1e", "\x1f"];

export interface CommitsDeps {
  store: ChatStore;
  files: ChatFiles;
  editing: Editing;
  snapshots: Snapshots;
  branches: Pick<Branches, "remoteAt">;
  changes: Changes;
}

/** The user's own git in a chat's folder: what goes into the next commit, committing, and what was before. As the user, not as an agent. */
export class Commits {
  private readonly deps: CommitsDeps;
  private readonly lock = new KeyedLock();
  private readonly states = new Together<CommitState>();

  constructor(deps: CommitsDeps) {
    this.deps = deps;
  }

  /** Asked by the page of the code, the review and the changes at once. */
  state(threadId: string): Promise<CommitState> {
    return this.states.run(threadId, () => this.look(threadId));
  }

  private async look(threadId: string): Promise<CommitState> {
    const root = this.deps.files.folderOf(threadId);
    const inner = await innerRepos(root);
    const one = async (rel: string) => {
      const at = join(root, rel);
      const { branch, head, files } = await this.status(at, partsIn(rel, inner));
      return { state: { path: rel, head, branch, unsent: await this.unsent(at, await this.deps.branches.remoteAt(at), head), going: await this.going(at) }, its: files };
    };
    const [{ state: { path: _, ...outer }, its: files }, ...others] = (await Promise.all(["", ...inner].map(one))) as [Awaited<ReturnType<typeof one>>, ...Awaited<ReturnType<typeof one>>[]];
    const thread = this.deps.store.getThread(threadId)!;
    const repos: InnerState[] = [];
    for (const { state, its } of others) {
      const { path } = state;
      repos.push(state);
      for (const f of its) files.push({ ...f, path: under(path, f.path), from: f.from === null ? null : under(path, f.from) });
    }
    return { ...outer, chatBranch: thread.workspaceKind === "existing" ? null : thread.branch, files: files.slice(0, SHOWN), more: Math.max(0, files.length - SHOWN), inner: repos };
  }

  private async unsent(root: string, remote: string | null, head: string | null): Promise<number | null> {
    return remote === null || head === null ? null : Number((await git(root, ["rev-list", "--count", "HEAD", "--not", `--remotes=${remote}`])).stdout.trim());
  }

  /** The folder of one of the chat's repos; "" = the outer one. */
  async repoAt(threadId: string, repo: string): Promise<{ at: string; inner: string[] }> {
    const root = this.deps.files.folderOf(threadId);
    const inner = await innerRepos(root);
    if (repo !== "" && !inner.includes(repo)) throw new AppError("not_found", "This repo is no longer in the chat's folder. Reload the page to see how it is now.");
    return { at: join(root, repo), inner: partsIn(repo, inner) };
  }

  /** Paths by the repo they are in, as that one names them. */
  async byRepo(root: string, paths: readonly string[]): Promise<{ rel: string; at: string; inner: string[]; paths: string[] }[]> {
    const inner = await innerRepos(root);
    const all = new Map<string, string[]>();
    for (const p of paths) all.set(repoOf(p, inner), [...(all.get(repoOf(p, inner)) ?? []), p]);
    return [...all].map(([rel, mine]) => ({ rel, at: join(root, rel), inner: partsIn(rel, inner), paths: mine.map((p) => within(p, rel)) }));
  }

  /** Into the next commit, or out of it again. */
  async stage(threadId: string, paths: readonly string[], on: boolean): Promise<void> {
    await this.change(threadId, async (root) => {
      for (const repo of await this.byRepo(root, paths)) await this.stageIn(repo, on);
    });
  }

  async stageIn({ at, inner, paths }: { at: string; inner: readonly string[]; paths: readonly string[] }, on: boolean): Promise<void> {
    const all = await this.withOldNames(at, inner, paths);
    if (all.length === 0) return;
    const input = all.map((p) => `${p}\0`).join("");
    const from = ["--pathspec-from-file=-", "--pathspec-file-nul"];
    const r = on
      ? await literal(at, ["add", "-A", ...from], input)
      : (await this.head(at)) === null
        ? await literal(at, ["rm", "--cached", "--quiet", "--force", ...from], input)
        : await literal(at, ["restore", "--staged", ...from], input);
    if (r.code !== 0) throw failed(r, "The list was not changed. Try again.");
  }

  /** Back to what the next commit has, or to the last commit. What git does not know goes to the Trash. */
  async discard(threadId: string, paths: readonly string[]): Promise<void> {
    const { files, editing } = this.deps;
    const fresh: string[] = [];
    await this.change(threadId, async (root) => {
      const repos = await this.byRepo(root, paths);
      const known: { rel: string; at: string; paths: string[] }[] = [];
      for (const { rel, at, inner, paths: mine } of repos) {
        const now = new Map((await this.status(at, inner)).files.map((f) => [f.path, f]));
        const its: string[] = [];
        for (const path of mine) {
          const f = now.get(path);
          if (!f?.now) continue;
          if (f.clash) throw new AppError("conflict", `“${under(rel, path)}” was changed on both sides. Pick what stays in the file itself, then put it into the commit.`);
          if (f.unknown) fresh.push(under(rel, path));
          else its.push(path);
        }
        if (its.length > 0) known.push({ rel, at, paths: its });
      }
      for (const { rel, at, paths: its } of known) {
        const r = await literal(at, ["restore", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], its.map((p) => `${p}\0`).join(""));
        if (r.code !== 0) throw failed(r, "The changes were not thrown away. Try again.");
        this.deps.snapshots.byUser(threadId, its.map((p) => under(rel, p)));
      }
    });
    for (const path of fresh) if (files.locate(files.folderOf(threadId), path) !== null) await editing.trash(threadId, path);
  }

  /** `head` = the last commit the page knows: a second click, or somebody else's commit, makes no commit by mistake. `all` = everything that is different. `same` tells whether what goes in is still what the user saw. */
  async commit(threadId: string, message: string, { all, head, repo = "", same }: { all: boolean; head: string | null; repo?: string; same?: (at: string) => Promise<boolean> }): Promise<CommitResult> {
    if (message.trim() === "") throw new AppError("bad_request", "Write in a few words what this commit changes.");
    return this.change(threadId, async () => {
      const { at: root, inner } = await this.repoAt(threadId, repo);
      const before = await this.status(root, inner);
      if (before.head !== head) throw new AppError("conflict", "Something was committed meanwhile. Look at the list again, then commit what is left.");
      if (before.files.some((f) => f.clash)) throw new AppError("conflict", "Some files were changed on both sides. Pick what stays in each of them and put them into the commit first.");
      if (same && !(await same(root))) throw new AppError("conflict", "What is accepted changed after it was shown, so nothing was committed. Look at it once more, then commit.");
      if ((await git(root, ["var", "GIT_AUTHOR_IDENT"])).code !== 0) return { state: "who" };
      if (all) {
        const but = await withoutAdd(root, inner);
        for (const args of [["-u", ...(inner.length === 0 ? [] : ["--", ".", ...but])], ["-A", "--", ".", ...NO_SECRETS, ...but]]) {
          const r = await git(root, ["add", ...args], { timeoutMs: null });
          if (r.code !== 0) throw failed(r, "The files could not be put into the commit. Try again.");
        }
      }
      if ((await git(root, ["diff", "--cached", "--quiet"])).code === 0 && (await this.going(root)) !== "merge") throw new AppError("conflict", "There is nothing to commit.");
      const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" };
      const r = await exec(...lockedGit(["-c", "core.fsmonitor=false", "commit", "--quiet", "--cleanup=whitespace", "-F", "-"], env), { cwd: root, env, input: message.trim(), timeoutMs: COMMIT_MS, apart: true });
      const now = await this.head(root);
      if (r.code !== 0 && now === head) {
        if (/index\.lock/.test(r.stderr)) throw failed(r, "");
        // Most often a check the repo runs before every commit. Its words are for the user.
        return { state: "refused", words: r.timedOut ? "It took longer than 15 minutes." : lastLines(`${r.stdout}\n${r.stderr}`) };
      }
      return { state: "done", sha: now!, left: all ? before.files.filter((f) => f.unknown && f.secret).length : 0 };
    });
  }

  /** Who the user is, for commits in this repo. */
  async setWho(threadId: string, name: string, email: string, repo = ""): Promise<void> {
    const [n, e] = [name.trim(), email.trim()];
    if (n === "" || /[<>\n\0]/.test(n)) throw new AppError("bad_request", "Write your name without < and >.");
    if (!/^[^\s<>@]+@[^\s<>@]+$/.test(e)) throw new AppError("bad_request", "This is not an email address. Check it.");
    const { at: root } = await this.repoAt(threadId, repo);
    for (const [key, value] of [["user.name", n], ["user.email", e]] as const) if ((await git(root, ["config", key, value])).code !== 0) throw new AppError("conflict", "Your name could not be saved in this repo. Try again.");
  }

  // ---------- what was before ----------

  /** Of one file, or of a repo: "" = the outer one. */
  async log(threadId: string, path: string | null, skip: number, repo = ""): Promise<LogPage> {
    const rel = path === null ? repo : repoOf(path, await innerRepos(this.deps.files.folderOf(threadId)));
    const { at: root } = await this.repoAt(threadId, rel);
    if ((await this.head(root)) === null) return { commits: [], more: false, start: null };
    const format = `--format=${RS}%H${US}%an${US}%aI${US}%s${US}%b${US}`;
    const r = await git(root, ["log", "-z", format, `--max-count=${PAGE + 1}`, `--skip=${skip}`, ...(path === null ? [] : ["--follow", "-M", "--name-status", "--", within(path, rel)])], { env: { GIT_LITERAL_PATHSPECS: "1" } });
    if (r.code !== 0) throw failed(r, "The history could not be read. Try again.");
    const remote = await this.deps.branches.remoteAt(root);
    const unsent = new Set(remote === null ? [] : (await git(root, ["rev-list", "--max-count=2000", "HEAD", "--not", `--remotes=${remote}`])).stdout.split("\n"));
    const commits = r.stdout.split(RS).slice(1).map((record): PastCommit => {
      const [sha = "", author = "", at = "", subject = "", body = "", rest = ""] = record.split(US);
      const tokens = rest.split("\0").map((t) => t.replace(/^\n/, "")).filter((t) => t !== "");
      const [file] = path === null ? [] : filesOf(tokens);
      return { sha, author, at, subject, body: body.trim(), unsent: unsent.has(sha), file: file ? inRepo(rel, file) : null };
    });
    return { commits: commits.slice(0, PAGE), more: commits.length > PAGE, start: inMark(await this.deps.snapshots.startOf(threadId), rel) };
  }

  async filesIn(threadId: string, sha: string, repo = ""): Promise<{ files: CommitFile[] }> {
    if (!SHA.test(sha)) throw new AppError("bad_request", "This commit is not there.");
    const r = await git((await this.repoAt(threadId, repo)).at, ["diff-tree", "--no-commit-id", "--root", "-r", "-M", "--diff-merges=first-parent", "--name-status", "-z", sha]);
    if (r.code !== 0) throw new AppError("not_found", "This commit is no longer there.");
    return { files: filesOf(r.stdout.split("\0").filter((t) => t !== "")).slice(0, SHOWN).map((f) => inRepo(repo, f)) };
  }

  /** A file as it was: "head", "staged", "start" (of the branch), a commit, or a commit and "^" for the one before it. */
  async textAt(threadId: string, path: string, at: string): Promise<TextAt> {
    const folder = this.deps.files.folderOf(threadId);
    const rel = repoOf(path, await innerRepos(folder));
    const root = join(folder, rel);
    if (isSecretPath(path)) return { state: "secret" };
    const place = at === "head" ? "HEAD" : at === "staged" ? "" : at === "start" ? (inMark(await this.deps.snapshots.startOf(threadId), rel) ?? "HEAD") : at;
    if (at !== "head" && at !== "staged" && at !== "start" && !SHA.test(at.replace(/\^$/, ""))) throw new AppError("bad_request", "This version is not there.");
    const name = `${place}:${within(path, rel)}`;
    const size = await git(root, ["cat-file", "-s", name]);
    if (size.code !== 0) return { state: "none" };
    if (Number(size.stdout) > MAX_TEXT) return { state: "huge" };
    const r = await git(root, ["cat-file", "blob", name], { encoding: "latin1" });
    if (r.code !== 0) return { state: "binary" };
    const read = readText(Buffer.from(r.stdout, "latin1"));
    return read ? { state: "text", text: plainLines(read.text) } : { state: "binary" };
  }

  // ----------

  /** One at a time in a folder; the pages are told afterwards. */
  async change<T>(threadId: string, work: (root: string) => Promise<T>): Promise<T> {
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is in the archive. Bring it back to change its files.");
    const root = this.deps.files.folderOf(threadId);
    return this.lock.run(root, async () => {
      try {
        return await work(root);
      } finally {
        this.deps.changes.tell("files");
      }
    });
  }

  async head(root: string): Promise<string | null> {
    return (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).stdout.trim() || null;
  }

  private async going(root: string): Promise<CommitState["going"]> {
    const dir = existsSync(join(root, ".git")) ? gitFolderOf(root) : (await git(root, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
    if (existsSync(join(dir, "MERGE_HEAD"))) return "merge";
    if (existsSync(join(dir, "rebase-merge")) || existsSync(join(dir, "rebase-apply"))) return "rebase";
    return existsSync(join(dir, "CHERRY_PICK_HEAD")) || existsSync(join(dir, "REVERT_HEAD")) ? "other" : null;
  }

  /** A moved file is two paths for git. */
  private async withOldNames(root: string, inner: readonly string[], paths: readonly string[]): Promise<string[]> {
    const from = new Map((await this.status(root, inner)).files.map((f) => [f.path, f.from]));
    return paths.filter((p) => from.has(p)).flatMap((p) => (from.get(p) ? [p, from.get(p)!] : [p]));
  }

  /** Repos inside it are not looked into. That they moved on is no change of this one, until it is put into the next commit. */
  async status(root: string, inner: readonly string[] = []): Promise<{ branch: string | null; head: string | null; files: WorkFile[] }> {
    const r = await git(root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--find-renames", ...(inner.length === 0 ? [] : ["--ignore-submodules=dirty"])], { timeoutMs: 120_000, maxBytes: 128 * 1024 * 1024 });
    if (r.code !== 0) throw failed(r, "What is different could not be read. Try again.");
    const parts = r.stdout.split("\0");
    let [branch, head]: (string | null)[] = [null, null];
    const files: WorkFile[] = [];
    for (let i = 0; i < parts.length; i++) {
      const line = parts[i]!;
      const word = line[0];
      if (line.startsWith("# branch.oid ")) head = SHA.test(line.slice(13)) ? line.slice(13) : null;
      else if (line.startsWith("# branch.head ")) branch = line.slice(14) === "(detached)" ? null : line.slice(14);
      else if (word === "?") files.push(file(line.slice(2), null, "?", "?"));
      else if (word === "1" || word === "2" || word === "u") {
        const path = line.split(" ").slice(word === "1" ? 8 : word === "2" ? 9 : 10).join(" ");
        files.push(file(path, word === "2" ? parts[++i]! : null, line[2]!, line[3]!, word === "u"));
      }
    }
    const own = files.flatMap((f) => (!inner.includes(f.path.replace(/\/$/, "")) ? [f] : f.staged === null ? [] : [{ ...f, now: null }]));
    return { branch, head, files: own };
  }
}

const inRepo = (rel: string, f: CommitFile): CommitFile => ({ ...f, path: under(rel, f.path), from: f.from === null ? null : under(rel, f.from) });

const KINDS: Record<string, ChangedFile["kind"]> = { A: "new", "?": "new", D: "deleted", R: "moved", C: "new" };
const kindOf = (sign: string): ChangedFile["kind"] => KINDS[sign[0]!] ?? "changed";
const file = (path: string, from: string | null, x: string, y: string, clash = false): WorkFile => ({ path, from, staged: clash || x === "." || x === "?" ? null : kindOf(x), now: clash ? "changed" : y === "." ? null : kindOf(y), unknown: x === "?", clash, secret: isSecretPath(path) });

/** From "M", path, "R100", from, to, … */
function filesOf(tokens: string[]): CommitFile[] {
  const files: CommitFile[] = [];
  for (let i = 0; i < tokens.length; ) {
    const sign = tokens[i++]!;
    const from = /^[RC]/.test(sign) ? tokens[i++]! : null;
    const path = tokens[i++];
    if (path !== undefined) files.push({ path, from, kind: kindOf(sign), secret: isSecretPath(path) });
  }
  return files;
}

export const literal = (root: string, args: string[], input: string | Buffer) => git(root, args, { input, env: { GIT_LITERAL_PATHSPECS: "1" }, timeoutMs: null });

export function failed(r: ExecResult, words: string): AppError {
  if (/index\.lock/.test(r.stderr)) return new AppError("conflict", "Git is busy in this folder, maybe because a chat is committing. Wait a moment, then try again.");
  console.error(`git failed (exit ${r.code}): ${r.stderr.slice(0, 500)}`);
  return new AppError("conflict", words);
}

function lastLines(text: string): string {
  const lines = text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, "").replace(/.*\r(?!\n)/g, "").split("\n").map((l) => l.trimEnd());
  return lines.join("\n").trim().split("\n").slice(-60).join("\n").slice(-8000);
}
