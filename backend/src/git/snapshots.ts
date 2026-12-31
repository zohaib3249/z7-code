import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { ChangedFile, ChangeList, DiffLine, FileDiff, UndoResult } from "../../../shared/work.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Run, Thread } from "../chats/types.ts";
import { OLD_REFS } from "../lib/oldName.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { isPlainFolder } from "../lib/folders.ts";
import type { ExecResult } from "../lib/exec.ts";
import { KeyedLock } from "../lib/keyedLock.ts";
import { Together } from "../lib/together.ts";
import { isSecretPath } from "../tools/guards.ts";
import { chatsAt } from "../workspace/chatsAt.ts";
import type { Copy } from "./branches.ts";
import { cutLine } from "./lines.ts";
import { mayBeWhole } from "./whole.ts";
import { git } from "./git.ts";
import { branchAt, gitDataOf, gitFolderOf, innerRepos, partsIn, repoOf, under, within, withoutAdd } from "./inner.ts";

const SHOWN_FILES = 1000;
const SHOWN_LINES = 3000;
/** So many names of changed files go to Claude. */
const TOLD_FILES = 40;
const MAX_PATCH = 4 * 1024 * 1024;
/** What a checkpoint may take; a slow one is left out rather than holding up the chat. */
const CHECKPOINT_MS = 30_000;
const OBJECTS_MAX_AGE_MS = 60 * 60_000;
const MOST_KNOWN = 1000;
const QUIET_DIFF = ["--no-color", "--no-ext-diff", "--no-textconv"];
/** Never copied into git's store: files with passwords that git does not know yet. */
export const NO_SECRETS = [".env", ".env.*", "*.env", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.ppk", "*.kdbx", "id_rsa*", "id_ed25519*", "id_ecdsa*", "id_dsa*", ".netrc", ".git-credentials", "credentials.json", "client_secret*.json", "service-account*.json", "service_account*.json"].map((n) => `:(exclude,icase,glob)**/${n}`);
const AS_US = { GIT_AUTHOR_NAME: "z7-code", GIT_AUTHOR_EMAIL: "z7-code@localhost", GIT_COMMITTER_NAME: "z7-code", GIT_COMMITTER_EMAIL: "z7-code@localhost" };

interface State {
  tree: string;
  /** Holds the same as `tree`, with what git knows of the files on disk. */
  index: string;
  env: NodeJS.ProcessEnv;
}

/**
 * How a folder is or was, repos inside it included, as one word: a commit or tree of the repo, and one of each repo inside,
 * `<sha>,<path>=<sha>`. Every repo keeps its own: none may name something that only another one has.
 */
const MARK = /^[0-9a-f]{40,64}(,[^,=.]+=[0-9a-f]{40,64})*$/;
const markOf = (all: ReadonlyMap<string, string>): string => [...all].map(([rel, sha]) => (rel === "" ? sha : `${encodeURIComponent(rel).replaceAll(".", "%2E")}=${sha}`)).join(",");
const partsOf = (mark: string): Map<string, string> => new Map(mark.split(",").map((p) => (p.includes("=") ? [decodeURIComponent(p.split("=")[0]!), p.split("=")[1]!] : ["", p])));
/** What a mark says of one repo; "" = the outer one. */
export const inMark = (mark: string | null, rel: string): string | null => (mark === null ? null : (partsOf(mark).get(rel) ?? null));

export interface SnapshotsDeps {
  store: ChatStore;
  changes: Changes;
  dataDir: string;
  copyAt: (path: string) => Copy | null;
  /** The same for a repo inside: where its branch goes back into and began. */
  innerBase?: (folder: string, rel: string) => Promise<{ branch: string | null; sha: string | null }>;
}

/**
 * What is in a chat's folder: compared with where its branch began, kept before and after every answer, and put
 * back. The user's own index, branch and commits are never touched; everything goes through an index of ours.
 */
export class Snapshots {
  private readonly deps: SnapshotsDeps;
  private readonly lock = new KeyedLock();
  /** Lists that are asked for and not begun yet, by chat: whoever asks meanwhile gets the same one. */
  private readonly coming = new Map<string, Promise<Omit<ChangeList, "others">>>();
  private readonly folder: string;
  private readonly stand = new Map<string, string>();
  private readonly begins = new Together<string>();

  constructor(deps: SnapshotsDeps) {
    this.deps = deps;
    this.folder = join(deps.dataDir, "snapshots");
  }

  /** Call once at start-up. */
  sweep(): void {
    rmSync(this.folder, { recursive: true, force: true });
  }

  // ---------- before and after an answer ----------

  /** Never throws: without one the answer goes on, and only "Undo" is missing. */
  async capture(run: Run, folder: string, kind: "before" | "after"): Promise<void> {
    // Asked in there, git would answer for a repo further up.
    if (isPlainFolder(folder)) return;
    try {
      await this.lock.run(folder, async () => {
        const { store } = this.deps;
        if (!store.getThread(run.threadId)) return;
        const ref = `refs/z7/checkpoints/${run.threadId}/${run.ordinal}-${kind}`;
        const shas = await this.each(folder, async (at, rel, inner) => {
          const sha = await this.commit(at, await this.state(at, true, CHECKPOINT_MS, inner));
          await must(git(at, ["update-ref", ref, sha]));
          return sha;
        });
        const mark = markOf(shas);
        const before = kind === "after" ? (store.getRun(run.id)?.checkpointBefore ?? null) : null;
        const files = before === null ? [] : (await this.compare(folder, before, mark)).slice(0, 500);
        store.addCheckpoint({ threadId: run.threadId, runId: run.id, kind, gitRef: ref, commitSha: mark, files: files.map(({ path, kind: how, additions, deletions }) => ({ path, kind: how, additions, deletions })) });
      });
    } catch (err) {
      console.error(`no checkpoint ${kind} run ${run.id}`, err);
    }
  }

  /** Stands for what is in the folder now. */
  async treeOf(folder: string): Promise<string> {
    if (isPlainFolder(folder)) throw new Error("a folder without git has no trees");
    return this.lock.run(folder, async () => markOf(await this.each(folder, async (at, _, inner) => (await this.state(at, false, CHECKPOINT_MS, inner)).tree)));
  }

  /**
   * The repo of a folder and those inside it, side by side. One inside that can't be read is left out; the rest still
   * counts.
   */
  private async each<T>(folder: string, work: (at: string, rel: string, inner: string[]) => Promise<T>): Promise<Map<string, T>> {
    const inner = await innerRepos(folder);
    const all = await Promise.all([
      work(folder, "", inner).then((of) => ["", of] as const),
      ...inner.map((rel) =>
        work(join(folder, rel), rel, partsIn(rel, inner)).then(
          (of) => [rel, of] as const,
          (err: unknown) => void console.error(`could not read the repo ${join(folder, rel)}`, err),
        ),
      ),
    ]);
    return new Map(all.filter((one) => one !== undefined));
  }

  /** Files that are different now. Null = how they were is not known any more. */
  async changedSince(folder: string, sha: string): Promise<string[] | null> {
    try {
      if (!existsSync(folder) || !(await this.knows(folder, sha))) return null;
      return (await this.compare(folder, sha, await this.treeOf(folder))).map((f) => f.path);
    } catch (err) {
      console.error("could not look what changed", err);
      return null;
    }
  }

  /** Lines added and taken out between two of them. */
  async linesBetween(folder: string, a: string, b: string): Promise<number> {
    if (a === b) return 0;
    return (await this.compare(folder, a, b)).reduce((n, f) => n + f.additions + f.deletions, 0);
  }

  /** The chat is deleted. */
  async forget(threadId: string, folder: string | null): Promise<void> {
    if (folder === null || !existsSync(folder) || isPlainFolder(folder)) return;
    await this.each(folder, async (at) => {
      const refs = (await git(at, ["for-each-ref", "--format=%(refname)", `refs/z7/checkpoints/${threadId}`, `${OLD_REFS}/checkpoints/${threadId}`])).stdout.split("\n").filter(Boolean);
      for (const ref of refs) await git(at, ["update-ref", "-d", ref]);
    });
  }

  /** For Claude: what the user took back since its last answer. */
  undoneNote(run: Run): string | null {
    const { db } = this.deps.store;
    const rows = db
      .prepare(
        `SELECT i.text FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? AND r.undone_at IS NOT NULL
         AND r.undone_at > COALESCE((SELECT MAX(started_at) FROM runs WHERE thread_id = r.thread_id AND ordinal < ?), '') ORDER BY r.ordinal`,
      )
      .all(run.threadId, run.ordinal) as { text: string }[];
    if (rows.length === 0) return null;
    const about = rows.map((r) => `"${r.text.replace(/\s+/g, " ").slice(0, 100)}"`).join(", ");
    return `<note>The user took back the file changes you made for ${about}. They are no longer in the files. Read a file again before you change it.</note>`;
  }

  /** What the user changes while Claude is working can't be told apart from Claude's own changes later, so it is written down. */
  byUser(threadId: string, paths: readonly string[]): void {
    const { db } = this.deps.store;
    const add = db.prepare(
      `INSERT OR IGNORE INTO changed_by_user (thread_id, path) SELECT t.id, ? FROM threads t JOIN threads mine ON mine.id = ? AND mine.worktree_path = t.worktree_path
       WHERE EXISTS (SELECT 1 FROM runs r WHERE r.thread_id = t.id AND r.status IN ('starting', 'running', 'waiting'))`,
    );
    for (const path of paths) if (!isSecretPath(path)) add.run(path, threadId);
  }

  /** For Claude: files that are different from how it left them. Asked once the checkpoint before `run` is there; it is told once. */
  async changedNote(run: Run, folder: string): Promise<string | null> {
    const { store } = this.deps;
    const { db } = store;
    const paths = new Set((db.prepare("DELETE FROM changed_by_user WHERE thread_id = ? RETURNING path").all(run.threadId) as { path: string }[]).map((r) => r.path));
    const last = db.prepare("SELECT checkpoint_after AS sha FROM runs WHERE thread_id = ? AND ordinal < ? AND started_at IS NOT NULL ORDER BY ordinal DESC LIMIT 1").get(run.threadId, run.ordinal) as { sha: string | null } | undefined;
    const now = store.getRun(run.id)?.checkpointBefore ?? null;
    try {
      if (last?.sha && now !== null && (await this.knows(folder, last.sha))) for (const f of await this.compare(folder, last.sha, now)) if (!isSecretPath(f.path)) paths.add(f.path);
    } catch (err) {
      console.error(`could not look what changed before run ${run.id}`, err);
    }
    if (paths.size === 0) return null;
    const all = [...paths].sort();
    const names = all.slice(0, TOLD_FILES).map((p) => JSON.stringify(p)).join(", ");
    return `<note>These files were changed since you last worked on them, by the user or in another chat on this branch: ${names}${all.length > TOLD_FILES ? ` and ${all.length - TOLD_FILES} more` : ""}. Read a file again before you change it, and keep what was changed.</note>`;
  }

  /**
   * Take back what one answer changed, or put it there again. Later changes in other places stay. Nothing else may
   * change the folder meanwhile; the caller sees to that.
   */
  async undo(threadId: string, runId: string, { back, overlap }: { back: boolean; overlap: "ask" | "keep" | "undo" }): Promise<UndoResult> {
    const { store, changes } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const run = store.getRun(runId);
    const folder = thread.worktreePath;
    if (!run || run.threadId !== threadId || folder === null || !existsSync(folder)) throw new AppError("not_found", "The files of this answer are no longer there.");
    if (back === (run.undoneAt === null)) return { done: true, overlaps: [], files: 0 };
    const before = run.checkpointBefore;
    const after = run.checkpointAfter ?? this.nextBefore(run);
    if (before === null || after === null || !(await this.knows(folder, before)) || !(await this.knows(folder, after))) throw new AppError("conflict", "How the files were before this answer was not kept, so it can't be taken back by itself. Ask Claude to undo it.");
    const [from, to] = back ? [before, after] : [after, before];
    return this.lock.run(folder, async () => {
      const [a, b] = [partsOf(from), partsOf(to)];
      const plans: { at: string; now: State; wanted: string }[] = [];
      const overlaps: string[] = [];
      let files = 0;
      const inner = await innerRepos(folder);
      for (const [rel, was] of a) {
        const other = b.get(rel);
        // Nothing of this answer in it, or it was not there yet.
        if (other === undefined || (rel !== "" && !(await this.differ(join(folder, rel), was, other)))) continue;
        const at = join(folder, rel);
        const now = await this.state(at, true, null, partsIn(rel, inner));
        const nowSha = await this.commit(at, now);
        // Kept, so nothing is ever lost.
        await must(git(at, ["update-ref", `refs/z7/checkpoints/${threadId}/${run.ordinal}-undo`, nowSha]));
        const merged = await git(at, ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", `--merge-base=${was}`, nowSha, other], { timeoutMs: null });
        if (merged.code !== 0 && merged.code !== 1) throw gitFailed(merged);
        const [tree, ...rest] = merged.stdout.split("\0");
        const mine = [...new Set(rest.filter(Boolean))];
        overlaps.push(...mine.map((p) => under(rel, p)));
        if (overlaps.length > 0 && overlap === "ask") continue;
        const wanted = mine.length === 0 ? tree! : await this.settle(at, tree!, overlap === "keep" ? now.tree : other, mine);
        files += (await this.compareIn(at, now.tree, wanted, now.env)).length;
        plans.push({ at, now, wanted });
      }
      if (overlaps.length > 0 && overlap === "ask") return { done: false, overlaps, files: 0 };
      const done: typeof plans = [];
      for (const p of plans) {
        const r = await git(p.at, ["read-tree", "-m", "-u", p.now.tree, p.wanted], { env: p.now.env, timeoutMs: null });
        if (r.code !== 0) {
          // All of it or nothing.
          for (const d of done.reverse()) await git(d.at, ["read-tree", "-m", "-u", d.wanted, d.now.tree], { env: d.now.env, timeoutMs: null });
          throw new AppError("conflict", "The files changed while this was going on, so nothing was taken back. Try again.");
        }
        done.push(p);
      }
      store.setUndone(run.id, !back);
      changes.tell("files", chatsAt(store.db, [folder]));
      return { done: true, overlaps: [], files };
    });
  }

  private async differ(folder: string, a: string, b: string): Promise<boolean> {
    return (await git(folder, ["diff-tree", "--quiet", a, b])).code !== 0;
  }

  /** The merged tree with these files as they are in `source`. */
  private async settle(folder: string, tree: string, source: string, files: string[]): Promise<string> {
    const index = this.pathFor(folder, "merge");
    rmSync(index, { force: true });
    const env = { GIT_INDEX_FILE: index };
    await must(git(folder, ["read-tree", tree], { env }));
    for (const file of files) {
      const entry = (await must(git(folder, ["ls-tree", "-z", source, "--", `:(literal)${file}`]))).stdout.split("\0")[0];
      const [, mode, sha] = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(entry ?? "") ?? [];
      await must(git(folder, mode && sha ? ["update-index", "--add", "--cacheinfo", `${mode},${sha},${file}`] : ["update-index", "--force-remove", "--", file], { env }));
    }
    return (await must(git(folder, ["write-tree"], { env }))).stdout.trim();
  }

  /** An answer that was cut off has no "after": what the next one in this folder began with comes closest. */
  private nextBefore(run: Run): string | null {
    const row = this.deps.store.db
      .prepare(
        `SELECT n.checkpoint_before AS sha FROM runs n JOIN threads t ON t.id = n.thread_id JOIN threads mine ON mine.id = ?
         WHERE t.worktree_path = mine.worktree_path AND n.started_at > ? AND n.checkpoint_before IS NOT NULL ORDER BY n.started_at LIMIT 1`,
      )
      .get(run.threadId, run.startedAt ?? run.requestedAt) as { sha: string } | undefined;
    return row?.sha ?? null;
  }

  private async knows(folder: string, mark: string): Promise<boolean> {
    for (const [rel, sha] of partsOf(mark)) {
      const at = join(folder, rel);
      if (!existsSync(join(at, ".git")) || (await git(at, ["cat-file", "-e", `${sha}^{commit}`])).code !== 0) return false;
    }
    return true;
  }

  // ---------- what is different ----------

  async list(threadId: string): Promise<ChangeList> {
    const { store } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread) throw threadNotFound();
    const folder = thread.worktreePath;
    const others = folder === null ? [] : store.listThreads({ projectId: thread.projectId }).filter((t) => t.worktreePath === folder && t.id !== threadId).map((t) => ({ id: t.id, title: t.title, working: t.runState === "running" || t.runState === "waiting" }));
    const empty = { base: thread.baseRef, version: "", files: [], more: 0, additions: 0, deletions: 0, others, inner: [] };
    if (folder === null || (thread.workspaceKind === "new" && this.deps.copyAt(folder)?.state !== "ready")) return { state: "none", ...empty };
    if (!existsSync(join(folder, ".git"))) return { state: existsSync(folder) && thread.workspaceKind === "existing" ? "plain" : "missing", ...empty };
    let list = this.coming.get(threadId);
    if (!list) {
      list = this.lock.run(folder, () => (this.coming.delete(threadId), this.compared(thread, folder)));
      this.coming.set(threadId, list);
    }
    return { ...(await list), others };
  }

  private async compared(thread: Thread, folder: string): Promise<Omit<ChangeList, "others">> {
    // Side by side: they ask git different things, and each question takes a moment.
    const began = this.bases(thread, folder);
    began.catch(() => {});
    const tree = markOf(await this.each(folder, async (at, _, inner) => (await this.state(at, false, null, inner)).tree));
    const base = await began;
    const files = await this.compare(folder, base, tree);
    const sum = (key: "additions" | "deletions") => files.reduce((n, f) => n + f[key], 0);
    const inner = await Promise.all([...partsOf(tree).keys()].filter((rel) => rel !== "").map(async (rel) => ({ path: rel, branch: await branchAt(join(folder, rel)) })));
    return { state: "ready", base: thread.baseRef, version: `${base}.${tree}`, files: files.slice(0, SHOWN_FILES), more: Math.max(0, files.length - SHOWN_FILES), additions: sum("additions"), deletions: sum("deletions"), inner };
  }

  /** The files as they were, in a folder of their own. Again with another `sha`: only what differs is written. */
  async putAt(folder: string, mark: string, to: string): Promise<void> {
    for (const [rel, sha] of partsOf(mark)) {
      const at = join(to, rel);
      if (rel !== "" && !existsSync(join(folder, rel, ".git"))) continue;
      mkdirSync(at, { recursive: true });
      const dir = await gitFolder(join(folder, rel));
      await must(git(at, ["read-tree", "--reset", "-u", sha], { env: { GIT_DIR: dir, GIT_WORK_TREE: at, GIT_INDEX_FILE: rel === "" ? `${to}.index` : this.pathFor(at, "index") }, timeoutMs: null }));
    }
  }

  /** The commit the chat's branch began at, and those of the repos inside. */
  async startOf(threadId: string): Promise<string | null> {
    const thread = this.deps.store.getThread(threadId);
    return thread?.worktreePath && existsSync(join(thread.worktreePath, ".git")) ? this.bases(thread, thread.worktreePath) : null;
  }

  async file(threadId: string, version: string, path: string, from: string | null, whole = false): Promise<FileDiff> {
    const folder = this.deps.store.getThread(threadId)?.worktreePath;
    const [base, tree] = version.split(".");
    if (!folder || !MARK.test(base ?? "") || !MARK.test(tree ?? "")) throw new AppError("not_found", "These changes are no longer there. The list is being loaded again.");
    if (isSecretPath(path) || (from !== null && isSecretPath(from))) return { state: "secret" };
    const rel = repoOf(path, [...partsOf(tree!).keys()]);
    const at = join(folder, rel);
    const [a, b] = [inMark(base!, rel), inMark(tree!, rel)];
    if (a === null || b === null || !existsSync(join(at, ".git"))) throw new AppError("not_found", "These changes are no longer there. The list is being loaded again.");
    const only = [path, ...(from === null ? [] : [from])].map((p) => `:(literal)${within(p, rel)}`);
    const r = await git(at, ["diff-tree", "-p", "-r", "-M", ...QUIET_DIFF, whole ? "-U1000000" : "-U3", a, b, "--", ...only], { env: await this.viewEnv(at), maxBytes: MAX_PATCH });
    if (r.code === null) return { state: "huge" };
    if (r.code !== 0) throw new AppError("conflict", "The files changed meanwhile. The list is being loaded again.");
    if (/^Binary files .* differ$/m.test(r.stdout) && !/^@@/m.test(r.stdout)) return { state: "binary" };
    if (!whole) return linesOf(r.stdout);
    mayBeWhole(r.stdout.split("\n").length);
    return linesOf(r.stdout, Infinity);
  }

  /** The changed lines of every file, for looking up what they touch. Empty when there is too much of it. */
  async patches(threadId: string, version: string): Promise<{ path: string; patch: string }[]> {
    const folder = this.deps.store.getThread(threadId)?.worktreePath;
    const [base, tree] = version.split(".");
    if (!folder || !MARK.test(base ?? "") || !MARK.test(tree ?? "")) return [];
    const all: { path: string; patch: string }[] = [];
    for (const [rel, b] of partsOf(tree!)) all.push(...(await this.patchesIn(join(folder, rel), inMark(base!, rel), b)).map((p) => ({ ...p, path: under(rel, p.path) })));
    return all;
  }

  private async patchesIn(folder: string, base: string | null, tree: string): Promise<{ path: string; patch: string }[]> {
    if (base === null || !existsSync(join(folder, ".git"))) return [];
    const r = await git(folder, ["-c", "core.quotePath=false", "diff-tree", "-p", "-r", "-M", ...QUIET_DIFF, "-U0", base, tree, "--", ".", ...NO_SECRETS], { env: await this.viewEnv(folder), maxBytes: MAX_PATCH });
    if (r.code !== 0) return [];
    return r.stdout.split(/^(?=diff --git )/m).flatMap((patch) => {
      const path = /^\+\+\+ b\/(.*?)\t?$/m.exec(patch)?.[1] ?? /^--- a\/(.*?)\t?$/m.exec(patch)?.[1];
      return path === undefined || isSecretPath(path) ? [] : [{ path, patch }];
    });
  }

  /** The commit the branch began at. Work that was brought in from the main branch since then is not this branch's. */
  private bases(thread: Thread, folder: string): Promise<string> {
    return this.begins.run(`${thread.id} ${folder}`, () => this.basesNow(thread, folder));
  }
  private async basesNow(thread: Thread, folder: string): Promise<string> {
    const copy = this.deps.copyAt(folder);
    return markOf(
      await this.each(folder, async (at, rel) => {
        const from = rel === "" ? { branch: copy?.baseBranch ?? thread.baseRef, sha: copy?.baseSha ?? null } : await this.deps.innerBase?.(folder, rel);
        return this.base(at, from?.branch ?? null, from?.sha ?? null);
      }),
    );
  }
  private async base(folder: string, name: string | null, began: string | null): Promise<string> {
    const head = (await git(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).stdout.trim();
    if (head === "") return (await must(git(folder, ["hash-object", "-t", "tree", "/dev/null"]))).stdout.trim();
    let best = began;
    if (name !== null) {
      const refs = (await git(folder, ["for-each-ref", "--format=%(objectname)", `refs/heads/${name}`, `refs/remotes/*/${name}`])).stdout.split("\n").filter(Boolean);
      for (const ref of new Set(refs)) {
        const at = await this.known(folder, ["merge-base", head, ref], (r) => r.stdout.trim());
        if (at !== "" && (best === null || (await this.known(folder, ["merge-base", "--is-ancestor", best, at], (r) => (r.code === 0 ? "yes" : r.code === 1 ? "no" : ""))) === "yes")) best = at;
      }
    }
    return best ?? head;
  }

  /** How two commits stand to each other never changes. "" = they don't, or the one is not here yet: that is asked again. */
  private async known(folder: string, args: string[], read: (r: ExecResult) => string): Promise<string> {
    const data = gitDataOf(folder);
    const key = `${data} ${args.join(" ")}`;
    const before = this.stand.get(key);
    if (before !== undefined) return before;
    const now = read(await git(folder, args));
    if (this.stand.size > MOST_KNOWN) this.stand.clear();
    // Of a repo that was fetched without its past, more may come.
    if (now !== "" && !existsSync(join(data, "shallow"))) this.stand.set(key, now);
    return now;
  }

  /** The files as they are now. `keep` = in git's own store; else in one of ours that is thrown away. */
  private async state(folder: string, keep: boolean, timeoutMs: number | null, inner: readonly string[] = []): Promise<State> {
    const index = this.pathFor(folder, keep ? "keep" : "view");
    await this.takeIndex(folder, index);
    if (!keep) {
      const objects = this.pathFor(folder, "objects");
      if (existsSync(objects) && Date.now() - statSync(objects).birthtimeMs > OBJECTS_MAX_AGE_MS) rmSync(objects, { recursive: true, force: true });
    }
    const env: NodeJS.ProcessEnv = { GIT_INDEX_FILE: index, ...(keep ? {} : await this.viewEnv(folder)) };
    // A file that can't be read is left as it was; the rest still counts.
    const add = (...args: string[]) => git(folder, ["-c", "advice.addEmbeddedRepo=false", "-c", "core.safecrlf=false", "add", "--ignore-errors", ...args], { env, timeoutMs });
    // First what git knows already, passwords or not; then what is new, without files that may hold passwords.
    const but = await withoutAdd(folder, inner);
    for (const args of [["-u", ...(inner.length === 0 ? [] : ["--", ".", ...but])], ["-A", "--", ".", ...NO_SECRETS, ...but]]) if ((await add(...args)).code === null) throw new Error("reading the folder took too long");
    return { tree: (await must(git(folder, ["write-tree"], { env }))).stdout.trim(), index, env };
  }

  /** What is in the next commit, as a file of ours at `index`. */
  async takeIndex(folder: string, index: string): Promise<void> {
    const own = join(await gitFolder(folder), "index");
    rmSync(`${index}.lock`, { force: true });
    if (!existsSync(own)) return rmSync(index, { force: true });
    copyFileSync(own, index);
    // With a newer time git would trust it for files that changed in the same second it was written.
    const { atime, mtime } = statSync(own);
    utimesSync(index, atime, mtime);
  }

  /** What looking at the changes makes is kept apart from git's own store. */
  private async viewEnv(folder: string): Promise<NodeJS.ProcessEnv> {
    const own = join(existsSync(join(folder, ".git")) ? gitDataOf(folder) : (await must(git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))).stdout.trim(), "objects");
    const objects = this.pathFor(folder, "objects");
    mkdirSync(objects, { recursive: true });
    return { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: own };
  }

  private async commit(folder: string, { tree }: State): Promise<string> {
    return (await must(git(folder, ["-c", "commit.gpgSign=false", "commit-tree", tree, "-m", "z7-code checkpoint"], { env: AS_US }))).stdout.trim();
  }

  pathFor(folder: string, what: string): string {
    mkdirSync(this.folder, { recursive: true });
    return join(this.folder, `${createHash("sha256").update(folder).digest("hex").slice(0, 24)}.${what}`);
  }

  /** Between two marks. A repo that is only in one of them came or went as a whole: that is no change of files. */
  private async compare(folder: string, a: string, b: string): Promise<ChangedFile[]> {
    const before = partsOf(a);
    const out: ChangedFile[] = [];
    for (const [rel, sha] of partsOf(b)) {
      const [was, at] = [before.get(rel), join(folder, rel)];
      if (was === undefined || (rel !== "" && !existsSync(join(at, ".git")))) continue;
      const files = await this.compareIn(at, was, sha, await this.viewEnv(at));
      out.push(...(rel === "" ? files : files.map((f) => ({ ...f, path: under(rel, f.path), from: f.from === null ? null : under(rel, f.from) }))));
    }
    return out.sort((x, y) => (x.path < y.path ? -1 : 1));
  }

  private async compareIn(folder: string, a: string, b: string, env: NodeJS.ProcessEnv): Promise<ChangedFile[]> {
    const r = await must(git(folder, ["diff-tree", "-r", "-z", "-M", "-l1000", "--raw", "--numstat", ...QUIET_DIFF, a, b], { env, timeoutMs: null, maxBytes: 128 * 1024 * 1024 }));
    return filesOf(r.stdout);
  }
}

/** Git itself is only asked for a folder that lies in a repo. */
const gitFolder = async (folder: string): Promise<string> => (existsSync(join(folder, ".git")) ? gitFolderOf(folder) : (await must(git(folder, ["rev-parse", "--absolute-git-dir"]))).stdout.trim());

const KINDS: Record<string, ChangedFile["kind"]> = { A: "new", D: "deleted", R: "moved", C: "new" };

/** `git diff-tree -z --raw --numstat`: first all files with what happened, then all with their numbers. `saw` gets git's own line about a file. */
export function filesOf(output: string, saw?: (path: string, line: string) => void): ChangedFile[] {
  const parts = output.split("\0");
  const files = new Map<string, ChangedFile>();
  let i = 0;
  // Comparing two commits names the first one before the list.
  while (i < parts.length && parts[i] !== "") {
    const head = parts[i]!;
    const raw = /^:\d+ \d+ \S+ \S+ ([A-Z])\d*$/.exec(head);
    if (raw) {
      const two = raw[1] === "R" || raw[1] === "C";
      const from = two ? parts[i + 1]! : null;
      const path = parts[i + (two ? 2 : 1)]!;
      files.set(path, { path, from: raw[1] === "R" ? from : null, kind: KINDS[raw[1]!] ?? "changed", additions: 0, deletions: 0, binary: false, secret: isSecretPath(path) });
      saw?.(path, head);
      i += two ? 3 : 2;
      continue;
    }
    const numbers = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(head);
    if (!numbers) {
      i += 1;
      continue;
    }
    const two = numbers[3] === "";
    const file = files.get(two ? parts[i + 2]! : numbers[3]!);
    if (file) {
      file.binary = numbers[1] === "-";
      file.additions = Number(numbers[1]) || 0;
      file.deletions = Number(numbers[2]) || 0;
    }
    i += two ? 3 : 1;
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** One file of a change, line by line. */
export function linesOf(patch: string, most = SHOWN_LINES): FileDiff {
  const lines: DiffLine[] = [];
  let more = 0;
  let [old, now] = [0, 0];
  let inside = false;
  const rows = patch.split("\n");
  rows.pop();
  for (const row of rows) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      const [o, n] = [Number(hunk[1]), Number(hunk[2])];
      if (inside || o > 1 || n > 1) lines.push({ kind: "gap", old: null, now: null, text: "" });
      [old, now, inside] = [o, n, true];
      continue;
    }
    if (row.startsWith("diff --git ")) inside = false;
    if (!inside || row.startsWith("\\")) continue;
    if (lines.length >= most) {
      more += 1;
      continue;
    }
    const text = cutLine(row.slice(1));
    if (row[0] === "+") lines.push({ kind: "add", old: null, now: now++, text });
    else if (row[0] === "-") lines.push({ kind: "del", old: old++, now: null, text });
    else lines.push({ kind: "same", old: old++, now: now++, text });
  }
  return lines.length === 0 ? { state: "same" } : { state: "lines", lines, more };
}

async function must(work: Promise<ExecResult>): Promise<ExecResult> {
  const r = await work;
  if (r.code === 0) return r;
  throw gitFailed(r);
}

function gitFailed(r: ExecResult): AppError {
  console.error(`git did not do it (exit ${r.code}): ${r.stderr.slice(0, 500)}`);
  return new AppError("internal", /No space left on device/.test(r.stderr) ? "There is no room left on this computer. Free some space, then try again." : "Git could not read this folder. Check that no other git program is busy in it, then try again.");
}
