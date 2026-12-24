import type { DatabaseSync } from "node:sqlite";
import type { Notice } from "./types.ts";

/** A page that was away longer than this has better ways to catch up than old notices. */
const RECENT_MS = 15 * 60_000;
/** Shorter answers are not worth a notice: the user is likely still there. */
const LONG_MS = 60_000;

/** What happened lately that the user may want to hear about while looking at something else, oldest first. */
export function recentNotices(db: DatabaseSync, now = Date.now()): Notice[] {
  const since = new Date(now - RECENT_MS).toISOString();
  const asked = db
    .prepare("SELECT d.id, d.key, d.title, d.created_at AS at, t.title AS chat, p.title AS repo FROM decisions d LEFT JOIN threads t ON t.id = d.thread_id LEFT JOIN projects p ON p.id = d.project_id WHERE d.status = 'open' AND d.created_at >= ?")
    .all(since) as { id: string; key: string; title: string; at: string; chat: string | null; repo: string | null }[];
  // A question that is only in the chat.
  const inChat = db
    .prepare("SELECT i.id, i.thread_id AS threadId, i.text, i.created_at AS at, t.title AS chat FROM items i JOIN threads t ON t.id = i.thread_id WHERE i.type IN ('approval_request', 'user_input_request') AND i.status = 'pending' AND i.created_at >= ? AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.key = i.id)")
    .all(since) as { id: string; threadId: string; text: string | null; at: string; chat: string }[];
  const ended = db
    .prepare(
      `SELECT r.id, r.thread_id AS threadId, r.status, r.started_at AS began, r.completed_at AS at, t.title AS chat FROM runs r JOIN threads t ON t.id = r.thread_id
       WHERE r.completed_at >= ? AND r.started_at IS NOT NULL AND r.status IN ('completed', 'failed') AND r.source <> 'terminal' AND t.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.thread_id = r.thread_id AND n.ordinal > r.ordinal)`,
    )
    .all(since) as { id: string; threadId: string; status: string; began: string; at: string; chat: string }[];
  // Said in the chat by the app, and worth hearing elsewhere: something planned or running stopped.
  const told = db
    .prepare("SELECT i.id, i.thread_id AS threadId, i.text, i.created_at AS at, t.title AS chat FROM items i JOIN threads t ON t.id = i.thread_id WHERE i.type = 'notice' AND i.created_at >= ? AND json_extract(i.payload_json, '$.tell') = 1 AND t.deleted_at IS NULL")
    .all(since) as { id: string; threadId: string; text: string; at: string; chat: string }[];
  // Everything stopped, goes on, or soon will stop.
  const limits = db.prepare("SELECT id, title, text, at FROM limit_notices WHERE at >= ?").all(since) as { id: string; title: string; text: string; at: string }[];
  return [
    ...limits.map((l): Notice => ({ id: `limit:${l.id}`, title: l.title, text: l.text, open: { page: l.id.startsWith("computer:") ? "computer" : "limits" }, at: l.at })),
    ...told.map((i): Notice => ({ id: `told:${i.id}`, title: i.chat, text: i.text, open: { threadId: i.threadId }, at: i.at })),
    ...asked.map((d): Notice => ({ id: `ask:${d.key}`, title: d.chat ?? d.repo ?? "Z7 Code", text: `Needs you: ${d.title}`, open: { decisionId: d.id }, at: d.at })),
    ...inChat.map((i): Notice => ({ id: `ask:${i.id}`, title: i.chat, text: "Needs you: an answer in the chat.", open: { threadId: i.threadId }, at: i.at })),
    ...ended.flatMap((r): Notice[] => {
      const took = Date.parse(r.at) - Date.parse(r.began);
      if (took < LONG_MS) return [];
      const minutes = Math.round(took / 60_000);
      return [{ id: `end:${r.id}`, title: r.chat, text: r.status === "failed" ? "Stopped because something went wrong. Open the chat to see what." : `Finished after ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`, open: { threadId: r.threadId }, at: r.at }];
    }),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
