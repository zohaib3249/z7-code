import { randomUUID } from "node:crypto";
import type { Place, Turn } from "../providers/claude/sessions/read.ts";
import { itemFromRow, POSITION_STRIDE, runFromRow, type ChatStore } from "./store.ts";
import type { TurnItem } from "./turnItems.ts";
import type { NewChatEvent, Run } from "./types.ts";

type Row = Record<string, unknown>;

/** The runs of a chat that was begun in the terminal end at this one, so older ones find room before them. */
const LAST_OF_FIRST = 1_000_000;

export interface ReadTurn {
  runId: string;
  turn: Turn;
  /** Of the message itself: the pictures that went with it. */
  attachments: unknown[];
  items: TurnItem[];
}

/** What was said to Claude outside of the app, in the sessions of its chats. It has no costs here, and none of it was asked by us. */
export class TerminalRuns {
  private readonly store: ChatStore;

  constructor(store: ChatStore) {
    this.store = store;
  }

  private get db() {
    return this.store.db;
  }

  /** The first ones of a new chat, or older ones than it has. Nobody is told: whoever asked for them reads them next. */
  before(threadId: string, turns: readonly ReadTurn[], older: Place | null): void {
    this.store.tx(() => {
      const first = (this.db.prepare("SELECT MIN(ordinal) AS n FROM runs WHERE thread_id = ?").get(threadId) as { n: number | null }).n;
      const from = (first ?? LAST_OF_FIRST + 1) - turns.length;
      turns.forEach((t, i) => this.insert(threadId, from + i, t));
      if (first === null) this.db.prepare("UPDATE threads SET next_run_ordinal = ? WHERE id = ?").run(LAST_OF_FIRST + 1, threadId);
      this.keepOlder(threadId, older);
      return { result: undefined, events: [] };
    });
  }

  /** Said in the terminal since. They come before the messages Claude has not got yet. */
  after(threadId: string, turns: readonly ReadTurn[]): void {
    this.store.tx(() => {
      const last = (this.db.prepare("SELECT COALESCE(MAX(ordinal), 0) AS n FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'starting')").get(threadId) as { n: number }).n;
      const events: NewChatEvent[] = [];
      for (const { id } of this.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND ordinal > ? ORDER BY ordinal DESC").all(threadId, last) as { id: string }[]) {
        const run = this.db.prepare("UPDATE runs SET ordinal = ordinal + ? WHERE id = ? RETURNING *").get(turns.length, id) as Row;
        events.unshift({ type: "run.upserted", threadId, payload: runFromRow(run) });
        for (const item of this.db.prepare("SELECT id FROM items WHERE run_id = ? ORDER BY position DESC").all(id) as { id: string }[]) {
          events.push({ type: "item.upserted", threadId, payload: itemFromRow(this.db.prepare("UPDATE items SET position = position + ? WHERE id = ? RETURNING *").get(turns.length * POSITION_STRIDE, item.id) as Row) });
        }
      }
      turns.forEach((t, i) => events.push(...this.insert(threadId, last + 1 + i, t)));
      this.db.prepare("UPDATE threads SET next_run_ordinal = next_run_ordinal + ? WHERE id = ?").run(turns.length, threadId);
      return { result: undefined, events };
    });
  }

  /** The last one was still being answered when it was read. */
  again(run: Run, { turn, items }: ReadTurn): void {
    for (const { createdAt: _, updatedAt: __, ...item } of items) this.store.upsertItem({ ...item, threadId: run.threadId, runId: run.id });
    const status = turn.stopped ? "interrupted" : "completed";
    if (run.completedAt === turn.endedAt && run.status === status) return;
    this.store.tx(() => {
      const row = this.db.prepare("UPDATE runs SET completed_at = ?, status = ? WHERE id = ? RETURNING *").get(turn.endedAt, status, run.id) as Row;
      return { result: undefined, events: [{ type: "run.upserted", threadId: run.threadId, payload: runFromRow(row) }] };
    });
  }

  private insert(threadId: string, ordinal: number, { runId, turn, attachments, items }: ReadTurn): NewChatEvent[] {
    const userItemId = randomUUID();
    const run = this.db
      .prepare(
        `INSERT INTO runs (id, thread_id, ordinal, user_item_id, source, status, model, requested_at, started_at, completed_at)
         VALUES (?, ?, ?, ?, 'terminal', ?, COALESCE(?, (SELECT model FROM threads WHERE id = ?)), ?, ?, ?) RETURNING *`,
      )
      .get(runId, threadId, ordinal, userItemId, turn.stopped ? "interrupted" : "completed", turn.model, threadId, turn.at, turn.at, turn.endedAt) as Row;
    const add = this.db.prepare(
      `INSERT INTO items (id, thread_id, run_id, position, type, status, native_id, parent_item_id, text, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    );
    const at = ordinal * POSITION_STRIDE;
    const rows = [add.get(userItemId, threadId, runId, at, "user_message", "completed", turn.uuid, null, turn.text, JSON.stringify({ text: turn.text, attachments }), turn.at, turn.at) as Row];
    items.forEach((i, n) => rows.push(add.get(i.id, threadId, runId, at + 1 + n, i.type, i.status, i.nativeId, i.parentItemId, i.text, JSON.stringify(i.payload ?? null), i.createdAt, i.updatedAt) as Row));
    return [{ type: "run.upserted", threadId, payload: runFromRow(run) }, ...rows.map((r): NewChatEvent => ({ type: "item.upserted", threadId, payload: itemFromRow(r) }))];
  }

  /** The user's message with this id in Claude's session: one of ours has the id of its run. */
  runOf(threadId: string, uuid: string): Run | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE thread_id = ? AND (id = ? OR id = (SELECT run_id FROM items WHERE thread_id = runs.thread_id AND type = 'user_message' AND native_id = ?))").get(threadId, uuid, uuid) as Row | undefined;
    return row ? runFromRow(row) : null;
  }

  /** The last one Claude has answered. */
  last(threadId: string): Run | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE thread_id = ? AND status IN ('completed', 'interrupted') AND started_at IS NOT NULL ORDER BY ordinal DESC LIMIT 1").get(threadId) as Row | undefined;
    return row ? runFromRow(row) : null;
  }

  /** When an answer to the app was over last. */
  ownUntil(threadId: string): number {
    const { at } = this.db.prepare("SELECT MAX(completed_at) AS at FROM runs WHERE thread_id = ? AND source <> 'terminal'").get(threadId) as { at: string | null };
    return at === null ? 0 : Date.parse(at);
  }

  /** Where the older messages of this chat begin in Claude's file. Null = all of them are here. */
  older(threadId: string): Place | null {
    const row = this.db.prepare("SELECT older_json AS json FROM claude_sessions WHERE thread_id = ?").get(threadId) as { json: string | null } | undefined;
    return row?.json ? (JSON.parse(row.json) as Place) : null;
  }
  keepOlder(threadId: string, older: Place | null): void {
    this.db.prepare("INSERT INTO claude_sessions (thread_id, older_json) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET older_json = excluded.older_json").run(threadId, older === null ? null : JSON.stringify(older));
  }
}
