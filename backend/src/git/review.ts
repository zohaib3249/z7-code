import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ChangedFile, Review, ReviewDiff, ReviewDone, ReviewFile } from "../../../shared/work.ts";
import type { Ask } from "../jobs/jobs.ts";
import { AppError } from "../lib/errors.ts";
import type { ExecResult } from "../lib/exec.ts";
import { Together } from "../lib/together.ts";
import { isSecretPath } from "../tools/guards.ts";
import type { Editing } from "../workspace/editing.ts";
import type { ChatFiles } from "../workspace/files.ts";
import { writeMessage } from "./commitMessage.ts";
import { type Commits, failed, literal } from "./commits.ts";
import { git } from "./git.ts";
import { innerRepos, partsIn, repoOf, under, within } from "./inner.ts";
import { type Kept, keep, markOf, putBack } from "./kept.ts";
import { blobName, joined, onDisk, type Op, opsOf, pick, shownLines, sideText } from "./lines.ts";
import { mayBeWhole } from "./whole.ts";
import { filesOf, type Snapshots } from "./snapshots.ts";

const SHOWN = 2000;
/** Of so many rejections the files are kept, and so much of them. */
const MAX_BACK = 20;
const MAX_KEPT = 256 * 1024 * 1024;
const MAX_FILE = 16 * 1024 * 1024;
/** More are not named on the command line. */
const MAX_NAMED = 100;
const CONFIG = ["-c", "diff.autoRefreshIndex=true", "-c", "diff.suppressBlankEmpty=false", "-c", "core.safecrlf=false", "-c", "advice.addEmbeddedRepo=false"];
const RAW = ["--raw", "--numstat", "-z", "-M", "-l1000", "--no-abbrev", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"];
/** All of the file, so lines can be put together again. */
const WHOLE = ["-p", "-M", "--full-index", "-U1000000", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"];
const INNER = "160000";
const LINK = "120000";

export interface ReviewDeps {
  commits: Commits;
  files: ChatFiles;
  editing: Pick<Editing, "trash">;
  snapshots: Pick<Snapshots, "byUser" | "takeIndex" | "pathFor">;
  /** Asks Claude, counted for the day. */
  ask: () => Ask;
}

/** A changed file with what git says of both sides. Paths as its repo names them. */
interface Entry extends ReviewFile {
  modes: [string, string];
  shas: [string, string];
}
interface Rejected {
  id: string;
  at: number;
  threadId: string;
  /** Paths from the chat's folder. `after` = what was there when it was rejected. */
  files: { path: string; before: Kept; after: string }[];
}
export interface Wanted {
  path: string;
  from: string | null;
  version: string;
}

/**
 * What the user accepts of the changes that are in no commit yet. Accepted = in git's own index, so git and every other
 * program see the same. The files are only touched by rejecting, and that can be taken back.
 */
export class Reviews {
  private readonly deps: ReviewDeps;
  private readonly rejected: Rejected[] = [];
  private count = 0;
  private readonly looks = new Together<Omit<Review, "rejected">>();

  constructor(deps: ReviewDeps) {
    this.deps = deps;
  }

  async get(threadId: string): Promise<Review> {
    const now = await this.looks.run(threadId, () => this.look(threadId));
    const last = this.rejected.findLast((r) => r.threadId === threadId);
    return { ...now, rejected: last ? { id: last.id, path: last.files[0]!.path, files: last.files.filter((f) => f.before.kind !== "none").length || 1, at: last.at } : null };
  }

  private async look(threadId: string): Promise<Omit<Review, "rejected">> {
    const root = this.deps.files.folderOf(threadId);
    const [{ files: _, more: _more, ...state }, inner] = await Promise.all([this.deps.commits.state(threadId), innerRepos(root)]);
    const lists = { open: [] as ReviewFile[], accepted: [] as ReviewFile[] };
    const seen: Review["seen"] = {};
    for (const rel of ["", ...inner]) {
      const at = join(root, rel);
      const [open, accepted] = await Promise.all([this.open(at, partsIn(rel, inner)), this.accepted(at)]);
      seen[rel] = seenOf(accepted);
      for (const [list, its] of [[lists.open, open], [lists.accepted, accepted]] as const) for (const { modes: _m, shas: _s, ...f } of its) list.push({ ...f, path: under(rel, f.path), from: f.from === null ? null : under(rel, f.from) });
    }
    return {
      ...state,
      open: lists.open.slice(0, SHOWN),
      accepted: lists.accepted.slice(0, SHOWN),
      more: Math.max(0, lists.open.length - SHOWN) + Math.max(0, lists.accepted.length - SHOWN),
      seen,
    };
  }

  async file(threadId: string, accepted: boolean, path: string, from: string | null, whole = false): Promise<ReviewDiff> {
    const root = this.deps.files.folderOf(threadId);
    const rel = repoOf(path, await innerRepos(root));
    const at = join(root, rel);
    const names = [within(path, rel), ...(from === null ? [] : [within(from, rel)])];
    return this.withIndex(at, names, async (env) => {
      const entry = (await (accepted ? this.accepted(at, names) : this.open(at, [], names, env))).find((e) => e.path === names[0]);
      if (!entry) return { state: "gone", version: "", runs: null };
      const about = { version: entry.version, runs: runsNow(entry) };
      if (entry.secret || (from !== null && isSecretPath(from))) return { ...about, state: "secret" };
      if (entry.modes.includes(INNER)) return { ...about, state: "inner" };
      const read = await this.ops(at, entry, accepted, env);
      if (typeof read === "string") return { ...about, state: read };
      if (read.length === 0) return { ...about, state: "same" };
      if (whole) mayBeWhole(read.length);
      return { ...about, state: "lines", ...shownLines(read, whole), parts: !entry.clash && (accepted ? canPart(entry) : canPart(entry) && onDisk(read, latin(at, entry.path)) !== null) };
    });
  }

  /** Only what still is as the user saw it; the rest is named. */
  async decide(threadId: string, what: "accept" | "takeBack" | "reject", wanted: readonly Wanted[], lines: readonly number[] | null): Promise<ReviewDone> {
    if (lines !== null && (wanted.length !== 1 || lines.length === 0)) throw new AppError("bad_request", "Pick the lines again, then try once more.");
    const left: string[] = [];
    let files = 0;
    const undo: Rejected["files"] = [];
    let back: string | undefined;
    await this.deps.commits.change(threadId, async (root) => {
      const inner = await innerRepos(root);
      for (const rel of new Set(wanted.map((w) => repoOf(w.path, inner)))) {
        const its = wanted.filter((w) => repoOf(w.path, inner) === rel);
        const at = join(root, rel);
        const names = its.flatMap((w) => [within(w.path, rel), ...(w.from === null ? [] : [within(w.from, rel)])]);
        const only = names.length > MAX_NAMED ? undefined : names;
        await this.withIndex(at, only, async (env) => {
          const now = new Map((await (what === "takeBack" ? this.accepted(at, only) : this.open(at, partsIn(rel, inner), only, env))).map((e) => [e.path, e]));
          const same: Entry[] = [];
          for (const w of its) {
            const e = now.get(within(w.path, rel));
            if (e && e.version === w.version) same.push(e);
            else left.push(w.path);
          }
          if (same.length === 0) return;
          const clash = same.find((e) => e.clash);
          if (clash && what === "reject") throw new AppError("conflict", `“${under(rel, clash.path)}” was changed on both sides. Pick what stays in the file itself, then accept it.`);
          if (clash && lines !== null) throw new AppError("conflict", "This file was changed on both sides, so it can only be accepted as a whole.");
          for (const e of same.filter((x) => x.clash)) if (hasMarks(latin(at, e.path))) throw new AppError("conflict", `“${under(rel, e.path)}” still has the marks of both sides (<<<<<<< and >>>>>>>). Pick what stays and take the marks out, then accept it.`);
          if (what === "reject") await this.reject(threadId, root, rel, same, lines, env, undo);
          else if (lines !== null) await this.putLines(at, same[0]!, what, lines, env);
          else await this.deps.commits.stageIn({ at, inner: partsIn(rel, inner), paths: same.flatMap((e) => (e.from === null || what === "takeBack" ? [e.path] : [e.path, e.from])) }, what === "accept");
          files += same.length;
        });
      }
    }).finally(() => {
      // Also when it broke off half way: what is gone from the files can be put back.
      if (undo.length === 0) return;
      back = randomUUID();
      this.rejected.push({ id: back, threadId, files: undo, at: Date.now() });
      while (this.rejected.length > 1 && (this.rejected.length > MAX_BACK || this.rejected.reduce((n, r) => n + sizeOf(r.files.map((f) => f.before)), 0) > MAX_KEPT)) this.rejected.shift();
    });
    return { files, left, ...(back === undefined ? {} : { back }) };
  }

  /** Puts back what was rejected, where nobody changed it since. The rest stays kept. */
  async rejectBack(threadId: string, id: string): Promise<ReviewDone> {
    const kept = this.rejected.find((r) => r.id === id && r.threadId === threadId);
    if (!kept) throw new AppError("not_found", "This can no longer be put back here. New files are still in the Trash; for the rest, ask in the chat.");
    return this.deps.commits.change(threadId, async (root) => {
      const [fine, other] = [[] as Rejected["files"], [] as Rejected["files"]];
      for (const f of kept.files) (markOf(keep(join(root, f.path))) === f.after ? fine : other).push(f);
      // Things that were made go first: a file may have to make room for a folder.
      for (const f of fine.sort((a, b) => Number(b.before.kind === "none") - Number(a.before.kind === "none"))) {
        putBack(this.deps.files, root, f.path, f.before);
        kept.files.splice(kept.files.indexOf(f), 1);
      }
      if (kept.files.length === 0) this.rejected.splice(this.rejected.indexOf(kept), 1);
      this.deps.snapshots.byUser(threadId, fine.map((f) => f.path));
      return { files: fine.length, left: other.map((f) => f.path) };
    });
  }

  /** For `Commits.commit`: is still exactly this accepted? */
  async isSame(at: string, seen: string): Promise<boolean> {
    return seenOf(await this.accepted(at)) === seen;
  }

  /** Claude reads only what is accepted, and nothing of files that may hold passwords. */
  async message(threadId: string, repo: string): Promise<string> {
    const { at } = await this.deps.commits.repoAt(threadId, repo);
    const accepted = await this.accepted(at);
    if (accepted.length === 0) throw new AppError("conflict", "Nothing is accepted yet. Accept some changes first, then Claude can say what they do.");
    const files = [];
    for (const [i, e] of accepted.entries()) {
      const hidden = e.secret || (e.from !== null && isSecretPath(e.from)) || e.binary || i >= MAX_NAMED;
      const r = hidden ? null : await git(at, [...CONFIG, "diff", "--cached", "-p", "-M", "-U3", "--no-color", "--no-ext-diff", "--no-textconv", "--", ...namesOf(e)], { maxBytes: 4 * 1024 * 1024 });
      files.push({ path: e.path, kind: e.from === null ? e.kind : `moved from ${JSON.stringify(e.from)}`, patch: r?.code === 0 ? r.stdout.slice(Math.max(0, r.stdout.indexOf("\n@@") + 1)) : null });
    }
    const earlier = (await git(at, ["log", "--no-merges", "--max-count=8", "--format=%s"])).stdout.split("\n").filter(Boolean).map((s) => s.slice(0, 200));
    return writeMessage(this.deps.ask(), files, earlier);
  }

  // ---------- what is different ----------

  /** The index as git has it, with new files known by name, so they are compared like all others. It is thrown away afterwards. */
  private async withIndex<T>(at: string, names: readonly string[] | undefined, work: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
    const index = this.deps.snapshots.pathFor(at, `review-${++this.count}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.deps.snapshots.takeIndex(at, index);
      const fresh = (await must(git(at, ["ls-files", "-z", "--others", "--exclude-standard", ...only(names)], { env, timeoutMs: 120_000, maxBytes: 128 * 1024 * 1024 }))).stdout.split("\0").filter((p) => p !== "" && !p.endsWith("/"));
      if (fresh.length > 0) {
        const r = await git(at, [...CONFIG, "add", "--intent-to-add", "--ignore-errors", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: fresh.map((p) => `${p}\0`).join(""), env: { ...env, GIT_LITERAL_PATHSPECS: "1" }, timeoutMs: null });
        if (r.code !== 0 && r.code !== 1) throw failed(r, "The new files could not be read. Try again.");
      }
      return await work(env);
    } finally {
      rmSync(index, { force: true });
      rmSync(`${index}.lock`, { force: true });
    }
  }

  /** The index against the files. */
  private async open(at: string, inner: readonly string[], names?: readonly string[], env?: NodeJS.ProcessEnv): Promise<Entry[]> {
    if (env === undefined) return this.withIndex(at, names, (e) => this.open(at, inner, names, e));
    const [unmerged, r] = await Promise.all([
      must(git(at, ["ls-files", "-z", "--unmerged", ...only(names)], { env })),
      must(git(at, [...CONFIG, "diff", ...RAW, ...only(names)], { env, timeoutMs: null, maxBytes: 128 * 1024 * 1024 })),
    ]);
    const clash = new Set(unmerged.stdout.split("\0").filter(Boolean).map((l) => l.slice(l.indexOf("\t") + 1)));
    const its = entriesOf(r.stdout).filter((e) => !clash.has(e.path) && !inner.includes(e.path));
    for (const path of clash) its.unshift({ path, from: null, kind: "changed", additions: 0, deletions: 0, binary: false, secret: isSecretPath(path), clash: true, version: "", modes: ["100644", "100644"], shas: ["", ""] });
    return its.map((e) => ({ ...e, version: hash(e.path, e.from, e.modes, e.shas[0], stampOf(join(at, e.path)), e.from === null ? "" : stampOf(join(at, e.from))) }));
  }

  /** The last commit against the index. */
  private async accepted(at: string, names?: readonly string[]): Promise<Entry[]> {
    const r = await must(git(at, [...CONFIG, "diff", "--cached", ...RAW, ...only(names)], { timeoutMs: null, maxBytes: 128 * 1024 * 1024 }));
    return entriesOf(r.stdout).filter((e) => e.modes[0] !== "U").map((e) => ({ ...e, version: hash(e.path, e.from, e.modes, ...e.shas) }));
  }

  private async ops(at: string, e: Entry, accepted: boolean, env: NodeJS.ProcessEnv): Promise<Op[] | "binary" | "huge"> {
    if (e.binary) return "binary";
    // With both sides in the index there is nothing to compare with: our side is.
    if (e.clash) await must(git(at, ["read-tree", "HEAD"], { env }));
    const r = await git(at, [...CONFIG, "diff", ...(accepted ? ["--cached"] : []), ...WHOLE, "--", ...namesOf(e)], { ...(accepted ? {} : { env }), encoding: "latin1", maxBytes: MAX_FILE, timeoutMs: 120_000 });
    if (r.code === null) return "huge";
    await must(Promise.resolve(r));
    if (/^Binary files .* differ$/m.test(r.stdout) && !/^@@/m.test(r.stdout)) return "binary";
    return opsOf(r.stdout) ?? "huge";
  }

  // ---------- lines ----------

  /** The changed lines of a file, to pick some. */
  private async parts(at: string, e: Entry, accepted: boolean, lines: readonly number[], env: NodeJS.ProcessEnv): Promise<{ ops: Op[]; picked: Set<number> }> {
    const ops = canPart(e) ? await this.ops(at, e, accepted, env) : "binary";
    if (typeof ops === "string") throw new AppError("conflict", "Only the whole file can be picked here, not single lines.");
    const picked = new Set(lines);
    const known = e.kind === "new" || blobName(Buffer.from(sideText(ops, "old"), "latin1"), e.shas[0]) === e.shas[0];
    if (!known || [...picked].some((i) => !ops[i] || ops[i].kind === "same")) throw new AppError("conflict", CHANGED(e.path));
    return { ops, picked };
  }

  private async putLines(at: string, e: Entry, what: "accept" | "takeBack", lines: readonly number[], env: NodeJS.ProcessEnv): Promise<void> {
    const { ops, picked } = await this.parts(at, e, what === "takeBack", lines, env);
    // Nothing of a new file is left in the commit, so the file isn't either.
    if (what === "takeBack" && e.kind === "new" && picked.size === ops.length) return this.deps.commits.stageIn({ at, inner: [], paths: [e.path] }, false);
    const text = joined(pick(ops, picked, what === "accept" ? "forward" : "back").map((i) => ops[i]!.raw));
    const sha = (await must(git(at, ["hash-object", "-w", "--stdin"], { input: Buffer.from(text, "latin1") }))).stdout.trim();
    // The rights stay as they are in the commit: they are accepted with the whole file. A new file has only one side.
    const mode = what === "accept" && e.kind !== "new" ? e.modes[0] : e.modes[1];
    const gone = what === "accept" && e.from !== null ? `0 ${"0".repeat(sha.length)}\t${e.from}\0` : "";
    const r = await git(at, ["update-index", "-z", "--add", "--replace", "--index-info"], { input: `${gone}${mode} ${sha}\t${e.path}\0` });
    if (r.code !== 0) throw failed(r, "The lines could not be accepted. Try again.");
  }

  // ---------- rejecting ----------

  private async reject(threadId: string, root: string, rel: string, entries: readonly Entry[], lines: readonly number[] | null, env: NodeJS.ProcessEnv, undo: Rejected["files"]): Promise<void> {
    const at = join(root, rel);
    if (entries.some((e) => e.modes.includes(INNER))) throw new AppError("conflict", "A folder in this list is a repo of its own. Which version of it is used can't be rejected here; ask for it in the chat.");
    const size = entries.reduce((n, e) => n + (lstatSync(join(at, e.path), { throwIfNoEntry: false })?.size ?? 0), 0);
    if (size > MAX_KEPT) throw new AppError("conflict", "These files are too big to be kept for “Undo”, so nothing was rejected. Reject fewer at once, or throw them away on the page Code.");
    const names = entries.flatMap((e) => (e.from === null ? [e.path] : [e.path, e.from]));
    const before = names.map((p) => ({ path: p, kept: keep(join(at, p)) }));
    const remember = () => {
      for (const { path, kept } of before) {
        const after = markOf(keep(join(at, path)));
        if (after !== markOf(kept)) undo.push({ path: under(rel, path), before: kept, after });
      }
      this.deps.snapshots.byUser(threadId, names.map((p) => under(rel, p)));
    };
    try {
      if (lines !== null) {
        const [e] = entries as [Entry];
        const { ops, picked } = await this.parts(at, e, false, lines, env);
        const disk = latin(at, e.path);
        const line = onDisk(ops, disk);
        const { kept } = before[0]!;
        if (line === null || kept.kind !== "file" || kept.bytes.toString("latin1") !== disk) throw new AppError("conflict", CHANGED(under(rel, e.path)));
        if (!(e.kind === "new" && picked.size === ops.length)) return putBack(this.deps.files, at, e.path, { ...kept, bytes: Buffer.from(joined(pick(ops, picked, "back").map(line)), "latin1") });
      }
      // Read once more right before: an agent may write at any time.
      for (const { path, kept } of before) if (markOf(keep(join(at, path))) !== markOf(kept)) throw new AppError("conflict", CHANGED(under(rel, path)));
      const fresh = entries.filter((e) => e.kind === "new" || e.from !== null).map((e) => e.path);
      for (let i = 0; i < fresh.length; i += MAX_NAMED) await this.deps.editing.trash(threadId, ...fresh.slice(i, i + MAX_NAMED).map((p) => under(rel, p)));
      const known = entries.flatMap((e) => (e.from !== null ? [e.from] : e.kind === "new" ? [] : [e.path]));
      if (known.length === 0) return;
      const r = await literal(at, ["restore", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], known.map((p) => `${p}\0`).join(""));
      if (r.code !== 0) throw failed(r, "Not all changes could be rejected. Look at the list, then try again.");
    } finally {
      remember();
    }
  }
}

const CHANGED = (path: string) => `“${path}” changed after it was shown, so nothing was done with it. Look at it once more.`;

/** `git diff` with these files only. They are names, not patterns. */
const only = (names: readonly string[] | undefined) => (names === undefined ? [] : ["--", ...names.map((p) => `:(literal)${p}`)]);
const namesOf = (e: { path: string; from: string | null }) => [e.path, ...(e.from === null ? [] : [e.from])].map((p) => `:(literal)${p}`);

function entriesOf(output: string): Entry[] {
  const lines = new Map<string, string>();
  const files: ChangedFile[] = filesOf(output, (path, line) => lines.set(path, line));
  return files.map((f) => {
    const [a = "", b = "", x = "", y = "", sign = ""] = lines.get(f.path)!.slice(1).split(" ");
    return { ...f, clash: false, version: "", modes: sign.startsWith("U") ? ["U", "U"] : [a, b], shas: [x, y] };
  });
}

/** Lines can be picked where a text file is on both sides, or a new one. Of a deleted file all goes or nothing. */
const canPart = (e: Entry): boolean => e.kind !== "deleted" && ![INNER, LINK].some((m) => e.modes.includes(m));
const runsNow = (e: Entry): boolean | null => (e.modes[0] === "100644" && e.modes[1] === "100755" ? true : e.modes[0] === "100755" && e.modes[1] === "100644" ? false : null);
const hasMarks = (text: string) => /^<<<<<<< /m.test(text) && /^>>>>>>> /m.test(text);

const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
const seenOf = (accepted: readonly Entry[]) => hash(accepted.map((e) => e.version));
const sizeOf = (all: readonly Kept[]) => all.reduce((n, k) => n + (k.kind === "file" ? k.bytes.length : 0), 0);

/** When a file was written last, to the billionth of a second: cheap for a list of thousands. */
function stampOf(full: string): string {
  const s = lstatSync(full, { throwIfNoEntry: false, bigint: true });
  return s ? `${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs} ${s.mode}` : "";
}

/** One letter for each byte; "" = there is no such file. */
function latin(at: string, path: string): string {
  const stat = lstatSync(join(at, path), { throwIfNoEntry: false });
  return stat?.isFile() ? readFileSync(join(at, path), "latin1") : "";
}

async function must(work: Promise<ExecResult>): Promise<ExecResult> {
  const r = await work;
  if (r.code !== 0) throw failed(r, "What is different could not be read. Try again.");
  return r;
}
