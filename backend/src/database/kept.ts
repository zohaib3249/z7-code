import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DbPast, DbSaved } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import { holdsPassword } from "./names.ts";
import type { Ran } from "./runs.ts";

const MAX_PAST = 2_000;
const MAX_KEPT_TEXT = 100_000;
const MAX_ABOUT = 2_000;
const PAGE = 200;
/** Of a query in the list; all of it comes when it is opened. */
const SHOWN = 300;

/** Queries the user saved, and the last ones that ran. */
export class Kept {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  saved(): DbSaved[] {
    return this.db.prepare("SELECT id, name, about, sql, connection_id AS connectionId, database, at FROM db_saved ORDER BY name COLLATE NOCASE").all() as unknown as DbSaved[];
  }
  keep({ id, name, about, sql, connectionId, database }: { id: string | null; name: string; about?: string; sql: string; connectionId: string | null; database: string | null }): DbSaved {
    const title = name.trim();
    if (title === "" || title.length > 200) throw new AppError("bad_request", "Give the query a name of up to 200 letters.");
    if (sql.trim() === "") throw new AppError("bad_request", "There is nothing to save yet. Write the query first.");
    if (holdsPassword(sql, true)) throw new AppError("bad_request", "This query has a password in it, and saved queries are not hidden. Take it out and save it again.");
    if (about !== undefined && about.trim().length > MAX_ABOUT) throw new AppError("bad_request", `The description is too long. Keep it under ${MAX_ABOUT.toLocaleString("en")} letters.`);
    const before = id === null ? undefined : (this.db.prepare("SELECT about FROM db_saved WHERE id = ?").get(id) as { about: string } | undefined);
    const saved: DbSaved = { id: id ?? randomUUID(), name: title, about: about?.trim() ?? before?.about ?? "", sql, connectionId, database, at: new Date().toISOString() };
    this.db
      .prepare("INSERT INTO db_saved (id, name, about, sql, connection_id, database, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, about = excluded.about, sql = excluded.sql, connection_id = excluded.connection_id, database = excluded.database, at = excluded.at")
      .run(saved.id, saved.name, saved.about, saved.sql, saved.connectionId, saved.database, saved.at);
    return saved;
  }
  forget(id: string): void {
    this.db.prepare("DELETE FROM db_saved WHERE id = ?").run(id);
  }

  /** The newest first. `before` = the id of the last one that is shown. */
  past(connectionId: string | null, text: string, before: string | null = null): { past: DbPast[]; more: boolean } {
    // Not "\\": some builds of SQLite read it as two letters.
    const like = `%${text.trim().replace(/[|%_]/g, "|$&")}%`;
    const rows = this.db.prepare(`SELECT CAST(id AS TEXT) AS id, substr(sql, 1, ${SHOWN}) AS sql, length(sql) > ${SHOWN} AS cut, connection_id AS connectionId, database, at, ms, ok, rows FROM db_past WHERE (? IS NULL OR connection_id = ?) AND (? IS NULL OR id < ?) AND sql LIKE ? ESCAPE '|' ORDER BY db_past.id DESC LIMIT ${PAGE + 1}`).all(connectionId, connectionId, before, Number(before), like) as unknown as (Omit<DbPast, "ok" | "cut"> & { ok: number; cut: number })[];
    return { past: rows.slice(0, PAGE).map((r) => ({ ...r, ok: r.ok === 1, cut: r.cut === 1 })), more: rows.length > PAGE };
  }
  /** All of one. */
  pastSql(id: string): string {
    const row = this.db.prepare("SELECT sql FROM db_past WHERE id = ?").get(Number(id)) as { sql: string } | undefined;
    if (!row) throw new AppError("not_found", "This query is not in the list any more. Close the list and open it again.");
    return row.sql;
  }
  ran(connectionId: string, database: string | null, { sql, ms, ok, rows, reads }: Ran): void {
    if (sql.trim() === "" || holdsPassword(sql, reads)) return;
    const last = this.db.prepare("SELECT id, sql, connection_id AS c, database AS d FROM db_past ORDER BY id DESC LIMIT 1").get() as { id: number; sql: string; c: string; d: string | null } | undefined;
    // The same again, like the next rows of it, is no new line.
    if (last && last.sql === sql && last.c === connectionId && last.d === database) this.db.prepare("DELETE FROM db_past WHERE id = ?").run(last.id);
    this.db.prepare("INSERT INTO db_past (sql, connection_id, database, at, ms, ok, rows) VALUES (?, ?, ?, ?, ?, ?, ?)").run(sql.slice(0, MAX_KEPT_TEXT), connectionId, database, new Date().toISOString(), ms, Number(ok), rows);
    this.db.prepare("DELETE FROM db_past WHERE id <= (SELECT id FROM db_past ORDER BY id DESC LIMIT 1 OFFSET ?)").run(MAX_PAST);
  }
}
