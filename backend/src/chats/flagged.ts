import type { Attachment } from "../../../shared/work.ts";
import { itemFromRow, threadFromRow, DEFAULT_THREAD_TITLE, type ChatStore } from "./store.ts";
import { titleFrom } from "./title.ts";
import type { CheckpointFile, Item, NewChatEvent, Run } from "./types.ts";

type Row = Record<string, unknown>;

const NOT_KEPT = "Your last message was flagged by Claude’s safety check and is not kept in this chat. Change it and send it again.";
/** The user did not write that one. */
const STEP_NOT_KEPT = "This step was flagged by Claude’s safety check and is not kept in this chat. Write what should happen now.";
const FILES_STAY = " The files it had already changed stay changed: look at them in Changes.";
const DONE_STAYS = " What it had already done, like a command it ran, is not undone.";
/** These only look. */
const ONLY_LOOKS = new Set(["Read", "Grep", "Glob", "Skill", "WebFetch", "WebSearch"]);

/** What was taken out besides the entries themselves: their files, and the ids of everything. */
export interface Dropped {
  itemIds: string[];
  files: string[];
}

/**
 * A message that was flagged leaves the chat, with all that came of it: nothing of it stays in the database, and each open page
 * takes it away. A line says so in its place. What it did to files stays, with how they were before, so it can still be undone.
 * Asking twice is fine.
 */
export function dropTurn(store: ChatStore, runId: string): Dropped {
  const { db } = store;
  const runs = turnOf(store, runId);
  const last = runs.at(-1);
  const items = runs.flatMap((r) => (db.prepare("SELECT * FROM items WHERE run_id = ? ORDER BY position").all(r.id) as Row[]).map(itemFromRow));
  const places = new Set(runs.map((r) => r.userItemId));
  if (!last || !items.some((i) => i.id === last.userItemId && i.type === "user_message")) return { itemIds: [], files: [] };
  const first = items.find((i) => i.id === runs[0]!.userItemId);
  const files = items.flatMap((i) => (i.type === "user_message" ? ((i.payload as { attachments?: Attachment[] } | null)?.attachments ?? []) : []));
  // What the user wrote into the answer has an id of its own in Claude's history.
  const also = items.flatMap((i) => (i.type === "user_message" && i.nativeId !== null ? [i.nativeId] : []));
  const text = (last.source === "user" || last.continuationOfRunId !== null ? NOT_KEPT : STEP_NOT_KEPT) + stays(store, runs, items);
  store.tx(() => {
    const at = new Date().toISOString();
    const events: NewChatEvent[] = [];
    for (const { id, threadId } of items) {
      db.prepare("DELETE FROM events WHERE thread_id = ? AND type = 'item.upserted' AND entity_id = ?").run(threadId, id);
      db.prepare("DELETE FROM decisions WHERE key IN (?, ?)").run(id, `plan:${id}`);
      db.prepare("DELETE FROM helper_notes WHERE item_id = ?").run(id);
      if (places.has(id)) {
        // The place of the message is kept: the line stands there, and what the answer changed stands below it.
        const row = db.prepare("UPDATE items SET type = 'notice', status = 'completed', native_id = NULL, text = ?, payload_json = ?, updated_at = ? WHERE id = ? RETURNING *").get(id === last.userItemId ? text : null, JSON.stringify({ flagged: true, ...(id === last.userItemId && also.length > 0 ? { also } : {}) }), at, id) as Row;
        events.push({ type: "item.upserted", threadId, payload: itemFromRow(row) });
      } else {
        db.prepare("DELETE FROM items WHERE id = ?").run(id);
        events.push({ type: "item.removed", threadId, payload: { id } });
      }
    }
    for (const r of runs) db.prepare("DELETE FROM line_comments WHERE run_id = ?").run(r.id);
    const thread = store.getThread(last.threadId);
    // It was called after these words.
    if (thread && first && thread.title !== DEFAULT_THREAD_TITLE && (thread.title === titleFrom(first.text ?? "", files[0]?.name) || thread.title === store.titled.get(thread.id)) && !hasMessageBefore(store, runs[0]!)) {
      db.prepare("DELETE FROM events WHERE thread_id = ? AND type = 'thread.upserted' AND json_extract(payload_json, '$.title') = ?").run(thread.id, thread.title);
      const row = db.prepare("UPDATE threads SET title = ? WHERE id = ? RETURNING *").get(DEFAULT_THREAD_TITLE, thread.id) as Row;
      events.push({ type: "thread.upserted", threadId: thread.id, payload: threadFromRow(row) });
    }
    return { result: undefined, events };
  });
  store.setBadge(last.threadId, null);
  return { itemIds: items.map((i) => i.id), files: files.map((f) => f.id) };
}

/** A part of an answer that was flagged, while the rest of it is good. */
export function dropItems(store: ChatStore, runId: string, itemIds: readonly string[]): void {
  store.tx(() => {
    const events: NewChatEvent[] = [];
    for (const id of itemIds) {
      const row = store.db.prepare("DELETE FROM items WHERE id = ? AND run_id = ? RETURNING thread_id AS threadId").get(id, runId) as { threadId: string } | undefined;
      if (!row) continue;
      store.db.prepare("DELETE FROM events WHERE thread_id = ? AND type = 'item.upserted' AND entity_id = ?").run(row.threadId, id);
      events.push({ type: "item.removed", threadId: row.threadId, payload: { id } });
    }
    return { result: undefined, events };
  });
}

/** The messages of this session that were taken out. Claude's own history still has them until it goes on from before them. */
export function droppedIn(store: ChatStore, sessionId: string): string[] {
  return (store.db.prepare("SELECT r.id, i.payload_json AS payload FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.claude_session_id = ? AND i.type = 'notice' ORDER BY r.ordinal").all(sessionId) as { id: string; payload: string }[]).flatMap((r) => [r.id, ...((JSON.parse(r.payload) as { also?: string[] }).also ?? [])]);
}

/** A message of the user is in the chat before this one, so the chat is not called after it. */
export function hasMessageBefore(store: ChatStore, { threadId, ordinal }: Pick<Run, "threadId" | "ordinal">): boolean {
  return store.db.prepare("SELECT 1 FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? AND r.ordinal < ? AND i.type = 'user_message' LIMIT 1").get(threadId, ordinal) !== undefined;
}

/** One that was cut off (a restart, a limit) and went on is one answer, oldest first. */
function turnOf(store: ChatStore, runId: string): Run[] {
  const out: Run[] = [];
  for (let run = store.getRun(runId); run; run = run.continuationOfRunId !== null && (run.source === "restart_continue" || run.source === "limit_resume") ? store.getRun(run.continuationOfRunId) : null) out.unshift(run);
  return out;
}

function stays(store: ChatStore, runs: readonly Run[], items: readonly Item[]): string {
  const changed = runs.some((r) => (store.db.prepare("SELECT files_json FROM checkpoints WHERE run_id = ? AND kind = 'after'").all(r.id) as { files_json: string }[]).some((c) => (JSON.parse(c.files_json) as CheckpointFile[]).length > 0));
  if (changed || items.some((i) => i.type === "file_change" && i.status === "completed")) return FILES_STAY;
  return items.some((i) => (i.type === "command" || i.type === "tool_call" || i.type === "subagent") && i.status === "completed" && !ONLY_LOOKS.has((i.payload as { tool?: string } | null)?.tool ?? "")) ? DONE_STAYS : "";
}
