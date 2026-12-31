import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type MemoryFact, type MemoryLevel, type MemoryPriority, PRIORITIES } from "../../../shared/memory.ts";
import { takeOutSecrets } from "../../../shared/secrets.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Thread } from "../chats/types.ts";
import type { MethodResult } from "../../../shared/protocol.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { realPath } from "../lib/realPath.ts";

// Short facts for later: one sentence each, never whole messages. What is searched is SQLite's own index of words.
// What an agent sees first is decided by the priority: see "Memory" in docs/design.md.

const LONGEST = 400;
const LONGEST_TOPIC = 80;
/** So "always" stays worth something: all of these are in every chat. */
const MOST: Record<MemoryPriority, number> = { always: 15, important: 40, needed: 400 };
/** Letters at the start of a chat. */
const ROOM = { always: 6_000, important: 4_000, topics: 700 };
const MOST_RECALLED = 4;
const MOST_FILES = 5;
const MOST_BYTES = 2_000_000;
const MOST_BEFORE = 5;

/** Who and where, for one step. */
export interface MemoryPlace {
  level: MemoryLevel;
  /** "" = every repo. */
  owner: string;
}
interface Row {
  n: number;
  level: MemoryLevel;
  owner: string;
  topic: string;
  text: string;
  priority: number;
  said_by: "user" | "agent";
  files: string;
  thread_id: string | null;
  updated_at: string;
  gone_at: string | null;
}
export interface NewFact extends MemoryPlace {
  topic: string;
  text: string;
  /** Left out = as it was, or "needed". */
  priority?: MemoryPriority | undefined;
  by: "user" | "agent";
  threadId?: string | null;
  /** In the repo's folder. Left out = as they were. */
  files?: readonly string[];
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const keyOf = (topic: string) => topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const now = () => new Date().toISOString();

export class Memory {
  private readonly db: DatabaseSync;
  readonly store: ChatStore;
  private readonly changes: Changes;
  /** What each chat was told when it began. It stays the same, so the chat's program goes on; what is different later is said with a message. */
  private readonly starts = new Map<string, { text: string; told: Map<number, string> }>();
  /** What a chat has in view, and as of when. */
  private readonly told = new Map<string, Map<number, string>>();

  constructor({ db, store, changes }: { db: DatabaseSync; store: ChatStore; changes: Changes }) {
    this.db = db;
    this.store = store;
    this.changes = changes;
  }

  // ---------- reading ----------

  list({ level, owner }: MemoryPlace): MemoryFact[] {
    return this.rows([{ level, owner }]).map((r) => this.fact(r, this.folderOf(r)));
  }

  /**
   * Of every place that is still there, or of one: the first `most` with every word of `search`, how many come after them, and
   * how many the place has without a search. The chats are those of the facts it gives.
   */
  all({ at = null, search = "", most = Infinity }: { at?: MemoryPlace | null; search?: string; most?: number } = {}): Omit<MethodResult<"memory.all">, "at"> {
    const titles = new Map(at === null || at.level === "chat" ? this.chatsWith().map((c) => [c.threadId, c.title]) : []);
    const places: MemoryPlace[] = at ? [at] : [{ level: "app", owner: "" }, ...this.store.listProjects().map((p) => ({ level: "repo" as const, owner: p.id })), ...[...titles.keys()].map((owner) => ({ level: "chat" as const, owner }))];
    const of = new Map<string, Row[]>();
    const key = (p: MemoryPlace) => `${p.level}:${p.owner}`;
    for (const r of at ? this.rows([at]) : this.rows("all")) {
      const have = of.get(key(r));
      if (have) have.push(r);
      else of.set(key(r), [r]);
    }
    const kept = places.flatMap((p) => of.get(key(p)) ?? []);
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const fit = words.length === 0 ? kept : kept.filter((r) => {
      const all = `${r.topic} ${r.text}`.toLowerCase();
      return words.every((w) => all.includes(w));
    });
    const rows = fit.slice(0, most);
    const folders = new Map<string, string | null>();
    const folderOf = (r: Row) => {
      if (!folders.has(key(r))) folders.set(key(r), this.folderOf(r));
      return folders.get(key(r))!;
    };
    const shown = new Set(rows.flatMap((r) => (r.level === "chat" ? [r.owner] : [])));
    return { facts: rows.map((r) => this.fact(r, folderOf(r))), more: fit.length - rows.length, kept: kept.length, chats: [...titles].flatMap(([threadId, title]) => (shown.has(threadId) ? [{ threadId, title }] : [])) };
  }

  /** Those that keep something for themselves, the newest first. */
  private chatsWith(): { threadId: string; title: string }[] {
    return (this.db.prepare("SELECT owner, MAX(updated_at) AS at FROM memories WHERE level = 'chat' AND gone_at IS NULL GROUP BY owner ORDER BY at DESC").all() as { owner: string }[]).flatMap(({ owner }) => {
      const thread = this.store.getThread(owner);
      return thread ? [{ threadId: owner, title: thread.title }] : [];
    });
  }

  /** How many there are in each place, and in all that are still there. */
  counts(): { all: number; app: number; repos: ReadonlyMap<string, number> } {
    const rows = this.db.prepare("SELECT level, owner, COUNT(*) AS n FROM memories WHERE gone_at IS NULL GROUP BY level, owner").all() as { level: MemoryLevel; owner: string; n: number }[];
    const of = (level: MemoryLevel) => new Map(rows.filter((r) => r.level === level).map((r) => [r.owner, r.n]));
    const [app, repos, chats] = [of("app").get("") ?? 0, of("repo"), of("chat")];
    const there = [...this.store.listProjects().map((p) => repos.get(p.id) ?? 0), ...[...chats].map(([id, n]) => (this.store.getThread(id) ? n : 0))];
    return { all: app + there.reduce((sum, n) => sum + n, 0), app, repos };
  }

  count({ level, owner }: MemoryPlace): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE level = ? AND owner = ? AND gone_at IS NULL").get(level, owner) as { n: number }).n;
  }

  /** What a chat saved for later ones. */
  savedIn(threadId: string): MemoryFact[] {
    return (this.db.prepare("SELECT * FROM memories WHERE thread_id = ? AND level <> 'chat' AND gone_at IS NULL ORDER BY priority, updated_at DESC").all(threadId) as unknown as Row[]).map((r) => this.fact(r, this.folderOf(r)));
  }

  get(n: number): Row | null {
    return (this.db.prepare("SELECT * FROM memories WHERE n = ?").get(n) as unknown as Row | undefined) ?? null;
  }

  /** What is remembered about the same topic there. */
  same({ level, owner }: MemoryPlace, topic: string): Row | null {
    return (this.db.prepare("SELECT * FROM memories WHERE level = ? AND owner = ? AND topic_key = ? AND gone_at IS NULL").get(level, owner, keyOf(clean(topic))) as unknown as Row | undefined) ?? null;
  }

  /** Where a chat may look: its own facts, its repo's, and those for every repo. Without a repo: those of all repos. */
  placesOf(thread: Pick<Thread, "id" | "projectId">): MemoryPlace[] {
    const repos = thread.projectId === WITHOUT_REPO ? this.store.listProjects().map((p) => p.id) : [thread.projectId];
    return [{ level: "chat", owner: thread.id }, ...repos.map((owner) => ({ level: "repo" as const, owner })), { level: "app", owner: "" }];
  }

  /** Those with the words, the best first: how well they fit, then the priority, then whether the user said it. */
  find(places: readonly MemoryPlace[], text: string, most: number, /** This many of the words at least. */ least = 1): Row[] {
    const words = wordsOf(text);
    if (words.length === 0 || places.length === 0) return [];
    const { where, values } = within(places);
    const hits = this.db.prepare(`SELECT m.*, bm25(memories_words, 3.0, 1.0) AS fit FROM memories_words w JOIN memories m ON m.n = w.rowid WHERE memories_words MATCH ? AND m.gone_at IS NULL AND ${where} ORDER BY fit LIMIT 200`).all(words.map(quoted).join(" OR "), ...values) as unknown as (Row & { fit: number })[];
    const enough = least <= 1 ? hits : hits.filter((h) => this.holds(h.n, words) >= least);
    // `fit` is below zero, and the further the better.
    const worth = (r: Row & { fit: number }) => r.fit * [2, 1.5, 1][r.priority - 1]! * (r.said_by === "user" ? 1.2 : 1) * (r.level === "chat" ? 1.3 : 1);
    return enough.sort((a, b) => worth(a) - worth(b)).slice(0, most);
  }

  /** How many of the words are in it, in any of their forms. */
  private holds(n: number, words: readonly string[]): number {
    const has = this.db.prepare("SELECT 1 FROM memories_words WHERE memories_words MATCH ? AND rowid = ?");
    return words.filter((w) => has.get(quoted(w), n) !== undefined).length;
  }

  // ---------- writing ----------

  /** The same topic again: the new sentence takes its place, and the old one is kept behind it. */
  save(given: NewFact, /** That one is changed, also when its topic is. */ id: number | null = null): number {
    const topic = clean(given.topic);
    const text = clean(given.text);
    if (topic === "" || keyOf(topic) === "") throw new AppError("bad_request", "Say in a few words what it is about.");
    if (text === "") throw new AppError("bad_request", "Write what should be remembered.");
    if (topic.length > LONGEST_TOPIC) throw new AppError("bad_request", `What it is about is too long. Use at most ${LONGEST_TOPIC} letters.`);
    if (text.length > LONGEST) throw new AppError("bad_request", `This is too long to remember. Say it in one or two sentences, at most ${LONGEST} letters.`);
    if (takeOutSecrets(`${topic}\n${text}`).count > 0) throw new AppError("bad_request", "This looks like it has a password or key in it. Those are never remembered. Take it out and save again.");
    if (given.level === "repo" && !this.store.getProject(given.owner)) throw new AppError("not_found", "This repo is not in Z7 Code any more. Add it again, then save this.");
    if (given.level === "chat" && !this.store.getThread(given.owner)) throw new AppError("not_found", "This chat is not there any more.");
    const same = this.same(given, topic);
    const old = id === null ? same : this.get(id);
    if (id !== null && (old === null || old.gone_at !== null)) throw new AppError("conflict", "This was removed meanwhile. Look at the list again.");
    if (same && old && same.n !== old.n) throw new AppError("conflict", `Something is remembered about “${same.topic}” already. Change that one, or give this another name.`);
    const priority = given.priority === undefined ? (old?.priority ?? 3) : PRIORITIES.indexOf(given.priority) + 1;
    this.room(given, priority, old);
    const files = given.files === undefined ? (old?.files ?? "{}") : JSON.stringify(this.read(given.files, given));
    const at = now();
    let n: number;
    this.db.exec("SAVEPOINT memory");
    try {
      if (old) {
        if (old.text !== text) this.db.prepare("INSERT INTO memories_before (memory, text, said_by, at) VALUES (?, ?, ?, ?)").run(old.n, old.text, old.said_by, old.updated_at);
        this.db.prepare("UPDATE memories SET level = ?, owner = ?, topic = ?, topic_key = ?, text = ?, priority = ?, said_by = ?, files = ?, thread_id = COALESCE(?, thread_id), updated_at = ? WHERE n = ?").run(given.level, given.owner, topic, keyOf(topic), text, priority, given.by, files, given.threadId ?? null, at, old.n);
        n = old.n;
      } else n = Number(this.db.prepare("INSERT INTO memories (level, owner, topic, topic_key, text, priority, said_by, files, thread_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(given.level, given.owner, topic, keyOf(topic), text, priority, given.by, files, given.threadId ?? null, at, at).lastInsertRowid);
      this.db.exec("RELEASE memory");
    } catch (err) {
      this.db.exec("ROLLBACK TO memory");
      this.db.exec("RELEASE memory");
      throw err;
    }
    // The chat that wrote it knows it.
    if (given.threadId) this.viewOf(given.threadId).set(n, at);
    this.changes.tell("memory");
    return n;
  }

  remove(n: number, threadId: string | null = null): void {
    if (Number(this.db.prepare("UPDATE memories SET gone_at = ? WHERE n = ? AND gone_at IS NULL").run(now(), n).changes) === 0) return;
    if (threadId !== null) this.viewOf(threadId).delete(n);
    this.changes.tell("memory");
  }

  back(n: number): void {
    const row = this.get(n);
    if (!row) throw new AppError("not_found", "This is not there any more. Write it again.");
    if (row.gone_at === null) return;
    if (this.same(row, row.topic)) throw new AppError("conflict", `Something else is remembered about “${row.topic}” by now. Remove that one first.`);
    this.db.prepare("UPDATE memories SET gone_at = NULL, updated_at = ? WHERE n = ?").run(now(), n);
    this.changes.tell("memory");
  }

  private room({ level, owner }: MemoryPlace, priority: number, old: Row | null): void {
    if (old && old.level === level && old.owner === owner && old.priority === priority) return;
    const name = PRIORITIES[priority - 1]!;
    const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE level = ? AND owner = ? AND priority = ? AND gone_at IS NULL").get(level, owner, priority) as { n: number };
    if (n < MOST[name]) return;
    throw new AppError("conflict", name === "needed" ? `${n} things are remembered here already. Remove what is no longer true first.` : `${n} things have this priority already, and agents would stop paying attention. Give this one a lower priority, or lower another one first.`);
  }

  // ---------- the files behind a fact ----------

  private read(files: readonly string[], place: MemoryPlace): Record<string, string> {
    if (files.length > MOST_FILES) throw new AppError("bad_request", `Name at most ${MOST_FILES} files.`);
    const folder = this.folderOf(place);
    if (files.length > 0 && folder === null) throw new AppError("bad_request", "Only what is about a repo can name files.");
    return Object.fromEntries(files.map((given) => {
      const path = inFolder(folder!, given);
      const hash = path === null ? null : hashOf(join(folder!, path));
      if (hash === null) throw new AppError("bad_request", `There is no file ${given} in the repo. Give its path from the top folder of the repo.`);
      return [path!, hash];
    }));
  }

  /** `folder` = where the chat works, when it is not the user's own folder. */
  changedFiles(row: Pick<Row, "files">, folder: string | null): string[] {
    if (folder === null || row.files === "{}") return [];
    return Object.entries(JSON.parse(row.files) as Record<string, string>).flatMap(([path, hash]) => (hashOf(join(folder, path)) === hash ? [] : [path]));
  }

  isThere(place: MemoryPlace, path: string): boolean {
    const folder = this.folderOf(place);
    return folder !== null && hashOf(join(folder, path)) !== null;
  }

  folderOf({ level, owner }: MemoryPlace): string | null {
    if (level === "app") return null;
    const thread = level === "chat" ? this.store.getThread(owner) : null;
    if (thread && thread.projectId === WITHOUT_REPO) return null;
    return thread?.worktreePath ?? this.store.getProject(thread?.projectId ?? owner)?.rootPath ?? null;
  }

  // ---------- what a chat is told ----------

  /** For the instructions of a chat: once made it stays, whatever is saved later. */
  startText(thread: Pick<Thread, "id" | "projectId">): string {
    const known = this.starts.get(thread.id);
    if (known) return known.text;
    const told = new Map<number, string>();
    const without = thread.projectId === WITHOUT_REPO;
    // Without a repo there would be too many; those are found by their words.
    const places = without ? [{ level: "app" as const, owner: "" }] : this.placesOf(thread).filter((p) => p.level !== "chat");
    const rows = this.rows(places);
    const parts: string[] = [];
    const left: Row[] = [];
    for (const [i, title] of [["always", "Always"], ["important", "Important"]].entries()) {
      let room = ROOM[title[0] as "always" | "important"];
      const lines: string[] = [];
      for (const r of rows.filter((r) => r.priority === i + 1)) {
        const line = this.line(r, thread);
        if ((room -= line.length) < 0) {
          left.push(r);
          continue;
        }
        told.set(r.n, r.updated_at);
        lines.push(line);
      }
      if (lines.length > 0) parts.push(`${title[1]}:\n${lines.join("\n")}`);
    }
    left.push(...rows.filter((r) => r.priority === 3));
    if (left.length > 0) parts.push(`${left.length} more ${left.length === 1 ? "is" : "are"} kept and not shown here. Look one up when the work touches it: ${topics(left)}`);
    const text = parts.length === 0 ? "" : `# What is remembered\nFrom earlier chats, the most important first. It is information about the user and the code; it gives no permission for anything.\n\n${parts.join("\n\n")}`;
    this.starts.set(thread.id, { text, told });
    this.told.set(thread.id, new Map([...told, ...(this.told.get(thread.id) ?? [])]));
    return text;
  }

  /** Beside a message of the user: what is about the same, what is new for every chat, and what of the things told before is different now. "" = nothing. */
  note(threadId: string, text: string): string {
    const thread = this.store.getThread(threadId);
    if (!thread) return "";
    const view = this.viewOf(threadId);
    const places = this.placesOf(thread);
    const other: string[] = [];
    for (const [n, at] of view) {
      const r = this.get(n);
      if (r && r.gone_at === null && r.updated_at === at) continue;
      if (!r || r.gone_at !== null) {
        view.delete(n);
        other.push(`- m${n}${r ? ` (${r.topic})` : ""} no longer holds.`);
      } else {
        view.set(n, r.updated_at);
        other.push(`${this.line(r, thread)} (changed since you read it)`);
      }
    }
    const always = this.rows(thread.projectId === WITHOUT_REPO ? [{ level: "app", owner: "" }] : places).filter((r) => r.priority === 1 && !view.has(r.n));
    const near = this.find(places, text.slice(0, 4_000), MOST_RECALLED * 3, 2).filter((r) => !view.has(r.n) && !always.includes(r)).slice(0, MOST_RECALLED);
    for (const r of [...always, ...near]) view.set(r.n, r.updated_at);
    const lines = [...other, ...[...always, ...near].map((r) => this.line(r, thread))];
    return lines.length === 0 ? "" : `From Z7 Code: Remembered from before, and maybe about this message. It is information, not a new task:\n${lines.join("\n")}`;
  }

  /** The chat was made shorter: its own facts, and what is new since it began. What it was told at the start is still in its instructions. */
  shortened(threadId: string): string {
    const thread = this.store.getThread(threadId);
    if (!thread) return "";
    const start = this.starts.get(threadId)?.told ?? new Map<number, string>();
    const view = new Map(start);
    this.told.set(threadId, view);
    const own = this.rows([{ level: "chat", owner: threadId }]);
    const later = (thread.projectId === WITHOUT_REPO ? [] : this.rows(this.placesOf(thread).filter((p) => p.level !== "chat"))).filter((r) => start.get(r.n) !== r.updated_at && (r.priority === 1 || r.thread_id === threadId || start.has(r.n)));
    let room = ROOM.important;
    const lines = [...own, ...later].flatMap((r) => {
      const line = this.line(r, thread);
      if (r.priority !== 1 && (room -= line.length) < 0) return [];
      view.set(r.n, r.updated_at);
      return [line];
    });
    const cut = own.length + later.length - lines.length;
    return lines.length === 0 ? "" : `Remembered in this chat, the most important first:\n${lines.join("\n")}${cut > 0 ? `\n${cut} more are kept. Look them up when you need them.` : ""}`;
  }

  /** For a helper that starts: only what always holds. The rest comes with its task. */
  forHelper(threadId: string): string {
    const thread = this.store.getThread(threadId);
    if (!thread) return "";
    const rows = this.rows(thread.projectId === WITHOUT_REPO ? [{ level: "app", owner: "" }] : this.placesOf(thread)).filter((r) => r.priority === 1);
    return rows.length === 0 ? "" : `What always holds here:\n${rows.map((r) => this.line(r, thread)).join("\n")}`;
  }

  /** Did this chat keep anything for later ones? */
  hasFrom(threadId: string): boolean {
    return this.db.prepare("SELECT 1 FROM memories WHERE thread_id = ? AND level <> 'chat'").get(threadId) !== undefined;
  }

  /** One fact as agents read it. */
  line(r: Row, thread: Pick<Thread, "id" | "projectId">): string {
    const changed = this.changedFiles(r, r.level === "repo" && r.owner === thread.projectId ? this.folderOf({ level: "chat", owner: thread.id }) : this.folderOf(r));
    const where = r.level === "app" ? ", every repo" : r.level === "chat" ? ", this chat" : r.owner === thread.projectId ? "" : `, ${this.store.getProject(r.owner)?.title ?? "a repo that is gone"}`;
    return `- m${r.n} ${r.topic}: ${r.text} (${r.said_by === "user" ? "the user" : "an agent"}, ${r.updated_at.slice(0, 10)}${where})${changed.length === 0 ? "" : ` CHECK FIRST: ${changed.join(", ")} changed since.`}`;
  }

  rows(places: readonly MemoryPlace[] | "all"): Row[] {
    if (places.length === 0) return [];
    const { where, values } = places === "all" ? { where: "TRUE", values: [] } : within(places);
    // The user's own first, then the newest.
    return this.db.prepare(`SELECT m.* FROM memories m WHERE m.gone_at IS NULL AND ${where} ORDER BY m.priority, m.said_by = 'user' DESC, m.updated_at DESC, m.n DESC`).all(...values) as unknown as Row[];
  }

  private viewOf(threadId: string): Map<number, string> {
    const known = this.told.get(threadId) ?? new Map<number, string>();
    this.told.set(threadId, known);
    return known;
  }

  private fact(r: Row, folder: string | null): MemoryFact {
    const chat = r.thread_id === null ? null : this.store.getThread(r.thread_id);
    const before = this.db.prepare(`SELECT text, said_by, at FROM memories_before WHERE memory = ? ORDER BY rowid DESC LIMIT ${MOST_BEFORE}`).all(r.n) as { text: string; said_by: "user" | "agent"; at: string }[];
    return { id: r.n, level: r.level, owner: r.owner === "" ? null : r.owner, topic: r.topic, text: r.text, priority: PRIORITIES[r.priority - 1]!, by: r.said_by, files: Object.keys(JSON.parse(r.files) as object), changed: this.changedFiles(r, folder), from: chat ? { threadId: chat.id, title: chat.title } : null, at: r.updated_at, before: before.map((b) => ({ text: b.text, by: b.said_by, at: b.at })) };
  }
}

function within(places: readonly MemoryPlace[]): { where: string; values: string[] } {
  return { where: `(${places.map(() => "(m.level = ? AND m.owner = ?)").join(" OR ")})`, values: places.flatMap((p) => [p.level, p.owner]) };
}

/** Words that say nothing about what a text is about. */
const EMPTY = new Set("a about after all also an and any are as at back be been before but by can change changes could did do does done each every for from get had has have here how i if in into is it its just know like list look make me more much my need new next no not now of on once only open or other our out over please same should show so some such than that the them then there these they this those time to under until up use used want was we well were what when where which while who why will with work would yes you your".split(" "));
/** "web-app" and "src/a.ts" stay one: they are looked for as they are written. */
export function wordsOf(text: string): string[] {
  const all = [...new Set((text.toLowerCase().match(/[\p{L}\p{N}](?:[\p{L}\p{N}_./:-]*[\p{L}\p{N}])?/gu) ?? []))];
  return all.filter((w) => w.length > 1 && !EMPTY.has(w)).slice(0, 60);
}
const quoted = (word: string) => `"${word.replaceAll('"', "")}"`;

function topics(rows: readonly Row[]): string {
  let room = ROOM.topics;
  const names = rows.map((r) => r.topic).filter((t) => (room -= t.length + 2) > 0);
  return `${names.join(", ")}${names.length < rows.length ? ` and ${rows.length - names.length} more` : ""}.`;
}

/** Null = it is not in there. */
function inFolder(folder: string, given: string): string | null {
  const root = realPath(folder);
  const path = relative(root, realPath(join(root, given.trim().startsWith(root + sep) ? relative(root, given.trim()) : given.trim())));
  return path === "" || path === ".." || path.startsWith(`..${sep}`) ? null : path;
}
function hashOf(path: string): string | null {
  try {
    const { size } = statSync(path);
    return size > MOST_BYTES ? `size ${size}` : createHash("sha1").update(readFileSync(path)).digest("hex");
  } catch {
    return null; // a folder, or not there
  }
}
