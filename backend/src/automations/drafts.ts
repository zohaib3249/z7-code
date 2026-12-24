import type { DatabaseSync } from "node:sqlite";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { Marked } from "./lines.ts";

const MAX_TEXT = 10_000;
const MAX_OPEN = 100;

export interface DraftRow extends Marked {
  id: string;
  path: string;
  /** The newest commit when it was written. */
  headSha: string;
  text: string;
  /** It was on its way to GitHub since then, and no answer came. */
  sendingAt: string | null;
}
type Row = Record<string, string | null>;

/** What the user wrote on lines of a pull request. It stays on this computer until they send it. */
export class PullDrafts {
  private readonly db: DatabaseSync;
  private readonly changes: Changes;

  constructor(db: DatabaseSync, changes: Changes) {
    this.db = db;
    this.changes = changes;
  }

  list(pull: string): DraftRow[] {
    return (this.db.prepare("SELECT * FROM pull_drafts WHERE pull = ? ORDER BY created_at, rowid").all(pull) as Row[]).map(rowOf);
  }

  /** Null = not written yet. */
  get(pull: string, id: string): DraftRow | null {
    const r = this.db.prepare("SELECT * FROM pull_drafts WHERE pull = ? AND id = ?").get(pull, id) as Row | undefined;
    return r ? rowOf(r) : null;
  }

  add(pull: string, d: Omit<DraftRow, "sendingAt">): void {
    checked(d.text);
    if (this.list(pull).length >= MAX_OPEN) throw new AppError("bad_request", `There are ${MAX_OPEN} comments that were not sent. Send them first.`);
    this.db
      .prepare("INSERT INTO pull_drafts (id, pull, head_sha, path, place_json, code, line_before, line_after, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(d.id, pull, d.headSha, d.path, JSON.stringify(d.place), d.code, d.before, d.after, d.text, new Date().toISOString());
    this.changes.tell("comments");
  }

  write(pull: string, id: string, text: string): void {
    checked(text);
    this.db.prepare("UPDATE pull_drafts SET text = ? WHERE pull = ? AND id = ?").run(text, pull, id);
    this.changes.tell("comments");
  }

  /** Twice is fine. */
  remove(pull: string, ids: readonly string[]): void {
    for (const id of ids) this.db.prepare("DELETE FROM pull_drafts WHERE pull = ? AND id = ?").run(pull, id);
    if (ids.length > 0) this.changes.tell("comments");
  }

  /** Those the user wants to send. */
  take(pull: string, ids: readonly string[]): DraftRow[] {
    return [...new Set(ids)].map((id) => {
      const row = this.get(pull, id);
      if (!row) throw new AppError("conflict", "One of the comments was sent or removed meanwhile. Look at them again, then send.");
      return row;
    });
  }

  /** From here on they may be on GitHub, also when no answer comes. The first time counts. */
  sending(ids: readonly string[]): void {
    for (const id of ids) this.db.prepare("UPDATE pull_drafts SET sending_at = COALESCE(sending_at, ?) WHERE id = ?").run(new Date().toISOString(), id);
  }

  /** The chat in which this pull request is changed. */
  chat(pull: string): string | null {
    return (this.db.prepare("SELECT thread_id FROM pull_chats WHERE pull = ?").get(pull) as { thread_id: string } | undefined)?.thread_id ?? null;
  }
  setChat(pull: string, threadId: string): void {
    this.db.prepare("INSERT INTO pull_chats (pull, thread_id) VALUES (?, ?) ON CONFLICT (pull) DO UPDATE SET thread_id = excluded.thread_id").run(pull, threadId);
  }
}

function checked(text: string): void {
  if (text.trim() === "") throw new AppError("bad_request", "Write your comment first, or remove it.");
  if (text.length > MAX_TEXT) throw new AppError("bad_request", "This comment is too long for one place. Make it shorter.");
}
const rowOf = (r: Row): DraftRow => ({ id: r.id!, path: r.path!, headSha: r.head_sha!, place: JSON.parse(r.place_json!), code: r.code!, before: r.line_before ?? null, after: r.line_after ?? null, text: r.text!, sendingAt: r.sending_at ?? null });
