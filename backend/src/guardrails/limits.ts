import type { DatabaseSync } from "node:sqlite";
import type { SettingsStore } from "../settings/store.ts";
import type { GuardVerdict } from "./types.ts";

type Span = [from: number, to: number];

/** The time of a chat against the limit in the settings, and what chats have cost. The money of a chat and of its parts in other repos is one sum. */
export class Limits {
  private readonly db: DatabaseSync;
  private readonly settings: SettingsStore;
  private readonly now: () => number;

  constructor(db: DatabaseSync, settings: SettingsStore, now: () => number = Date.now) {
    this.db = db;
    this.settings = settings;
    this.now = now;
  }

  /** Minutes the chat may work in all, with what the user added. */
  allowed(threadId: string): number {
    const more = this.db.prepare("SELECT more_minutes AS n FROM chat_limits WHERE thread_id = ?").get(threadId) as { n: number } | undefined;
    return this.settings.get().minutesPerChat + (more?.n ?? 0);
  }

  used(threadId: string): { dollars: number; minutes: number } {
    const { spent } = this.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS spent FROM runs WHERE thread_id = ?1 OR thread_id IN (SELECT id FROM threads WHERE part_of = ?1)").get(this.leads(threadId)) as { spent: number };
    return { dollars: spent, minutes: this.worked(threadId) / 60_000 };
  }

  /** The chat whose money it is: its own, or that of the chat it does a part for. */
  private leads(threadId: string): string {
    return (this.db.prepare("SELECT part_of AS id FROM threads WHERE id = ?").get(threadId) as { id: string | null } | undefined)?.id ?? threadId;
  }

  /** Null = below it. */
  reached(threadId: string): NonNullable<GuardVerdict["limit"]> | null {
    const [allowed, used] = [this.allowed(threadId), this.used(threadId).minutes];
    return used >= allowed ? { what: "time", limit: allowed, used: Math.floor(used) } : null;
  }

  /** Of all chats and helpers together, since midnight here. */
  today(): number {
    const since = this.midnight();
    const { dollars } = this.db.prepare("SELECT (SELECT COALESCE(SUM(cost_usd), 0) FROM runs WHERE completed_at >= ?) + (SELECT COALESCE(SUM(dollars), 0) FROM helper_costs WHERE at >= ?) AS dollars").get(since, since) as { dollars: number };
    return dollars;
  }

  /** What Claude cost outside of a chat. */
  spent(what: string, dollars: number): void {
    if (dollars > 0) this.db.prepare("INSERT INTO helper_costs (at, what, dollars) VALUES (?, ?, ?)").run(new Date(this.now()).toISOString(), what, dollars);
  }

  /** Of this computer. */
  midnight(): string {
    return new Date(new Date(this.now()).setHours(0, 0, 0, 0)).toISOString();
  }

  /** The user lets it go on: once more the minutes from the settings, counted from now. */
  more(threadId: string): void {
    const over = this.used(threadId).minutes - this.allowed(threadId);
    if (over < 0) return;
    this.db.prepare("INSERT INTO chat_limits (thread_id, more_minutes) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET more_minutes = more_minutes + excluded.more_minutes").run(threadId, over + this.settings.get().minutesPerChat);
  }

  /** Milliseconds its agent worked. Waiting for the user doesn't count: a question can be open all night. */
  private worked(threadId: string): number {
    const spans = (sql: string) => (this.db.prepare(sql).all(threadId) as { a: string; b: string | null }[]).map(({ a, b }): Span => [Date.parse(a), b === null ? this.now() : Date.parse(b)]);
    const waits = merge(spans("SELECT created_at AS a, answered_at AS b FROM decisions WHERE thread_id = ? AND kind IN ('allow', 'question', 'limit')"));
    let total = 0;
    for (const [from, to] of spans("SELECT started_at AS a, completed_at AS b FROM runs WHERE thread_id = ? AND started_at IS NOT NULL AND source <> 'terminal'")) {
      total += to - from;
      for (const [a, b] of waits) total -= Math.max(0, Math.min(to, b) - Math.max(from, a));
    }
    return Math.max(0, total);
  }
}

/** Two open questions at once are one wait. */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [from, to] of spans.sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}
