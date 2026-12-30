import { randomUUID } from "node:crypto";
import type { Attachment } from "../../../shared/work.ts";
import { POSITION_STRIDE, runFromRow, type ChatStore } from "./store.ts";
import type { Run } from "./types.ts";

type Row = Record<string, string | number | null>;

/** The answers of a chat that are over, up to this one; null = all of them. */
export function runsUpTo(store: ChatStore, threadId: string, runId: string | null): Run[] {
  const all = (store.db.prepare("SELECT * FROM runs WHERE thread_id = ? AND status IN ('completed', 'failed', 'interrupted') ORDER BY ordinal").all(threadId) as Row[]).map(runFromRow);
  const at = runId === null ? all.length - 1 : all.findIndex((r) => r.id === runId);
  return all.slice(0, at + 1);
}

/** By which Claude's session knows the messages of these answers. */
export function idsInSession(store: ChatStore, runs: readonly Run[]): Set<string> {
  const own = store.db.prepare("SELECT native_id AS id FROM items WHERE run_id = ? AND type = 'user_message' AND native_id IS NOT NULL");
  return new Set(runs.flatMap((r) => [r.id, ...(own.all(r.id) as { id: string }[]).map((i) => i.id)]));
}

export interface HistoryCopy {
  runs: readonly Run[];
  to: string;
  /** Its own session of Claude, when it has one. */
  session: { sessionId: string; idOf: ReadonlyMap<string, string> } | null;
  /** Each chat has its files for itself: one of them can be deleted. */
  file: (f: Attachment) => Attachment;
  notice: string;
}

/**
 * Writes what was said into a new chat, which is still empty. What the answers cost stays with the first chat, and so does the
 * button that undoes their changes: those were made in its folder. Nobody is told: the page asks for the chat next.
 */
export function copyHistory(store: ChatStore, { runs, to, session, file, notice }: HistoryCopy): void {
  const { db } = store;
  const runIds = new Map(runs.map((r) => [r.id, randomUUID()]));
  const rows = runs.map((r) => ({ run: db.prepare("SELECT * FROM runs WHERE id = ?").get(r.id) as Row, items: db.prepare("SELECT * FROM items WHERE run_id = ? ORDER BY position").all(r.id) as Row[] }));
  const itemIds = new Map(rows.flatMap(({ items }) => items.map((i) => [String(i.id), randomUUID() as string] as const)));
  const inSession = (id: string): string => session?.idOf.get(id) ?? id;
  const last = runs.at(-1)!;
  store.tx(() => {
    for (const { run, items } of rows) {
      const id = runIds.get(String(run.id))!;
      insert("runs", {
        ...run,
        id,
        thread_id: to,
        user_item_id: itemIds.get(String(run.user_item_id)) ?? randomUUID(),
        claude_session_id: session?.sessionId ?? null,
        continuation_of_run_id: run.continuation_of_run_id === null ? null : (runIds.get(String(run.continuation_of_run_id)) ?? null),
        // It must not go on by itself in both.
        ...(run.error_class === "usage_limit" ? { status: "interrupted", error_class: null, error_text: null, usage_limit_reset_at: null, stop_requested_at: run.completed_at! } : {}),
        usage_json: null,
        reported_cost_usd: null,
        cost_usd: null,
        checkpoint_before: null,
        checkpoint_after: null,
        undone_at: null,
      });
      for (const i of items) {
        insert("items", {
          ...i,
          id: itemIds.get(String(i.id))!,
          thread_id: to,
          run_id: id,
          parent_item_id: i.parent_item_id === null ? null : (itemIds.get(String(i.parent_item_id)) ?? null),
          native_id: i.type === "user_message" ? (session === null ? null : inSession(String(i.native_id ?? run.id))) : i.native_id!,
          payload_json: payloadOf(i, run),
        });
      }
    }
    const { position } = db.prepare("SELECT MAX(position) + 1 AS position FROM items WHERE thread_id = ?").get(to) as { position: number };
    const at = new Date().toISOString();
    insert("items", { id: randomUUID(), thread_id: to, run_id: runIds.get(last.id)!, position: Math.min(position, (last.ordinal + 1) * POSITION_STRIDE - 1), type: "notice", status: "completed", native_id: null, parent_item_id: null, text: notice, payload_json: "{}", created_at: at, updated_at: at });
    db.prepare("UPDATE threads SET next_run_ordinal = ?, claude_session_id = ?, claude_session_ready = ? WHERE id = ?").run(last.ordinal + 1, session?.sessionId ?? null, session === null ? 0 : 1, to);
    return { result: undefined, events: [] };
  });

  function insert(table: "runs" | "items", row: Row): void {
    const names = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
  }
  function payloadOf(item: Row, run: Row): string {
    const text = String(item.payload_json);
    const payload = JSON.parse(text) as { attachments?: Attachment[]; pictures?: Attachment[]; flagged?: boolean; also?: string[] } | null;
    if (item.type === "user_message" && payload?.attachments?.length) return JSON.stringify({ ...payload, attachments: payload.attachments.map(file) });
    if (payload?.pictures?.length) return JSON.stringify({ ...payload, pictures: payload.pictures.map(file) });
    // Claude's history still has what was taken out of the chat; it is cut there by these names.
    if (payload?.flagged === true) return JSON.stringify({ ...payload, also: [String(run.id), ...(payload.also ?? [])].map(inSession) });
    return text;
  }
}
