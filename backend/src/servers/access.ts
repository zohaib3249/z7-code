import type { DatabaseSync } from "node:sqlite";
import { type AgentAccess, type AgentsMay, DOCKER_HERE } from "../../../shared/servers.ts";
import type { Changes } from "../lib/changes.ts";

const OFF: AgentAccess = { may: "no", namespaces: null, threadId: null, chat: null, until: null };
const MAY: readonly AgentsMay[] = ["no", "look", "ask", "all"];
interface Row {
  place: string;
  may: AgentsMay;
  namespaces_json: string | null;
  thread_id: string | null;
  until: string | null;
  chat: string | null;
}

/** Where agents may in, how far, and what they run there now. Only the user writes here. */
export class Access {
  private readonly db: DatabaseSync;
  private readonly changes: Changes;
  private readonly running = new Map<string, Set<AbortController>>();

  constructor(db: DatabaseSync, changes: Changes) {
    this.db = db;
    this.changes = changes;
  }

  /** Those that are switched on now. */
  all(): Map<string, AgentAccess> {
    const rows = this.db.prepare("SELECT a.*, t.title AS chat FROM agent_access a LEFT JOIN threads t ON t.id = a.thread_id AND t.deleted_at IS NULL").all() as unknown as Row[];
    return new Map(rows.filter((r) => MAY.includes(r.may) && r.may !== "no" && !(r.until !== null && !(Date.parse(r.until) > Date.now())) && !(r.thread_id !== null && r.chat === null)).map((r) => [r.place, { may: r.may, namespaces: r.namespaces_json === null ? null : (JSON.parse(r.namespaces_json) as string[]), threadId: r.thread_id, chat: r.chat, until: r.until }]));
  }
  of(place: string): AgentAccess {
    // Agents could always run docker on this computer. Until the user picks something they look, and ask before changes.
    return this.all().get(place) ?? (place === DOCKER_HERE && !this.decided().includes(place) ? { ...OFF, may: "ask" } : OFF);
  }
  /** Where the user ever picked something, also "off". */
  decided(): string[] {
    return (this.db.prepare("SELECT place FROM agent_access").all() as { place: string }[]).map((r) => r.place);
  }
  forget(place: string): void {
    this.stop(place);
    this.db.prepare("DELETE FROM agent_access WHERE place = ?").run(place);
  }
  /** What this chat gets: one that is on for another chat is off here. */
  for(place: string, threadId: string): AgentAccess {
    const a = this.of(place);
    return a.threadId === null || a.threadId === threadId ? a : OFF;
  }
  set(place: string, a: Omit<AgentAccess, "chat">): void {
    this.db.prepare("INSERT OR REPLACE INTO agent_access (place, may, namespaces_json, thread_id, until) VALUES (?, ?, ?, ?, ?)").run(place, a.may, a.namespaces === null ? null : JSON.stringify(a.namespaces), a.threadId, a.until);
    this.changes.tell("servers");
  }

  /** Whatever an agent does there runs in here, so it can be ended. */
  async during<T>(place: string, signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const all = this.running.get(place) ?? new Set();
    this.running.set(place, all.add(stop));
    try {
      return await work(AbortSignal.any([signal, stop.signal]));
    } finally {
      all.delete(stop);
    }
  }
  /** Off, and what runs now ends. */
  stop(place: string): number {
    this.set(place, OFF);
    const all = [...(this.running.get(place) ?? [])];
    for (const s of all) s.abort();
    return all.length;
  }
}
