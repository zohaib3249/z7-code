import type { DatabaseSync } from "node:sqlite";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";

/** A chat in which something was said that fits. Newest first. */
export interface MessageHit {
  threadId: string;
  title: string;
  /** Null = a chat without a repo. */
  repo: string | null;
  archived: boolean;
  /** The newest message that fits, and who wrote it. */
  itemId: string;
  by: "you" | "agent";
  at: string;
  /** The words around it. */
  text: string;
  /** How many more messages in this chat fit. */
  more: number;
}

const MOST_CHATS = 30;
const MOST_MESSAGES = 300;
const AROUND = 160;

export const searchWords = (text: string): string[] => [...new Set(text.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);

/** One line of about `AROUND` letters with the first word in it. */
export function snippet(text: string, word: string, around = AROUND): string {
  const line = text.replace(/\s+/g, " ").trim();
  const at = Math.max(0, line.toLowerCase().indexOf(word));
  let from = Math.max(0, at - 40);
  if (from > 0) from = line.indexOf(" ", from) + 1 || from;
  if (from > at) from = at;
  const to = Math.min(line.length, from + around);
  return `${from > 0 ? "… " : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
}

/** What the user and agents said, in all chats. All words have to be in one message. */
export function searchMessages(db: DatabaseSync, text: string, { projectId, around = AROUND }: { /** Only chats of this repo. */ projectId?: string; around?: number } = {}): MessageHit[] {
  const words = searchWords(text);
  if (words.join("").length < 2) return [];
  const has = words.map(() => "i.text LIKE ? ESCAPE '\\'").join(" AND ");
  const rows = db.prepare(`
    SELECT i.id, i.thread_id, i.type, i.text, i.created_at, t.title, t.project_id, t.archived_at, p.title AS repo
    FROM items i JOIN threads t ON t.id = i.thread_id JOIN projects p ON p.id = t.project_id LEFT JOIN runs r ON r.id = i.run_id
    WHERE i.type IN ('user_message', 'assistant_message') AND i.parent_item_id IS NULL AND i.status != 'cancelled' AND t.deleted_at IS NULL
      AND (i.type = 'assistant_message' OR r.id IS NULL OR r.source NOT IN ('auto', 'restart_continue', 'limit_resume', 'idle_compact'))
      AND ${has}${projectId === undefined ? "" : " AND t.project_id = ?"}
    ORDER BY i.created_at DESC LIMIT ${MOST_MESSAGES}`).all(...words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`), ...(projectId === undefined ? [] : [projectId])) as Record<string, string | null>[];
  const chats = new Map<string, MessageHit>();
  for (const r of rows) {
    const before = chats.get(r.thread_id!);
    if (before) before.more += 1;
    else if (chats.size < MOST_CHATS)
      chats.set(r.thread_id!, { threadId: r.thread_id!, title: r.title!, repo: r.project_id === WITHOUT_REPO ? null : r.repo!, archived: r.archived_at !== null, itemId: r.id!, by: r.type === "user_message" ? "you" : "agent", at: r.created_at!, text: snippet(r.text!, words[0]!, around), more: 0 });
  }
  return [...chats.values()];
}
