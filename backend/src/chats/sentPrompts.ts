import type { DatabaseSync } from "node:sqlite";
import type { SessionOptions } from "../providers/types.ts";

/**
 * What each Claude chat was told last. Claude Code writes down what stood at the start of a conversation and sends that
 * again and again, also when the user changed a rule or a setting since. So it may only do that while nothing changed.
 */
export class SentPrompts {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** True = the conversation began with exactly this. */
  sent({ threadId, nativeSessionId: session, resume, copyOf }: Pick<SessionOptions, "threadId" | "nativeSessionId" | "resume" | "copyOf">, prompt: string): boolean {
    const begins = !resume && copyOf === undefined;
    const before = this.db.prepare("SELECT began FROM sent_prompts WHERE thread_id = ? AND session_id = ?").get(threadId, session) as { began: string | null } | undefined;
    const began = begins ? prompt : (before?.began ?? null);
    this.db.prepare("INSERT INTO sent_prompts (thread_id, session_id, began, now) VALUES (?, ?, ?, ?) ON CONFLICT (thread_id) DO UPDATE SET session_id = excluded.session_id, began = excluded.began, now = excluded.now").run(threadId, session, began, prompt);
    return began === prompt;
  }

  /** Null = nothing since the app keeps it. `began` = what the conversation started with, when that is known. */
  of(threadId: string, session: string): { began: string | null; now: string } | null {
    return (this.db.prepare("SELECT began, now FROM sent_prompts WHERE thread_id = ? AND session_id = ?").get(threadId, session) as { began: string | null; now: string } | undefined) ?? null;
  }
}
