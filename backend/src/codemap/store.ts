import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Shape, Way } from "./shape.ts";
import type { Lang, ReadFile, SymbolKind, UseKind } from "./types.ts";

// A database of its own: all of it can be made again from the code, so it is in no backup and is thrown away when its
// shape changes. What a file says is kept once by its content; a folder only says which contents it has. So the copy of a
// repo costs next to nothing, and a file that is gone is gone with its one row.

/**
 * Another number = all is read again. It comes from the code that reads: what an older reader saw in a file is not kept
 * after an update, and nobody has to think of it.
 */
export function shapeOf(folder: string): number {
  const sum = createHash("sha256");
  for (const name of readdirSync(folder).sort()) if (/\.(ts|js)$/.test(name) && !/\.test\./.test(name)) sum.update(name).update(readFileSync(join(folder, name)));
  for (const more of ["grammars", "meaning"]) {
    const inside = join(folder, more);
    if (existsSync(inside)) for (const name of readdirSync(inside).sort()) sum.update(`${name} ${statSync(join(inside, name)).size}`);
  }
  return sum.digest().readUInt32BE(0) >>> 1 || 1;
}
const SHAPE = shapeOf(import.meta.dirname);
/** So many changes of files are kept for each folder. */
const MOST_NEWS = 200;

export interface Sym {
  id: number;
  blob: number;
  path: string;
  name: string;
  kind: SymbolKind;
  parent: number | null;
  line: number;
  end: number;
  sign: string;
  doc: string;
  open: number;
  note: string;
  /** Of a route: what it hangs on. */
  group: string;
}
export interface Join {
  path: string;
  by: number | null;
  into: string | null;
  name: string;
  prefix: string;
  line: number;
}
export interface Use {
  path: string;
  /** The symbol it stands in. */
  by: number | null;
  name: string;
  how: UseKind;
  line: number;
  on: string;
}
export interface Bring {
  path: string;
  from: string;
  name: string;
  as: string;
  line: number;
  out: number;
}
/** What stands at a place about its data, see shape.ts. */
export interface DataRow {
  path: string;
  by: number | null;
  way: Way;
  line: number;
  shape: Shape;
}
export interface FileRow {
  path: string;
  blob: number;
  size: number;
  mtime: number;
}

/** What happened to a file. The lists are names of what stands in it: "Orders.save". */
export interface News {
  path: string;
  kind: "new" | "changed" | "moved" | "gone";
  /** Where it was before it moved. */
  was: string | null;
  at: string;
  added: string[];
  changed: string[];
  gone: string[];
}

const SYM = "s.id, s.blob, f.path, s.name, s.kind, s.parent, s.line, s.end, s.sign, s.doc, s.open, s.note, s.hangs AS \"group\"";

export class MapStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    try {
      this.db = this.opened(file);
    } catch {
      // Damaged. Nothing is lost: it is made from the code again.
      for (const end of ["", "-wal", "-shm"]) rmSync(`${file}${end}`, { force: true });
      this.db = this.opened(file);
    }
  }

  private opened(file: string): DatabaseSync {
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA busy_timeout = 5000;");
    const { user_version: shape } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (shape !== SHAPE) this.fresh(db);
    return db;
  }

  private fresh(db: DatabaseSync): void {
    db.exec(`
      DROP TABLE IF EXISTS shapes; DROP TABLE IF EXISTS reads; DROP TABLE IF EXISTS joins; DROP TABLE IF EXISTS texts; DROP TABLE IF EXISTS news; DROP TABLE IF EXISTS words; DROP TABLE IF EXISTS imports; DROP TABLE IF EXISTS uses; DROP TABLE IF EXISTS symbols; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS blobs; DROP TABLE IF EXISTS folders;
      CREATE TABLE folders (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, at TEXT, about TEXT NOT NULL DEFAULT '');
      CREATE TABLE blobs (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, lang TEXT NOT NULL, lines INTEGER NOT NULL, doc TEXT NOT NULL);
      CREATE TABLE files (folder INTEGER NOT NULL, path TEXT NOT NULL, blob INTEGER NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL, PRIMARY KEY (folder, path)) WITHOUT ROWID;
      CREATE INDEX files_blob ON files(blob, folder);
      CREATE TABLE symbols (id INTEGER PRIMARY KEY, blob INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, parent INTEGER, line INTEGER NOT NULL, end INTEGER NOT NULL, sign TEXT NOT NULL, doc TEXT NOT NULL, open INTEGER NOT NULL, note TEXT NOT NULL, sum TEXT NOT NULL, hangs TEXT NOT NULL, mean BLOB);
      CREATE INDEX symbols_blob ON symbols(blob);
      CREATE INDEX symbols_name ON symbols(name COLLATE NOCASE);
      CREATE TABLE uses (blob INTEGER NOT NULL, by INTEGER, name TEXT NOT NULL, how TEXT NOT NULL, line INTEGER NOT NULL, dot TEXT NOT NULL);
      CREATE INDEX uses_name ON uses(name, blob);
      CREATE INDEX uses_blob ON uses(blob, by);
      CREATE TABLE imports (blob INTEGER NOT NULL, source TEXT NOT NULL, name TEXT NOT NULL, alias TEXT NOT NULL, line INTEGER NOT NULL, handed INTEGER NOT NULL);
      CREATE INDEX imports_blob ON imports(blob);
      CREATE INDEX imports_name ON imports(name);
      CREATE TABLE joins (blob INTEGER NOT NULL, by INTEGER, upon TEXT, name TEXT NOT NULL, prefix TEXT NOT NULL, line INTEGER NOT NULL);
      CREATE INDEX joins_blob ON joins(blob);
      CREATE TABLE texts (blob INTEGER NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL);
      CREATE INDEX texts_blob ON texts(blob);
      CREATE TABLE shapes (blob INTEGER NOT NULL, by INTEGER, way TEXT NOT NULL, line INTEGER NOT NULL, shape TEXT NOT NULL);
      CREATE INDEX shapes_blob ON shapes(blob);
      CREATE TABLE reads (blob INTEGER NOT NULL, by INTEGER, names TEXT NOT NULL);
      CREATE INDEX reads_blob ON reads(blob);
      CREATE INDEX uses_how ON uses(how, blob) WHERE how IN ('asks', 'extends');
      CREATE TABLE news (id INTEGER PRIMARY KEY, folder INTEGER NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, was TEXT, at TEXT NOT NULL, parts TEXT NOT NULL);
      CREATE INDEX news_folder ON news(folder, id);
      CREATE VIRTUAL TABLE words USING fts5(name, about, content='', contentless_delete=1, tokenize="porter unicode61");
      PRAGMA user_version = ${SHAPE};
    `);
  }

  close(): void {
    this.db.close();
  }

  all<T>(sql: string, ...values: (string | number | null)[]): T[] {
    return this.db.prepare(sql).all(...values) as unknown as T[];
  }

  atOnce<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = work();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  // ---------- folders ----------

  folders(): { id: number; path: string; at: string | null }[] {
    return this.all("SELECT id, path, at FROM folders");
  }

  folder(path: string): number {
    this.db.prepare("INSERT OR IGNORE INTO folders (path) VALUES (?)").run(path);
    return this.all<{ id: number }>("SELECT id FROM folders WHERE path = ?", path)[0]!.id;
  }

  isRead(path: string): number | null {
    return this.all<{ id: number }>("SELECT id FROM folders WHERE path = ? AND at IS NOT NULL", path)[0]?.id ?? null;
  }

  done(folder: number): void {
    this.db.prepare("UPDATE folders SET at = ? WHERE id = ?").run(new Date().toISOString(), folder);
  }

  about(path: string): string {
    return this.all<{ about: string }>("SELECT about FROM folders WHERE path = ? AND at IS NOT NULL", path)[0]?.about ?? "";
  }

  setAbout(folder: number, about: string): void {
    this.db.prepare("UPDATE folders SET about = ? WHERE id = ?").run(about, folder);
  }

  forget(folder: number): void {
    this.db.prepare("DELETE FROM files WHERE folder = ?").run(folder);
    this.db.prepare("DELETE FROM news WHERE folder = ?").run(folder);
    this.db.prepare("DELETE FROM folders WHERE id = ?").run(folder);
  }

  addNews(folder: number, all: readonly News[]): void {
    const add = this.db.prepare("INSERT INTO news (folder, path, kind, was, at, parts) VALUES (?, ?, ?, ?, ?, ?)");
    for (const { path, kind, was, at, added, changed, gone } of all.slice(-MOST_NEWS)) add.run(folder, path, kind, was, at, JSON.stringify([added, changed, gone]));
    this.db.prepare("DELETE FROM news WHERE folder = ? AND id NOT IN (SELECT id FROM news WHERE folder = ? ORDER BY id DESC LIMIT ?)").run(folder, folder, MOST_NEWS);
  }

  /** The newest first. */
  news(folder: number, most: number): News[] {
    return this.all<{ path: string; kind: News["kind"]; was: string | null; at: string; parts: string }>("SELECT path, kind, was, at, parts FROM news WHERE folder = ? ORDER BY at DESC, id DESC LIMIT ?", folder, most).map(({ parts, ...n }) => {
      const [added, changed, gone] = JSON.parse(parts) as [string[], string[], string[]];
      return { ...n, added, changed, gone };
    });
  }

  /** What stands in a content: its name with its class, and what its text was. */
  partsOf(blob: number): { name: string; sum: string; line: number; end: number }[] {
    return this.all("SELECT CASE WHEN p.name IS NULL THEN s.name ELSE p.name || '.' || s.name END AS name, s.sum, s.line, s.end FROM symbols s LEFT JOIN symbols p ON p.id = s.parent WHERE s.blob = ? AND s.kind <> 'route'", blob);
  }

  linesOf(folder: number): Map<string, number> {
    return new Map(this.all<{ path: string; lines: number }>("SELECT f.path, b.lines FROM files f JOIN blobs b ON b.id = f.blob WHERE f.folder = ?", folder).map((r) => [r.path, r.lines]));
  }

  files(folder: number): FileRow[] {
    return this.all("SELECT path, blob, size, mtime FROM files WHERE folder = ? ORDER BY path", folder);
  }

  file(folder: number, path: string): FileRow | null {
    return this.all<FileRow>("SELECT path, blob, size, mtime FROM files WHERE folder = ? AND path = ?", folder, path)[0] ?? null;
  }
  put(folder: number, { path, blob, size, mtime }: FileRow): void {
    this.db.prepare("INSERT INTO files (folder, path, blob, size, mtime) VALUES (?, ?, ?, ?, ?) ON CONFLICT (folder, path) DO UPDATE SET blob = excluded.blob, size = excluded.size, mtime = excluded.mtime").run(folder, path, blob, size, mtime);
  }

  drop(folder: number, path: string): void {
    this.db.prepare("DELETE FROM files WHERE folder = ? AND path = ?").run(folder, path);
  }

  // ---------- contents ----------

  blob(hash: string): number | null {
    return this.all<{ id: number }>("SELECT id FROM blobs WHERE hash = ?", hash)[0]?.id ?? null;
  }

  keep(hash: string, lang: Lang, file: ReadFile, means: readonly (Int8Array | null)[] = []): number {
    const known = this.blob(hash);
    if (known !== null) return known;
    const blob = Number(this.db.prepare("INSERT INTO blobs (hash, lang, lines, doc) VALUES (?, ?, ?, ?)").run(hash, lang, file.lines, file.doc).lastInsertRowid);
    const symbol = this.db.prepare("INSERT INTO symbols (blob, name, kind, parent, line, end, sign, doc, open, note, sum, hangs, mean) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const words = this.db.prepare("INSERT INTO words (rowid, name, about) VALUES (?, ?, ?)");
    const ids: number[] = [];
    for (const s of file.symbols) {
      const id = Number(symbol.run(blob, s.name, s.kind, s.parent === null ? null : ids[s.parent]!, s.line, s.end, s.sign, s.doc, s.open ? 1 : 0, s.note, s.sum, s.group, means[ids.length] ?? null).lastInsertRowid);
      ids.push(id);
      words.run(id, `${s.name} ${inWords(s.name)}`, `${s.doc} ${s.note}`);
    }
    const use = this.db.prepare("INSERT INTO uses (blob, by, name, how, line, dot) VALUES (?, ?, ?, ?, ?, ?)");
    for (const u of file.uses) use.run(blob, u.by === null ? null : ids[u.by]!, u.name, u.how, u.line, u.on);
    const bring = this.db.prepare("INSERT INTO imports (blob, source, name, alias, line, handed) VALUES (?, ?, ?, ?, ?, ?)");
    for (const i of file.imports) bring.run(blob, i.from, i.name, i.as, i.line, i.out ? 1 : 0);
    const join = this.db.prepare("INSERT INTO joins (blob, by, upon, name, prefix, line) VALUES (?, ?, ?, ?, ?, ?)");
    for (const j of file.joins) join.run(blob, j.by === null ? null : ids[j.by]!, j.into, j.name, j.prefix, j.line);
    const text = this.db.prepare("INSERT INTO texts (blob, name, text) VALUES (?, ?, ?)");
    for (const t of file.texts) text.run(blob, t.key, t.text);
    const shape = this.db.prepare("INSERT INTO shapes (blob, by, way, line, shape) VALUES (?, ?, ?, ?, ?)");
    for (const x of file.shapes) shape.run(blob, x.by === null ? null : ids[x.by]!, x.way, x.line, JSON.stringify(x.shape));
    const read = this.db.prepare("INSERT INTO reads (blob, by, names) VALUES (?, ?, ?)");
    for (const r of file.reads) read.run(blob, r.by === null ? null : ids[r.by]!, r.names.join(" "));
    return blob;
  }

  /** What no folder has any more. */
  sweep(): void {
    this.atOnce(() => {
      const old = this.all<{ id: number }>("SELECT id FROM blobs WHERE id NOT IN (SELECT blob FROM files)");
      for (const { id } of old) {
        this.db.prepare("DELETE FROM words WHERE rowid IN (SELECT id FROM symbols WHERE blob = ?)").run(id);
        for (const table of ["symbols", "uses", "imports", "joins", "texts", "shapes", "reads"]) this.db.prepare(`DELETE FROM ${table} WHERE blob = ?`).run(id);
        this.db.prepare("DELETE FROM blobs WHERE id = ?").run(id);
      }
    });
  }

  // ---------- looking ----------

  symbols(folder: number, where = "1", ...values: (string | number)[]): Sym[] {
    return this.all(`SELECT ${SYM} FROM files f JOIN symbols s ON s.blob = f.blob WHERE f.folder = ? AND ${where}`, folder, ...values);
  }

  named(folder: number, name: string): Sym[] {
    return this.all(`SELECT ${SYM} FROM symbols s JOIN files f ON f.blob = s.blob AND f.folder = ? WHERE s.name = ? COLLATE NOCASE`, folder, name);
  }

  search(folder: number, words: string, most: number): Sym[] {
    return this.all(`SELECT ${SYM} FROM words w JOIN symbols s ON s.id = w.rowid JOIN files f ON f.blob = s.blob AND f.folder = ? WHERE words MATCH ? ORDER BY bm25(words, 4.0, 1.0) LIMIT ?`, folder, words, most);
  }

  usesOf(folder: number, name: string): Use[] {
    return this.all(`SELECT f.path, u.by, u.name, u.how, u.line, u.dot AS "on" FROM uses u JOIN files f ON f.blob = u.blob AND f.folder = ? WHERE u.name = ? ORDER BY f.path, u.line`, folder, name);
  }

  usesIn(folder: number, path: string): Use[] {
    return this.all(`SELECT f.path, u.by, u.name, u.how, u.line, u.dot AS "on" FROM files f JOIN uses u ON u.blob = f.blob WHERE f.folder = ? AND f.path = ? ORDER BY u.line`, folder, path);
  }

  joins(folder: number): Join[] {
    return this.all(`SELECT f.path, j.by, j.upon AS "into", j.name, j.prefix, j.line FROM files f JOIN joins j ON j.blob = f.blob WHERE f.folder = ?`, folder);
  }

  /** Addresses kept under a name, by file. */
  texts(folder: number): Map<string, Map<string, string>> {
    const out = new Map<string, Map<string, string>>();
    for (const t of this.all<{ path: string; name: string; text: string }>("SELECT f.path, t.name, t.text FROM files f JOIN texts t ON t.blob = f.blob WHERE f.folder = ?", folder)) out.set(t.path, (out.get(t.path) ?? new Map()).set(t.name, t.text));
    return out;
  }

  /** What everything means, for the search by meaning. */
  means(folder: number): { id: number; path: string; mean: Uint8Array }[] {
    return this.all("SELECT s.id, f.path, s.mean FROM files f JOIN symbols s ON s.blob = f.blob WHERE f.folder = ? AND s.mean IS NOT NULL", folder);
  }

  shapes(folder: number): DataRow[] {
    return this.all<Omit<DataRow, "shape"> & { shape: string }>("SELECT f.path, x.by, x.way, x.line, x.shape FROM files f JOIN shapes x ON x.blob = f.blob WHERE f.folder = ?", folder).map((r) => ({ ...r, shape: JSON.parse(r.shape) as Shape }));
  }

  /** The names of fields each place reads. */
  reads(folder: number): { path: string; by: number | null; names: string }[] {
    return this.all("SELECT f.path, r.by, r.names FROM files f JOIN reads r ON r.blob = f.blob WHERE f.folder = ?", folder);
  }

  usesHow(folder: number, how: "asks" | "extends"): Use[] {
    return this.all(`SELECT f.path, u.by, u.name, u.how, u.line, u.dot AS "on" FROM uses u JOIN files f ON f.blob = u.blob AND f.folder = ? WHERE u.how = ${how === "asks" ? "'asks'" : "'extends'"} ORDER BY f.path, u.line`, folder);
  }

  /** Each name a file of these languages uses, once. */
  namesUsed(folder: number, langs: readonly string[]): { path: string; name: string; on: string }[] {
    return this.all(`SELECT DISTINCT f.path, u.name, u.dot AS "on" FROM files f JOIN blobs b ON b.id = f.blob JOIN uses u ON u.blob = f.blob WHERE f.folder = ? AND u.how <> 'asks' AND b.lang IN (${langs.map(() => "?").join(", ")})`, folder, ...langs);
  }

  /** Each name these contents use, once for each. */
  namesIn(blobs: readonly number[]): string[] {
    return this.all<{ name: string }>(`SELECT DISTINCT name, blob FROM uses WHERE blob IN (${blobs.map(() => "?").join(", ")})`, ...blobs).map((r) => r.name);
  }

  imports(folder: number, where = "1", ...values: string[]): Bring[] {
    return this.all(`SELECT f.path, i.source AS "from", i.name, i.alias AS "as", i.line, i.handed AS "out" FROM files f JOIN imports i ON i.blob = f.blob WHERE f.folder = ? AND ${where}`, folder, ...values);
  }
}

/** "getUserByID" and "get_user_by_id" are found by "user". */
export const inWords = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
