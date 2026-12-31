import type { DatabaseSync } from "node:sqlite";
import { ACTIVE_RUN_STATUSES } from "../chats/store.ts";

const ACTIVE_SQL = ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(", ");

/** The run manager's questions about chats' tables. Read-only: every write goes through ChatStore. */
export class RunStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  hasActiveRun(threadId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM runs WHERE thread_id = ? AND status IN (${ACTIVE_SQL}) LIMIT 1`).get(threadId) !== undefined;
  }

  /** The message to answer next; one the queue holds back is skipped. */
  nextQueued(threadId: string): string | null {
    const row = this.db
      .prepare("SELECT id FROM runs WHERE thread_id = ? AND status = 'queued' AND queue_held = 0 ORDER BY queue_position, ordinal LIMIT 1")
      .get(threadId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /** Chats with a message to answer, the longest waiting first. */
  chatsInLine(): string[] {
    return (
      this.db.prepare("SELECT thread_id FROM runs WHERE status = 'queued' AND queue_held = 0 GROUP BY thread_id ORDER BY MIN(requested_at), MIN(rowid)").all() as { thread_id: string }[]
    ).map((r) => r.thread_id);
  }

  /** Waiting messages of one chat, in order. */
  queued(threadId: string): string[] {
    return (this.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status = 'queued' ORDER BY queue_position, ordinal").all(threadId) as { id: string }[]).map((r) => r.id);
  }

  /** The newest one that was started. */
  latest(threadId: string): { id: string; status: string; errorClass: string | null; resetAt: string | null; endedAt: string | null; stopped: boolean; goesOn: boolean } | null {
    const r = this.db
      .prepare("SELECT id, status, error_class, usage_limit_reset_at, completed_at, stop_requested_at, goes_on FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1")
      .get(threadId) as (Record<string, string | null> & { goes_on: number }) | undefined;
    return r ? { id: r.id!, status: r.status!, errorClass: r.error_class!, resetAt: r.usage_limit_reset_at!, endedAt: r.completed_at!, stopped: r.stop_requested_at !== null, goesOn: r.goes_on === 1 } : null;
  }

  /** Chats that wait for a limit to end, in the order they began. */
  limited(): string[] {
    return (this.db.prepare("SELECT id FROM threads WHERE run_state IN ('limited', 'queued') AND deleted_at IS NULL AND archived_at IS NULL AND EXISTS (SELECT 1 FROM runs WHERE thread_id = threads.id AND error_class = 'usage_limit') ORDER BY (SELECT MAX(r.started_at || printf('%012d', r.rowid)) FROM runs r WHERE r.thread_id = threads.id AND r.error_class = 'usage_limit')").all() as { id: string }[]).map((r) => r.id);
  }

  /** How often this chat went on by itself after a restart since then. */
  continuedSince(threadId: string, since: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE thread_id = ? AND source = 'restart_continue' AND requested_at >= ?").get(threadId, since) as { n: number }).n;
  }

  /** The last sign of life of a run. */
  lastSeen(runId: string): string {
    return (this.db.prepare("SELECT MAX(COALESCE((SELECT MAX(updated_at) FROM items WHERE run_id = runs.id), ''), COALESCE(started_at, ''), requested_at) AS at FROM runs WHERE id = ?").get(runId) as { at: string }).at;
  }

  /** Everything that has not ended, waiting messages first. */
  unfinished(): { id: string; threadId: string; queued: boolean }[] {
    return (
      this.db.prepare(`SELECT id, thread_id, status FROM runs WHERE status IN ('queued', ${ACTIVE_SQL}) ORDER BY status <> 'queued', requested_at`).all() as { id: string; thread_id: string; status: string }[]
    ).map((r) => ({ id: r.id, threadId: r.thread_id, queued: r.status === "queued" }));
  }

  queuedCount(threadId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE thread_id = ? AND status = 'queued'").get(threadId) as { n: number }).n;
  }

  /** This command was handled before. */
  hasReceipt(commandId: string): boolean {
    return this.db.prepare("SELECT 1 FROM command_receipts WHERE command_id = ?").get(commandId) !== undefined;
  }
}
