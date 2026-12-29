import type { DatabaseSync } from "node:sqlite";
import type { RepoName } from "../../../shared/work.ts";
import type { PullComment, PullRef, PullSummary } from "../github/pullTypes.ts";
import type { JiraTicket } from "../jira/types.ts";
import type { AutomationFields, PageChange, RunState } from "./types.ts";

export interface Account {
  host: string;
  login: string;
}
export interface WatchedPull extends PullSummary {
  kind: "pull";
  relation: "own" | "review" | "involved";
  account: Account;
  /** Comments were read up to here. */
  commentsAt: string | null;
  /** How often the user was asked for a review. */
  round: number;
  /** The checks were fine the last time; tries are counted from here. */
  okAt: string | null;
}
export interface WatchedTicket extends JiraTicket {
  kind: "ticket";
  /** How often it was given to the user. */
  round: number;
}
export type Watched = (WatchedPull | WatchedTicket) & { key: string; open: boolean; updatedAt: string };

export type EventKind = "comment" | "check" | "review" | "merged" | "assigned" | "label" | "conflict" | "commits" | "approved" | "closed";
export interface WatchEvent {
  key: string;
  subject: string;
  kind: EventKind;
  who: string;
  text: string;
  data: EventData;
  /** It was there before the app looked for the first time. */
  old: boolean;
  at: string;
  seenAt: string;
}
export interface EventData {
  url?: string | null;
  mine?: boolean;
  bot?: boolean;
  trusted?: boolean;
  mentionsMe?: boolean;
  label?: string;
  headSha?: string;
  edited?: boolean;
  /** Names the user. Unlike `mentionsMe` also in their own pull request, and where no automation answers. */
  named?: boolean;
  /** New, though it is kept as old so that no automation starts because of it. */
  fresh?: boolean;
  comment?: Pick<PullComment, "id" | "kind" | "replyTo" | "path" | "line">;
}

export interface RunRow {
  id: string;
  automationId: string;
  eventKey: string;
  subject: string | null;
  state: RunState;
  said: string;
  threadId: string | null;
  /** The answer in the chat that is waited for. */
  chatRunId: string | null;
  data: RunData;
  createdAt: string;
  endedAt: string | null;
}
export interface RunData {
  /** What it waits for in the Inbox. */
  decisionKey?: string;
  /** Other events that were taken along. */
  also?: string[];
  href?: string;
  /** The user let it push. */
  mayPush?: boolean;
  /** How far it came, so a step is not done again after a restart. */
  pushed?: string;
  /** The pages that wait for the user's OK. */
  pages?: { said: string; pages: PageChange[]; /** Files of the inbox that are in it. */ used?: string[] };
  /** A review the user asked for: of this one. */
  pull?: PullRef & Pick<PullSummary, "title" | "author" | "url">;
  /** The chat that changes what the review found, and what it was asked to change. */
  fix?: { threadId: string; commentIds: string[] };
  headBefore?: string;
  change?: string;
}

type Row = Record<string, string | number | null>;
export interface AutomationRow {
  id: string;
  own: boolean;
  on: boolean;
  fields: AutomationFields;
  onAt: string | null;
  nextAt: string | null;
}

export const pullKey = (r: RepoName & { number: number }) => `pull:${r.host}/${r.owner}/${r.name}#${r.number}`.toLowerCase();
export const ticketKey = (key: string) => `ticket:${key}`;
const now = () => new Date().toISOString();

/** What the watcher and the automations keep. */
export class AutomationStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  // ---------- what GitHub and Jira showed ----------

  source(name: string): { firstAt: string; readAt: string; pauseUntil: string | null; problem: string | null } | null {
    const r = this.db.prepare("SELECT * FROM watch_sources WHERE source = ?").get(name) as Row | undefined;
    return r ? { firstAt: String(r.first_at), readAt: String(r.read_at), pauseUntil: r.pause_until as string | null, problem: r.problem as string | null } : null;
  }
  /** It was read: from now on what is new is really new. */
  wasRead(name: string, at: string): void {
    this.db.prepare("INSERT INTO watch_sources (source, first_at, read_at) VALUES (?, ?, ?) ON CONFLICT (source) DO UPDATE SET read_at = excluded.read_at, pause_until = NULL, problem = NULL").run(name, at, at);
  }
  /** Nothing is known of a source that was never read, so its problem stands apart. */
  failed(name: string, problem: string, pauseUntil: string | null): void {
    this.db.prepare("UPDATE watch_sources SET problem = ?, pause_until = ? WHERE source = ?").run(problem, pauseUntil, name);
  }
  forgetSource(name: string): void {
    this.db.prepare("DELETE FROM watch_sources WHERE source = ?").run(name);
    this.db.prepare("DELETE FROM watched WHERE source = ?").run(name);
    this.db.prepare("DELETE FROM inbox_about WHERE source = ?").run(name);
  }

  watched(key: string): Watched | null {
    const r = this.db.prepare("SELECT * FROM watched WHERE key = ?").get(key) as Row | undefined;
    return r ? watchedOf(r) : null;
  }
  allOpen(source?: string): Watched[] {
    const rows = source === undefined ? this.db.prepare("SELECT * FROM watched WHERE open = 1 ORDER BY updated_at DESC").all() : this.db.prepare("SELECT * FROM watched WHERE open = 1 AND source = ? ORDER BY updated_at DESC").all(source);
    return (rows as Row[]).map(watchedOf);
  }
  keep(source: string, w: Omit<WatchedPull, never> | WatchedTicket, open: boolean): void {
    const key = w.kind === "pull" ? pullKey(w) : ticketKey(w.key);
    this.db
      .prepare("INSERT INTO watched (key, source, open, data_json, seen_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET source = excluded.source, open = excluded.open, data_json = excluded.data_json, seen_at = excluded.seen_at, updated_at = excluded.updated_at")
      .run(key, source, Number(open), JSON.stringify(w), now(), w.updatedAt);
  }

  /** What an event is about that is not watched: an issue, a talk, a pull request that was over before. */
  keepAbout(source: string, a: { key: string; title: string; place: string; url: string }): void {
    this.db.prepare("INSERT OR REPLACE INTO inbox_about (key, source, title, place, url) VALUES (?, ?, ?, ?, ?)").run(a.key, source, a.title, a.place, a.url);
  }

  /** `changed` = the same comment with other words. */
  addEvent(e: Omit<WatchEvent, "seenAt">): "new" | "changed" | "known" {
    const before = this.event(e.key);
    if (!before) {
      this.db.prepare("INSERT INTO watch_events (key, subject, kind, who, text, data_json, old, at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(e.key, e.subject, e.kind, e.who, e.text, JSON.stringify(e.data), Number(e.old), e.at, now());
      return "new";
    }
    if (before.text === e.text) {
      // Read first with an account that it does not name.
      if (e.data.named && !before.data.named) this.db.prepare("UPDATE watch_events SET data_json = ? WHERE key = ?").run(JSON.stringify({ ...before.data, named: true }), e.key);
      return "known";
    }
    this.db.prepare("UPDATE watch_events SET text = ?, data_json = ? WHERE key = ?").run(e.text, JSON.stringify({ ...e.data, edited: true }), e.key);
    return "changed";
  }
  event(key: string): WatchEvent | null {
    const r = this.db.prepare("SELECT * FROM watch_events WHERE key = ?").get(key) as Row | undefined;
    return r ? eventOf(r) : null;
  }
  removeEvent(key: string): void {
    this.db.prepare("DELETE FROM watch_events WHERE key = ?").run(key);
  }
  /** Oldest first, the newest 100. */
  eventsOf(subject: string): WatchEvent[] {
    return (this.db.prepare("SELECT * FROM watch_events WHERE subject = ? ORDER BY at DESC, rowid DESC LIMIT 100").all(subject) as Row[]).reverse().map(eventOf);
  }
  /** What came in since then, oldest first. */
  eventsSince(at: string): WatchEvent[] {
    return (this.db.prepare("SELECT * FROM watch_events WHERE seen_at >= ? AND old = 0 ORDER BY at, rowid").all(at) as Row[]).map(eventOf);
  }

  /** All since then but these kinds, newest first. */
  eventsFrom(at: string, without: readonly string[]): WatchEvent[] {
    return (this.db.prepare(`SELECT * FROM watch_events WHERE at >= ? AND kind NOT IN (${without.map(() => "?").join(", ")}) ORDER BY at DESC, rowid DESC LIMIT 3000`).all(at, ...without) as Row[]).map(eventOf);
  }

  /** Newest first, also what was there before the app looked. */
  recentEvents(kind: EventKind): WatchEvent[] {
    return (this.db.prepare("SELECT * FROM watch_events WHERE kind = ? ORDER BY at DESC LIMIT 20").all(kind) as Row[]).map(eventOf);
  }

  // ---------- automations ----------

  automations(): AutomationRow[] {
    return (this.db.prepare("SELECT * FROM automations ORDER BY own DESC, created_at, rowid").all() as Row[]).map(automationOf);
  }
  automation(id: string): AutomationRow | null {
    const r = this.db.prepare("SELECT * FROM automations WHERE id = ?").get(id) as Row | undefined;
    return r ? automationOf(r) : null;
  }
  save(id: string, own: boolean, fields: AutomationFields): void {
    this.db.prepare("INSERT INTO automations (id, own, fields_json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET fields_json = excluded.fields_json").run(id, Number(own), JSON.stringify(fields), now());
  }
  turn(id: string, on: boolean): void {
    this.db.prepare("UPDATE automations SET enabled = ?, turned_on_at = CASE WHEN ? = 1 THEN ? ELSE turned_on_at END WHERE id = ? AND enabled <> ?").run(Number(on), Number(on), now(), id, Number(on));
  }
  setNext(id: string, at: string | null): void {
    this.db.prepare("UPDATE automations SET next_at = ? WHERE id = ?").run(at, id);
  }
  removeAutomation(id: string): void {
    this.db.prepare("DELETE FROM automations WHERE id = ? AND own = 1").run(id);
  }

  // ---------- runs ----------

  /** False = this automation had this one already. */
  addRun(r: { id: string; automationId: string; eventKey: string; subject: string | null; said: string; data?: RunData }): boolean {
    const { changes } = this.db.prepare("INSERT INTO automation_runs (id, automation_id, event_key, subject, state, said, data_json, created_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?) ON CONFLICT DO NOTHING").run(r.id, r.automationId, r.eventKey, r.subject, r.said, JSON.stringify(r.data ?? {}), now());
    return Number(changes) > 0;
  }
  run(id: string): RunRow | null {
    const r = this.db.prepare("SELECT * FROM automation_runs WHERE id = ?").get(id) as Row | undefined;
    return r ? runOf(r) : null;
  }
  change(id: string, patch: Partial<Pick<RunRow, "state" | "said" | "threadId" | "chatRunId" | "data">>): RunRow {
    const r = { ...this.run(id)!, ...patch };
    const ended = ["done", "failed", "stopped"].includes(r.state) ? (r.endedAt ?? now()) : null;
    this.db.prepare("UPDATE automation_runs SET state = ?, said = ?, thread_id = ?, chat_run_id = ?, data_json = ?, ended_at = ? WHERE id = ?").run(r.state, r.said, r.threadId, r.chatRunId, JSON.stringify(r.data), ended, id);
    return { ...r, endedAt: ended };
  }
  /** Newest first. */
  runs(where: { states?: readonly RunState[]; automationId?: string; subject?: string; since?: string; eventKey?: string }, limit = 500): RunRow[] {
    const [tests, args]: [string[], (string | number)[]] = [["1 = 1"], []];
    if (where.states) tests.push(`state IN (${where.states.map((s) => `'${s}'`).join(", ")})`);
    for (const [column, value, op] of [["automation_id", where.automationId, "="], ["subject", where.subject, "="], ["created_at", where.since, ">="], ["event_key", where.eventKey, "="]] as const) {
      if (value === undefined) continue;
      tests.push(`${column} ${op} ?`);
      args.push(value);
    }
    return (this.db.prepare(`SELECT * FROM automation_runs WHERE ${tests.join(" AND ")} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...args, limit) as Row[]).map(runOf);
  }
  isAbout(threadId: string, subject: string): boolean {
    return this.db.prepare("SELECT 1 FROM automation_runs WHERE thread_id = ? AND subject = ? LIMIT 1").get(threadId, subject) !== undefined;
  }
  /** An automation goes on in this chat, or waits for it. */
  isAtWork(threadId: string): boolean {
    return this.db.prepare("SELECT 1 FROM automation_runs WHERE thread_id = ? AND state IN ('waiting', 'working') LIMIT 1").get(threadId) !== undefined;
  }
  runOfThread(threadId: string): RunRow | null {
    const r = this.db.prepare("SELECT * FROM automation_runs WHERE thread_id = ? AND state = 'working' ORDER BY rowid DESC LIMIT 1").get(threadId) as Row | undefined;
    return r ? runOf(r) : null;
  }

  /** The answer in a chat that a message with this id got. */
  chatRunOf(commandId: string): string | null {
    const r = this.db.prepare("SELECT result_json FROM command_receipts WHERE command_id = ?").get(commandId) as Row | undefined;
    return r?.result_json ? ((JSON.parse(String(r.result_json)) as { runId?: string }).runId ?? null) : null;
  }

  // ---------- which repo a ticket belongs to ----------

  repoOfTicket(key: string): RepoName | null {
    const r = this.db.prepare("SELECT repo_json FROM ticket_repos WHERE jira_project = ?").get(key.split("-")[0]!) as Row | undefined;
    return r ? (JSON.parse(String(r.repo_json)) as RepoName) : null;
  }
  setRepoOfTicket(key: string, { host, owner, name }: RepoName): void {
    this.db.prepare("INSERT OR REPLACE INTO ticket_repos (jira_project, repo_json) VALUES (?, ?)").run(key.split("-")[0]!, JSON.stringify({ host, owner, name }));
  }
}

const watchedOf = (r: Row) => ({ ...JSON.parse(String(r.data_json)), key: String(r.key).startsWith("ticket:") ? JSON.parse(String(r.data_json)).key : String(r.key), open: r.open === 1, updatedAt: String(r.updated_at) }) as Watched;
const eventOf = (r: Row): WatchEvent => ({ key: String(r.key), subject: String(r.subject), kind: r.kind as EventKind, who: String(r.who), text: String(r.text), data: JSON.parse(String(r.data_json)), old: r.old === 1, at: String(r.at), seenAt: String(r.seen_at) });
const automationOf = (r: Row): AutomationRow => ({ id: String(r.id), own: r.own === 1, on: r.enabled === 1, fields: JSON.parse(String(r.fields_json)), onAt: r.turned_on_at as string | null, nextAt: r.next_at as string | null });
const runOf = (r: Row): RunRow => ({ id: String(r.id), automationId: String(r.automation_id), eventKey: String(r.event_key), subject: r.subject as string | null, state: r.state as RunState, said: String(r.said), threadId: r.thread_id as string | null, chatRunId: r.chat_run_id as string | null, data: JSON.parse(String(r.data_json)), createdAt: String(r.created_at), endedAt: r.ended_at as string | null });
