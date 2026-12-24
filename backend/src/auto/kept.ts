import type { DatabaseSync } from "node:sqlite";

/** `no` = nothing leaves this computer, whatever an agent says. `ask` = only after the user's yes. */
export type KeptHere = "no" | "ask" | null;
interface Row {
  state: "no" | "ask" | "ok";
  since: string;
}

/**
 * The user wants nothing sent: no push, no pull request. An agent can only say that it is so, for its chat and for a part it
 * gives away. That something is sent after all is the user's yes, never an agent's word.
 */
export class Kept {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  of(threadId: string): KeptHere {
    const own = this.row(threadId);
    const from = this.from(threadId);
    // What the user wrote after that may be the wish to send it. Whether it is, only they can say.
    if (own?.state === "no") return this.wrote(threadId, own.since).length > 0 ? "ask" : "no";
    if (own?.state === "ask") return "ask";
    // The agent there may have written it down in its task only.
    const words = [...this.wrote(threadId, own?.since), ...(from === null || own ? [] : this.tasks(threadId))];
    const said = words.some(saysKeep) ? "ask" : null;
    if (from === null || own) return said;
    const above = this.above(from);
    if (above?.state === "no") return this.wrote(threadId, above.since).length > 0 ? "ask" : "no";
    return said ?? (this.of(from) === null ? null : "ask");
  }

  /** An agent says that the user wants it so. */
  keep(threadId: string): void {
    this.put(threadId, "no");
  }
  /** Only after their yes: they said it to the part that asked for this one. */
  askFirst(threadId: string): void {
    this.put(threadId, "ask");
  }
  /** The user said yes, or pressed Continue where it says that something will be sent. What they wrote before no longer counts. */
  allowed(threadId: string): void {
    this.put(threadId, "ok");
  }
  /** The chat it works for says that it may be sent after all: only when the user wrote there since, and then they are asked. */
  mayAsk(threadId: string): boolean {
    const from = this.from(threadId);
    const row = this.above(threadId);
    if (row?.state !== "no") return true;
    if (from === null || this.wrote(from, row.since).length === 0) return false;
    this.put(threadId, "ask");
    return true;
  }

  private put(threadId: string, state: Row["state"]): void {
    this.db.prepare("INSERT INTO kept_here (thread_id, state, since) VALUES (?, ?, ?) ON CONFLICT (thread_id) DO UPDATE SET state = excluded.state, since = excluded.since").run(threadId, state, new Date().toISOString());
  }
  private row(threadId: string): Row | null {
    return (this.db.prepare("SELECT state, since FROM kept_here WHERE thread_id = ?").get(threadId) as unknown as Row | undefined) ?? null;
  }
  /** Its own, or that of the nearest chat it works for. */
  private above(threadId: string): Row | null {
    const from = this.from(threadId);
    return this.row(threadId) ?? (from === null ? null : this.above(from));
  }
  private from(threadId: string): string | null {
    return (this.db.prepare("SELECT from_thread AS id FROM repo_work WHERE to_thread = ? ORDER BY rowid LIMIT 1").get(threadId) as { id: string } | undefined)?.id ?? null;
  }
  /** Written by the user, not by a button. */
  private wrote(threadId: string, since = ""): string[] {
    // What they wrote on the checklist counts like a message.
    const list = this.db.prepare("SELECT json_extract(p.value, '$.text') AS text FROM checklists c, json_each(c.data_json, '$.points') p WHERE c.thread_id = ?1 AND json_extract(p.value, '$.mine') > ?2 UNION ALL SELECT json_extract(n.value, '$.text') FROM checklists c, json_each(c.data_json, '$.points') p, json_each(p.value, '$.notes') n WHERE c.thread_id = ?1 AND json_extract(n.value, '$.by') = 'you' AND json_extract(n.value, '$.at') > ?2").all(threadId, since) as { text: string }[];
    // What they wrote while an answer was going on went into that one.
    const joined = this.db.prepare("SELECT COALESCE(i.text, '') AS text FROM items i JOIN runs r ON r.id = i.run_id WHERE i.thread_id = ? AND i.type = 'user_message' AND i.id <> COALESCE(r.user_item_id, '') AND i.created_at > ?").all(threadId, since) as { text: string }[];
    return (
      this.db
        .prepare("SELECT COALESCE(i.text, '') AS text FROM runs r LEFT JOIN items i ON i.id = r.user_item_id LEFT JOIN command_receipts c ON c.thread_id = r.thread_id AND json_extract(c.result_json, '$.runId') = r.id AND json_extract(c.result_json, '$.userItemId') = r.user_item_id WHERE r.thread_id = ? AND r.source = 'user' AND r.status <> 'cancelled' AND r.requested_at > ? AND COALESCE(c.command_id, '') NOT LIKE 'plan-start:%' AND COALESCE(c.command_id, '') NOT LIKE 'auto:%fix:%'")
        .all(threadId, since) as { text: string }[]
    ).concat(joined, list).map((r) => r.text);
  }
  private tasks(threadId: string): string[] {
    return (this.db.prepare("SELECT i.text FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? AND r.source = 'delegated_result'").all(threadId) as { text: string | null }[]).map((r) => (r.text ?? "").split("\n\nThis is the part for ")[0]!);
  }
}

const NOT = "(?:no|not|don[’']?t|dont|never|without|skip|nothing|neither|avoid)";
// "Don't push to main" is what always holds.
const SENDING = "(?:push(?:ed|ing|es)?(?![^.!?\\n;]{0,20}\\b(?:main|master|notifications?)\\b)|pull[ -]?requests?|PRs?|merge requests?|to github)";
const KEEP = new RegExp(`\\b${NOT}\\b[^.!?\\n;:]{0,40}?\\b${SENDING}\\b|\\b(?:only|just|(?:keep|leave)\\s+(?:it|this|that|everything|all))\\s+local(?:ly)?\\b(?!\\s+(?:time|date|file|state|storage|variable))|\\blocal(?:ly)?\\s+only\\b`, "i");

/**
 * Does it sound as if nothing should be sent? Only for when no agent said so: then the user is asked first. Once too often
 * costs them a click.
 */
export const saysKeep = (text: string): boolean => KEEP.test(text.replace(/[^.\n]*: I do that\b/g, ""));
