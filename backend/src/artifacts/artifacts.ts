import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { basename } from "node:path";
import type { ChatStore } from "../chats/store.ts";
import type { Thread, ToolPayload } from "../chats/types.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { takeOutSecrets } from "./secrets.ts";
import { type ArtifactFile, type ArtifactKind, type ArtifactMore, type ArtifactRow, type ArtifactSaved, type ArtifactVersion, type ArtifactView, type ArtifactWriting, KINDS } from "./types.ts";
import { fieldsSoFar } from "./writing.ts";

export const MAX_TEXT = 5_000_000;
const MAX_FILE = 5 * 1024 * 1024;
const MAX_FILES = 15 * 1024 * 1024;
const MAX_PICTURE = 400_000;
const MAX_KEPT = 500_000;
const START = 700;
/** Deleted ones can be brought back for so long. */
const KEEP_MS = 30 * 24 * 3600_000;
/** How often what is being written is kept, and shown. */
const KEEP_WRITING_MS = 2_000;
const SHOW_WRITING_MS = 350;
/** A long one is read again and again as it grows, so both come less often: a second more for so many letters. */
const SLOWER_PER = 300_000;
const slower = (json: string) => (json.length / SLOWER_PER) * 1_000;

export const CREATE = "create";
export const UPDATE = "update";

type Row = Record<string, string | number | null>;
type Bytes = { name: string; type: string; bytes: Buffer };
export interface Made {
  id: string;
  version: number;
  secrets: number;
}
interface Writing {
  threadId: string;
  tool: string;
  json: string;
  keptAt: number;
  read?: Read;
}
/** What is in `json`, read once for everybody who asks. */
interface Read {
  json: string;
  got: ReturnType<typeof fieldsSoFar>;
  /** Without secrets; null = the text has not begun. */
  text: string | null;
  /** Counts up when something before the end is different: a key is only known as one when it is there. */
  turn: number;
}

const GONE = () => new AppError("not_found", "This artifact is not there any more.");
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", csv: "text/csv", json: "application/json", txt: "text/plain", md: "text/markdown", tsv: "text/tab-separated-values", woff2: "font/woff2", mp3: "audio/mpeg", mp4: "video/mp4" };
export const fileType = (name: string): string | null => TYPES[name.split(".").at(-1)!.toLowerCase()] ?? null;
const isText = (type: string) => /^text\/|json$|svg/.test(type);

/** What agents make to look at or to use: kept in the app, in versions, never in the repo. */
export class Artifacts {
  private readonly db: DatabaseSync;
  private readonly chats: ChatStore;
  private readonly changes: Changes;
  private readonly writing = new Map<string, Writing>();
  private telling: NodeJS.Timeout | null = null;
  private readonly grown = new Set<string>();

  constructor({ db, chats, changes }: { db: DatabaseSync; chats: ChatStore; changes: Changes }) {
    this.db = db;
    this.chats = chats;
    this.changes = changes;
  }

  /** At start-up: what Claude was writing when the app ended, and what was deleted long ago. */
  recover(now = Date.now()): void {
    for (const r of this.db.prepare("SELECT * FROM artifact_writing").all() as Row[]) this.keepUnfinished(r.call_id as string, { threadId: r.thread_id as string, tool: r.tool as string, json: r.json as string, keptAt: 0 });
    this.db.prepare("DELETE FROM artifacts WHERE deleted_at < ?").run(new Date(now - KEEP_MS).toISOString());
    // Files of versions that never came to be.
    this.db.exec("DELETE FROM artifact_files WHERE NOT EXISTS (SELECT 1 FROM artifact_versions v, json_each(v.files_json) f WHERE v.artifact_id = artifact_files.artifact_id AND f.value = artifact_files.id)");
  }

  // ---------- what Claude does ----------

  create(threadId: string, given: { title: string; kind: string; text: string; language?: string; files?: Bytes[] }): Made {
    const kind = kindOf(given.kind);
    const title = titleOf(given.title);
    const thread = this.chats.getThread(threadId);
    const project = thread && this.chats.getProject(thread.projectId);
    const id = randomUUID();
    const now = new Date().toISOString();
    const secrets = this.whole(() => {
      this.db
        .prepare("INSERT INTO artifacts (id, title, kind, language, project_id, repo, thread_id, chat, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)")
        .run(id, title, kind, given.language?.trim().slice(0, 40) || null, project?.id ?? null, project?.title ?? null, threadId, thread?.title ?? null, now, now);
      return this.add(id, { by: "claude", threadId, note: "Made", text: given.text, files: given.files ?? [], kept: [] }).secrets;
    });
    return { id, version: 1, secrets };
  }

  /**
   * `seen` = the version Claude read last. A whole new text on top of one it has not seen is refused, so nobody's
   * words get lost; a small replacement goes into whatever is there now.
   */
  update(threadId: string, id: string, given: { text?: string; old?: string; new?: string; title?: string; note?: string; seen: number | null; files?: Bytes[] }): Made & { others: boolean } {
    const now = this.version(id);
    const others = given.seen !== null && given.seen !== now.n;
    let text = now.text;
    if (given.text !== undefined) {
      if (given.seen !== now.n) throw new AppError("conflict", `${now.by === "user" ? "The user" : "Somebody"} changed it meanwhile: it is at version ${now.n} now${given.seen === null ? "" : `, you know version ${given.seen}`}. Read it, put your change into that text, and send it with version ${now.n}.`);
      text = given.text;
    } else if (given.old !== undefined) {
      const parts = text.split(given.old);
      if (given.old === "" || parts.length === 1) throw new AppError("bad_request", "The old text is not in it. Read it and copy the place exactly.");
      if (parts.length > 2) throw new AppError("bad_request", `The old text is in it ${parts.length - 1} times. Give more of what stands around it.`);
      text = parts.join(given.new ?? "");
    }
    const { version, secrets } = this.whole(() => {
      if (given.title !== undefined && given.title.trim() !== "") this.db.prepare("UPDATE artifacts SET title = ? WHERE id = ?").run(titleOf(given.title), id);
      return this.add(id, { by: "claude", threadId, note: given.note?.trim().slice(0, 200) || "Changed", text, files: given.files ?? [], kept: now.files });
    });
    return { id, version, secrets, others };
  }

  // ---------- while Claude writes ----------

  /** `json` = what the call holds so far. */
  write(threadId: string, callId: string, tool: string, json: string): void {
    const before = this.writing.get(callId);
    const w: Writing = { threadId, tool, json, keptAt: before?.keptAt ?? Date.now(), ...(before?.read && { read: before.read }) };
    this.writing.set(callId, w);
    // Whether there is something to see beside the chat is asked with the others.
    if (!before) this.changes.tell("artifacts", [threadId]);
    if (Date.now() - w.keptAt >= KEEP_WRITING_MS + slower(json)) {
      w.keptAt = Date.now();
      // Not worth stopping Claude for.
      try {
        this.db.prepare("INSERT INTO artifact_writing (call_id, thread_id, tool, json) VALUES (?, ?, ?, ?) ON CONFLICT (call_id) DO UPDATE SET json = excluded.json").run(callId, threadId, tool, json);
      } catch (err) {
        console.error("what Claude writes could not be kept", err);
      }
    }
    this.grown.add(threadId);
    this.telling ??= setTimeout(() => {
      this.telling = null;
      this.changes.tell("writing", [...this.grown]);
      this.grown.clear();
    }, SHOW_WRITING_MS + slower(json)).unref();
  }
  /** The call is complete, and the tool does the rest. */
  written(callId: string): void {
    const w = this.writing.get(callId);
    if (!w) return;
    this.writing.delete(callId);
    this.db.prepare("DELETE FROM artifact_writing WHERE call_id = ?").run(callId);
    this.over(w.threadId);
  }
  /** The answer is over. What was not finished is kept as far as it got. */
  answerEnded(threadId: string): void {
    for (const [callId, w] of [...this.writing]) {
      if (w.threadId !== threadId) continue;
      this.writing.delete(callId);
      this.keepUnfinished(callId, w);
      this.over(threadId);
    }
  }
  private over(threadId: string): void {
    this.changes.tell("writing", [threadId]);
    this.changes.tell("artifacts", [threadId]);
  }
  nowWriting(threadId: string): ArtifactWriting[] {
    return [...this.writing].flatMap(([callId, w]) => {
      if (w.threadId !== threadId) return [];
      const { got, text } = readOf(w);
      const known = got.id === undefined ? null : this.row(got.id);
      // A small replacement is over before anybody could look.
      if (text === null || (w.tool === UPDATE && known === null)) return [];
      return [{ callId, id: known?.id ?? null, title: got.title ?? known?.title ?? "New artifact", kind: known?.kind ?? (KINDS.find((k) => k === got.kind) ?? "document"), language: got.language ?? known?.language ?? null, size: text.length }];
    });
  }
  /** Only what the page does not have yet, see `ArtifactMore`. */
  writingText(threadId: string, callId: string, turn: number, from: number): ArtifactMore | null {
    const w = this.writing.get(callId);
    if (!w || w.threadId !== threadId) return null;
    const now = readOf(w);
    const text = now.text ?? "";
    const at = turn === now.turn && from <= text.length ? from : 0;
    return { turn: now.turn, from: at, text: text.slice(at) };
  }
  /** Whether a chat has any, or gets one now. */
  hasAny(threadId: string): boolean {
    return [...this.writing.values()].some((w) => w.threadId === threadId) || this.db.prepare("SELECT 1 FROM artifacts a WHERE a.deleted_at IS NULL AND (a.thread_id = ? OR EXISTS (SELECT 1 FROM artifact_versions x WHERE x.artifact_id = a.id AND x.thread_id = ?)) LIMIT 1").get(threadId, threadId) !== undefined;
  }

  private keepUnfinished(callId: string, { threadId, tool, json }: Writing): void {
    const got = fieldsSoFar(json);
    try {
      if (got.text !== undefined && got.text.trim().length > 40) {
        if (tool === CREATE) {
          const { id } = this.create(threadId, { title: got.title || "Not finished", kind: KINDS.find((k) => k === got.kind) ?? "document", text: got.text, ...(got.language === undefined ? {} : { language: got.language }) });
          this.db.prepare("UPDATE artifact_versions SET unfinished = 1, note = 'Not finished' WHERE artifact_id = ?").run(id);
          this.cardFor(threadId, id, got.title || "Not finished");
        }
        // Half of a new text on top of a whole one helps nobody: the version before it stays.
      }
      this.db.prepare("DELETE FROM artifact_writing WHERE call_id = ?").run(callId);
    } catch (err) {
      console.error("what Claude was writing could not be kept", err);
    }
  }

  /** The call never came to its end, so the chat holds nothing that shows it. */
  private cardFor(threadId: string, id: string, title: string): void {
    const run = this.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND started_at IS NOT NULL ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined;
    if (!run) return;
    const payload: ToolPayload = { tool: `mcp__Artifacts__${CREATE}`, input: { title }, output: `Not finished: ${id}`, truncated: false };
    this.chats.upsertItem({ threadId, runId: run.id, type: "tool_call", status: "completed", payload });
  }

  // ---------- what the user does ----------

  list({ threadId, deleted = false }: { threadId?: string; deleted?: boolean } = {}): ArtifactRow[] {
    const rows = this.db
      .prepare(`${ROWS} WHERE a.deleted_at IS ${deleted ? "NOT NULL" : "NULL"}${threadId === undefined ? "" : " AND (a.thread_id = ? OR EXISTS (SELECT 1 FROM artifact_versions x WHERE x.artifact_id = a.id AND x.thread_id = ?))"} ORDER BY a.pinned_at IS NULL, a.updated_at DESC, a.rowid DESC`)
      .all(...(threadId === undefined ? [] : [threadId, threadId])) as Row[];
    // Many are of the same few chats.
    const chats = new Map<string, Thread | null>();
    return rows.map((r) => this.show(r, (id) => {
      if (!chats.has(id)) chats.set(id, this.chats.getThread(id));
      return chats.get(id)!;
    }));
  }
  /** Of a chat's repo, for Claude. */
  ofRepo(threadId: string): ArtifactRow[] {
    const projectId = this.chats.getThread(threadId)?.projectId;
    return this.list().filter((a) => a.threadId === threadId || (projectId !== undefined && a.projectId === projectId));
  }

  get(id: string, version: number | null = null): ArtifactView {
    const artifact = this.row(id);
    if (!artifact) throw GONE();
    const v = this.version(id, version);
    const versions = (this.db.prepare("SELECT n, made_by, note, at, size, secrets, unfinished FROM artifact_versions WHERE artifact_id = ? ORDER BY n DESC").all(id) as Row[]).map((r): ArtifactVersion => ({ n: r.n as number, by: r.made_by as "claude", note: r.note as string, at: r.at as string, size: r.size as number, secrets: r.secrets as number, unfinished: r.unfinished === 1 }));
    return { artifact, version: v.n, text: v.text, files: v.files.map((f) => this.file(f)).map(({ name, type, size }) => ({ name, type, size })), versions };
  }
  files(id: string, version: number | null): (ArtifactFile & { data: string })[] {
    return this.version(id, version).files.map((f) => {
      const { name, type, size, bytes } = this.file(f);
      return { name, type, size, data: Buffer.from(bytes).toString("base64") };
    });
  }

  /** `base` = the version it was changed from. `over` = the user saw that there is a newer one. */
  save(id: string, { text, base, over, commandId }: { text: string; base: number; over: boolean; commandId: string }): ArtifactSaved {
    const twice = this.db.prepare("SELECT n, secrets FROM artifact_versions WHERE artifact_id = ? AND command_id = ?").get(id, commandId) as Row | undefined;
    if (twice) return { state: "saved", version: twice.n as number, secrets: twice.secrets as number };
    const now = this.version(id);
    if (now.n !== base && !over) return { state: "changed", version: now.n, by: now.by };
    if (now.text === text) return { state: "saved", version: now.n, secrets: 0 };
    return { state: "saved", ...this.whole(() => this.add(id, { by: "user", threadId: null, note: "Changed by you", text, files: [], kept: now.files, commandId })) };
  }
  /** An older version becomes the newest one; nothing in between goes away. */
  goBack(id: string, n: number, commandId: string): ArtifactSaved {
    const twice = this.db.prepare("SELECT n FROM artifact_versions WHERE artifact_id = ? AND command_id = ?").get(id, commandId) as Row | undefined;
    if (twice) return { state: "saved", version: twice.n as number, secrets: 0 };
    const old = this.version(id, n);
    return { state: "saved", ...this.whole(() => this.add(id, { by: "user", threadId: null, note: `Version ${n} again`, text: old.text, files: [], kept: old.files, commandId })) };
  }
  rename(id: string, title: string): void {
    this.set(id, "title = ?", titleOf(title));
  }
  pin(id: string, on: boolean): void {
    this.set(id, "pinned_at = ?", on ? new Date().toISOString() : null);
  }
  remove(id: string): void {
    this.set(id, "deleted_at = ?", new Date().toISOString());
  }
  bringBack(id: string): void {
    this.set(id, "deleted_at = ?", null);
  }

  /** How a version looks, drawn by the page that shows it. */
  keepPicture(id: string, { version, dark, bytes }: { version: number; dark: boolean; bytes: Buffer }): void {
    if (bytes.length > MAX_PICTURE || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new AppError("bad_request", "This is no picture that can be kept.");
    if (this.row(id)?.version !== version) return;
    this.whole(() => this.db.prepare("INSERT INTO artifact_pictures (artifact_id, dark, version, bytes) VALUES (?, ?, ?, ?) ON CONFLICT (artifact_id, dark) DO UPDATE SET version = excluded.version, bytes = excluded.bytes").run(id, dark ? 1 : 0, version, bytes));
  }
  picture(id: string, dark: boolean): { bytes: Uint8Array; tag: string } | null {
    const row = this.db.prepare("SELECT bytes FROM artifact_pictures WHERE artifact_id = ? ORDER BY dark = ? DESC LIMIT 1").get(id, dark ? 1 : 0) as { bytes: Uint8Array } | undefined;
    return row ? { bytes: row.bytes, tag: createHash("sha256").update(row.bytes).digest("hex").slice(0, 16) } : null;
  }

  /** What was done inside it: its localStorage, as JSON. */
  kept(id: string): string | null {
    return (this.db.prepare("SELECT data FROM artifact_kept WHERE artifact_id = ?").get(id) as { data: string } | undefined)?.data ?? null;
  }
  /** Nobody is told: the page that sent it knows it already. */
  keep(id: string, data: Record<string, string>): void {
    if (!this.row(id)) throw GONE();
    const text = JSON.stringify(data);
    if (text.length > MAX_KEPT) throw new AppError("bad_request", "This artifact wants to remember too much, so the last change in it was not saved. Ask the agent to keep less in it.");
    if (text === "{}") this.db.prepare("DELETE FROM artifact_kept WHERE artifact_id = ?").run(id);
    else this.db.prepare("INSERT INTO artifact_kept (artifact_id, data, at) VALUES (?, ?, ?) ON CONFLICT (artifact_id) DO UPDATE SET data = excluded.data, at = excluded.at").run(id, text, new Date().toISOString());
  }

  // ----------

  private version(id: string, n: number | null = null): { n: number; text: string; files: string[]; by: "claude" | "user" } {
    const r = this.db.prepare(`SELECT v.n, v.text, v.files_json, v.made_by FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id WHERE a.id = ? AND v.n = ${n === null ? "a.version" : "?"}`).get(...(n === null ? [id] : [id, n])) as Row | undefined;
    if (!r) throw GONE();
    return { n: r.n as number, text: r.text as string, files: JSON.parse(r.files_json as string) as string[], by: r.made_by as "claude" };
  }

  private add(id: string, { by, threadId, note, text: given, files, kept, commandId = null }: { by: "claude" | "user"; threadId: string | null; note: string; text: string; files: Bytes[]; /** Files of the version before it. */ kept: string[]; commandId?: string | null }): { version: number; secrets: number } {
    if (given.trim() === "") throw new AppError("bad_request", "There is nothing in it.");
    if (given.length > MAX_TEXT) throw new AppError("bad_request", "It is too long: 5 million letters is the most. Leave something out, or make two of it.");
    let { text, count: secrets } = takeOutSecrets(given);
    const now = new Date().toISOString();
    const all = new Map(kept.map((f) => [this.file(f).name, f]));
    for (const f of files) {
      let { bytes } = f;
      if (isText(f.type)) {
        const clean = takeOutSecrets(bytes.toString("utf8"));
        secrets += clean.count;
        if (clean.count > 0) bytes = Buffer.from(clean.text);
      }
      if (bytes.length > MAX_FILE) throw new AppError("bad_request", `${f.name} is too big: 5 MB is the most for one file.`);
      const fileId = randomUUID();
      this.db.prepare("INSERT INTO artifact_files (id, artifact_id, name, type, size, bytes) VALUES (?, ?, ?, ?, ?, ?)").run(fileId, id, f.name, f.type, bytes.length, bytes);
      all.set(f.name, fileId);
    }
    if ([...all.values()].reduce((sum, f) => sum + this.file(f).size, 0) > MAX_FILES) throw new AppError("bad_request", "The files are too big together: 15 MB is the most.");
    const n = ((this.db.prepare("SELECT MAX(n) AS n FROM artifact_versions WHERE artifact_id = ?").get(id) as Row).n as number | null ?? 0) + 1;
    this.db
      .prepare("INSERT INTO artifact_versions (artifact_id, n, made_by, thread_id, note, text, size, start, files_json, secrets, unfinished, command_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)")
      .run(id, n, by, threadId, note, text, Buffer.byteLength(text), text.slice(0, START), JSON.stringify([...all.values()]), secrets, commandId, now);
    this.db.prepare("UPDATE artifacts SET version = ?, updated_at = ?, deleted_at = NULL WHERE id = ?").run(n, now, id);
    return { version: n, secrets };
  }

  private file(id: string): ArtifactFile & { bytes: Uint8Array } {
    return this.db.prepare("SELECT name, type, size, bytes FROM artifact_files WHERE id = ?").get(id) as unknown as ArtifactFile & { bytes: Uint8Array };
  }

  private row(id: string): ArtifactRow | null {
    const r = this.db.prepare(`${ROWS} WHERE a.id = ?`).get(id) as Row | undefined;
    return r ? this.show(r) : null;
  }
  private show(r: Row, chatOf = (id: string): Thread | null => this.chats.getThread(id)): ArtifactRow {
    const threadId = r.thread_id as string | null;
    const thread = threadId === null ? null : chatOf(threadId);
    const gone = threadId !== null && (!thread || thread.deletedAt !== null);
    return {
      id: r.id as string,
      title: r.title as string,
      kind: r.kind as ArtifactKind,
      language: r.language as string | null,
      projectId: r.project_id as string | null,
      repo: r.repo as string | null,
      threadId,
      chat: (gone ? null : thread?.title) ?? (r.chat as string | null),
      chatGone: gone,
      version: r.version as number,
      size: r.size as number,
      start: r.start as string,
      light: r.light === r.version,
      dark: r.dark === r.version,
      pinned: r.pinned_at !== null,
      unfinished: r.unfinished === 1,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      deletedAt: r.deleted_at as string | null,
    };
  }

  private set(id: string, what: string, value: string | null): void {
    if (this.whole(() => this.db.prepare(`UPDATE artifacts SET ${what} WHERE id = ?`).run(value, id)).changes === 0) throw GONE();
  }

  /** All of it or nothing. */
  private whole<T>(work: () => T): T {
    this.db.exec("SAVEPOINT artifact");
    let done: T;
    try {
      done = work();
      this.db.exec("RELEASE artifact");
    } catch (err) {
      // A full disk ends all of it by itself.
      if (this.db.isTransaction) this.db.exec("ROLLBACK TO artifact; RELEASE artifact");
      if ((err as { errcode?: number }).errcode === 13) throw new AppError("internal", "The disk is full, so nothing was saved. Free some space and try again.");
      throw err;
    }
    this.changes.tell("artifacts");
    return done;
  }
}

const ROWS = `SELECT a.*, v.size, v.start, v.unfinished,
  (SELECT version FROM artifact_pictures p WHERE p.artifact_id = a.id AND p.dark = 0) AS light,
  (SELECT version FROM artifact_pictures p WHERE p.artifact_id = a.id AND p.dark = 1) AS dark
  FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id AND v.n = a.version`;

function readOf(w: Writing): Read {
  const before = w.read;
  if (before?.json === w.json) return before;
  const got = fieldsSoFar(w.json);
  const text = got.text === undefined ? null : takeOutSecrets(got.text).text;
  return (w.read = { json: w.json, got, text, turn: before?.text == null ? (before?.turn ?? 1) : before.turn + (text?.startsWith(before.text) ? 0 : 1) });
}

function kindOf(kind: string): ArtifactKind {
  const found = KINDS.find((k) => k === kind.trim().toLowerCase());
  if (!found) throw new AppError("bad_request", `The kind has to be one of: ${KINDS.join(", ")}.`);
  return found;
}
function titleOf(title: string): string {
  const clean = takeOutSecrets(title.replace(/\s+/g, " ").trim()).text.slice(0, 120);
  if (clean === "") throw new AppError("bad_request", "Give it a name.");
  return clean;
}
/** `files/sales.csv` in the text is the file of that name. */
export const fileName = (path: string): string => basename(path).replace(/[^\p{L}\p{N}._ -]/gu, "-").slice(0, 100);
