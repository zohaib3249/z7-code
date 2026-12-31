import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { providerOf } from "../../../shared/providers.ts";
import { MAIN_ACCOUNT } from "../../../shared/accounts.ts";
import { atText, untilText, type ClaudeWindow, type Hold, type StopWhy } from "../../../shared/limits.ts";
import type { ChatStore } from "../chats/store.ts";
import type { Limits } from "../guardrails/limits.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { RunManager } from "../runs/RunManager.ts";
import type { SettingsStore } from "../settings/store.ts";
import { readEvent, type Reading, type Seen } from "./reading.ts";

const TICK_MS = 15_000;
/** How often Claude is asked while something works and a mark is set, while a mark stops everything, and while the page is open. */
const WORKING_MS = 3 * 60_000;
const STOPPED_MS = 10 * 60_000;
const PAGE_MS = 2 * 60_000;
/** When a limit is over and Claude still doesn't say so: after this many looks its time is believed. */
const LOOKS = 3;
const WARN_BEFORE = 5;
/** Claude gives the same end a little different each time. */
const SAME_MS = 30 * 60_000;

const CLAUDE = { five_hour: { name: "5-hour", setting: "stopAtFiveHours" }, seven_day: { name: "weekly", setting: "stopAtWeek" } } as const;
type ClaudeWhy = keyof typeof CLAUDE;
const isClaude = (why: StopWhy): why is ClaudeWhy => why in CLAUDE;

/** A reason that is not about limits. It holds as long as it is told. */
export interface OutsideStop {
  why: "battery" | "offline";
  text: string;
  ends: string;
  until: string | null;
}
const isOutside = (why: StopWhy): why is OutsideStop["why"] => why === "battery" || why === "offline";

interface Row {
  id: string;
  why: StopWhy;
  /** Whose limit it is; '' = it is none of Claude's. */
  account: string;
  mark: number | null;
  until: string | null;
  /** It is over, but the user wants to say when things go on. */
  waits: number;
  /** The user let everything go on; only for what this computer says. */
  lifted: number;
  created_at: string;
}

export interface StopsDeps {
  db: DatabaseSync;
  store: ChatStore;
  settings: SettingsStore;
  limits: Limits;
  changes: Changes;
  /** How much of the limits of this account is used. Rejects when it can't be told. */
  read: (account: string) => Promise<Reading>;
  /** The Claude account of a chat; null = the usual one. Left out = there is only one. */
  accountOf?: (threadId: string | null) => string;
  /** Those that chats are answering with right now. */
  atWork?: () => string[];
  runs: () => Pick<RunManager, "followLimits" | "goOnAfterLimit" | "resumeAfterLimit" | "goOnInOrder" | "checkLimits" | "startWaiting" | "working">;
  now?: () => number;
  /** What this computer says. Cheap: it is asked often. */
  outside?: () => OutsideStop[];
}

const NO_PLAN = "These limits can’t work with this sign-in: Claude doesn’t say what percent is used, as with an API key. Sign in with a Claude plan to use them. “Stop all agents now” works all the same.";
const NO_ANSWER = "Claude didn’t say how much is used. It is asked again in a few minutes.";

/**
 * The one place that decides what stops everything, and until when: Claude's own limits at the percent the user set, what
 * this computer says, and the button. A percent counts once: reached, it is taken out of the settings and only the stop is left. A chat it stops ends like one that Claude itself refused, so it goes on the same way.
 */
export class Stops {
  private readonly deps: StopsDeps;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private off: (() => void) | undefined;
  /** By account. */
  private readonly asks = new Map<string, { reading: Promise<void> | null; askedAt: number; problem: string | null }>();
  private looks = 0;
  /** A percent was reached and taken out of the settings. */
  private emptied = false;
  private closed = false;
  /** What waits or ends when everything stops: questions to Claude outside of the chats. */
  private readonly listeners = new Set<() => void>();

  constructor(deps: StopsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** Call once the chats have recovered. What was stopped before is known without it. */
  start(): void {
    this.look();
    // What was stopped by something that is not there any more goes on.
    void this.settle([], true);
    this.off = this.deps.changes.listen((what) => what === "settings" && this.look(true));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }
  stop(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.off?.();
    this.tell();
  }

  // ---------- what others ask ----------

  /** Why this chat may not go on. Without a chat: everything that has none. */
  hold(threadId: string | null = null): Hold | null {
    const model = threadId === null ? undefined : this.deps.store.getThread(threadId)?.model;
    // What Claude's plan has left is none of another program.
    const other = model !== undefined && providerOf(model) !== "claude";
    const account = other ? "" : this.accountOf(threadId);
    const rows = this.rows().filter((r) => r.lifted === 0 && !(isClaude(r.why) && r.account !== account) && (threadId === null || !this.passes(r.id, threadId)));
    // The one that lasts longest.
    const weight = (r: Row) => (r.why === "you" ? Infinity : r.waits || r.until === null ? Number.MAX_VALUE : Date.parse(r.until));
    const row = rows.sort((a, b) => weight(b) - weight(a))[0];
    return row ? this.shown(row) : null;
  }
  all(): Hold[] {
    return this.rows().filter((r) => r.lifted === 0).map((r) => this.shown(r));
  }
  last(): { why: StopWhy; mark: number; at: string }[] {
    return (this.deps.db.prepare("SELECT why, mark, at FROM limit_last").all() as { why: StopWhy; mark: number; at: string }[]).map((r) => ({ ...r }));
  }
  /** What a page says when it wants something from Claude now. Null = go ahead. */
  refusal(): string | null {
    const hold = this.hold();
    return hold && `${hold.text} Everything that uses Claude waits${hold.waits ? "" : hold.until !== null ? ` until ${untilText(hold.until, this.now())}` : hold.ends ? ` until ${hold.ends}` : ""}. Open Limits to let it go on.`;
  }
  /** Resolves when nothing stops it any more, or `signal` ends it. */
  async opened(signal: AbortSignal): Promise<void> {
    while (!this.closed && !signal.aborted && this.hold() !== null) {
      await new Promise<void>((resolve) => {
        const done = () => {
          this.listeners.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        this.listeners.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
    }
  }
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  goesOn(): boolean {
    return this.deps.settings.get().goOnAfterReset;
  }
  /** This answer is stopped because of a limit, so it is one that goes on. */
  stopped(runId: string): void {
    this.deps.db.prepare("INSERT OR IGNORE INTO limit_runs (run_id) VALUES (?)").run(runId);
  }

  // ---------- what Claude says ----------

  heard(info: SDKRateLimitInfo, account = this.accountOf(null)): void {
    try {
      const seen = readEvent(info);
      if (seen.length === 0) return;
      this.keep(account, seen);
      this.look(false, false, [account]);
    } catch (err) {
      console.error("what Claude said about its limits could not be kept", err);
    }
  }

  /** For the page, and it brings a new number when the last one is old. */
  windows(account = this.accountOf(null)): { windows: ClaudeWindow[]; works: boolean; problem: string | null; asking: boolean } {
    const { askedAt } = this.askOf(account);
    if (this.now() - askedAt > PAGE_MS || askedAt > this.now()) void this.ask(account);
    const { problem, reading } = this.askOf(account);
    const windows = this.seen(account).map((w): ClaudeWindow => ({ id: w.id, name: w.name, percent: this.isOver(w) ? null : w.percent, resetsAt: this.isOver(w) ? null : w.resetsAt, at: w.at }));
    return { windows, works: problem !== NO_PLAN, problem, asking: reading !== null };
  }

  /** One at a time for each account. Never rejects. */
  ask(account = this.accountOf(null)): Promise<void> {
    const ask = this.askOf(account);
    ask.askedAt = this.now();
    ask.reading ??= this.deps
      .read(account)
      .then(
        (r) => {
          if (this.closed) return;
          ask.problem = r.plan ? null : NO_PLAN;
          this.deps.db.prepare("DELETE FROM account_windows WHERE account = ?").run(account);
          if (r.plan) this.keep(account, r.windows);
          this.look();
        },
        (err: unknown) => {
          console.error("could not ask Claude how much is used", err);
          if (ask.problem !== NO_PLAN) ask.problem = NO_ANSWER;
        },
      )
      .finally(() => {
        ask.reading = null;
        if (!this.closed) this.deps.changes.tell("limits");
      });
    return ask.reading;
  }
  private askOf(account: string) {
    let ask = this.asks.get(account);
    if (!ask) this.asks.set(account, (ask = { reading: null, askedAt: 0, problem: null }));
    return ask;
  }
  private inUse(): Set<string> {
    return new Set([this.accountOf(null), ...(this.deps.atWork?.() ?? [])]);
  }
  accountOf(threadId: string | null): string {
    return this.deps.accountOf?.(threadId) ?? MAIN_ACCOUNT;
  }

  /** These chats, stopped by a limit, have another account now: what only the old one held back goes on. */
  moved(threadIds: readonly string[]): void {
    if (this.closed) return;
    // Also a mark that is long reached in the account that is used now.
    this.look(false, false, threadIds.map((id) => this.accountOf(id)));
    const runs = this.deps.runs();
    runs.followLimits();
    this.tell();
    this.deps.changes.tell("limits");
    void runs.goOnInOrder(threadIds.filter((id) => this.hold(id) === null)).then(() => runs.startWaiting());
  }

  // ---------- what the user does ----------

  /** Also those that were let go on before. */
  stopAll(): void {
    const before = this.row("you");
    if (before) this.drop(before);
    this.put("you", null, null);
    void this.settle([]);
  }

  /** Everything goes on, also past the limit: that one was for once. What this computer says stays lifted until it is over. */
  letGo(): void {
    const { db } = this.deps;
    const rows = this.rows().filter((r) => r.lifted === 0);
    for (const r of rows) {
      if (isOutside(r.why)) db.prepare("UPDATE limit_stops SET lifted = 1 WHERE id = ?").run(r.id);
      else this.drop(r);
    }
    // Also those that Claude itself refused, when they wait for this click. After the others, or both would go for the same place.
    void this.settle(rows, true).then(() => !this.closed && this.deps.runs().checkLimits(this.now(), true));
  }

  /** One chat, with its parts in other repos. */
  async goOn(threadId: string): Promise<void> {
    const { db, store, changes, runs } = this.deps;
    const thread = store.getThread(threadId);
    if (!thread || thread.deletedAt !== null) throw new AppError("not_found", "This chat is not there any more.");
    if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is archived. Bring it back from the archive first.");
    for (const r of this.rows()) if (r.lifted === 0) db.prepare("INSERT OR IGNORE INTO limit_passes (stop_id, thread_id) VALUES (?, ?)").run(r.id, threadId);
    runs().followLimits();
    for (const id of [threadId, ...store.partsOf(threadId)]) await runs().goOnAfterLimit(id);
    runs().startWaiting();
    changes.tell("limits");
  }

  /** One chat goes on by itself when Claude's own limit is over, whatever is set for all. */
  async resume(threadId: string): Promise<void> {
    await this.deps.runs().resumeAfterLimit(threadId);
    this.deps.changes.tell("limits");
  }

  // ---------- the clock ----------

  async tick(): Promise<void> {
    if (this.closed) return;
    this.look();
    const now = this.now();
    const stops = this.rows().filter((r) => isClaude(r.why) && !r.waits);
    const due = () => this.rows().filter((r) => isClaude(r.why) && !r.waits && r.until !== null && Date.parse(r.until) <= now);
    if (due().length > 0) {
      this.looks += 1;
      await Promise.all([...new Set(due().map((r) => r.account))].map((a) => this.ask(a)));
      if (this.closed || due().length === 0) return;
      if (this.looks >= LOOKS) this.look(false, true);
      return;
    }
    this.looks = 0;
    const { stopAtFiveHours, stopAtWeek } = this.deps.settings.get();
    const isSet = stopAtFiveHours !== null || stopAtWeek !== null;
    const every = isSet && this.deps.runs().working() > 0 ? WORKING_MS : stops.length > 0 ? STOPPED_MS : Infinity;
    const old = [...this.inUse()].filter((a) => now - this.askOf(a).askedAt >= every || this.askOf(a).askedAt > now);
    await Promise.all(old.map((a) => this.ask(a)));
  }

  /**
   * Is a limit reached, or over? Cheap, so it is asked after every answer. `user` = they changed a setting, so nothing
   * waits for another click. `believe` = a reset whose time has come has happened, also without a new number.
   * `accounts` = those that were just heard of, or are used from now on; those at work are looked at in any case.
   */
  look(user = false, believe = false, accounts: readonly string[] = []): void {
    if (this.closed) return;
    const ended: Row[] = [];
    const before = this.rows().filter((r) => r.lifted === 0).length;
    let changed = false;
    const inUse = new Set([...this.inUse(), ...accounts]);
    for (const a of new Set([...inUse, ...this.rows().filter((r) => isClaude(r.why)).map((r) => r.account)])) changed = this.lookAtClaude(a, inUse.has(a), ended, user, believe) || changed;
    changed = this.lookOutside(ended) || changed;
    if (user && this.goesOn()) for (const r of this.rows()) if (r.waits) ended.push(this.drop(r));
    if (changed || ended.length > 0 || before !== this.rows().filter((r) => r.lifted === 0).length) void this.settle(ended, user);
    // Last, because everybody who hears it looks again.
    if (this.emptied) {
      this.emptied = false;
      this.deps.changes.tell("settings");
    }
  }

  /** `inUse` = the percent the user set counts for it. The numbers of one that nobody uses can be old. */
  private lookAtClaude(account: string, inUse: boolean, ended: Row[], user: boolean, believe: boolean): boolean {
    const settings = this.deps.settings.get();
    let changed = false;
    for (const why of Object.keys(CLAUDE) as ClaudeWhy[]) {
      const w = this.seen(account).find((s) => s.id === why);
      const over = w !== undefined && this.isOver(w);
      const row = this.row(why, account);
      if (row && !row.waits) {
        const isDue = row.until !== null && Date.parse(row.until) <= this.now();
        // Claude's own end moves a little; the next one is hours away.
        const next = w !== undefined && !over && row.until !== null && w.resetsAt !== null && !isSame(w.resetsAt, row.until);
        // When its time has come, only a new number tells whether it is really over.
        if (!w || next || (!over && w.percent < (row.mark ?? 0)) || (believe && isDue)) changed = this.over(row, user, ended) || changed;
        else if (!over && w.resetsAt !== null && (row.until === null || Math.abs(Date.parse(row.until) - Date.parse(w.resetsAt)) > 60_000)) {
          this.deps.db.prepare("UPDATE limit_stops SET until = ? WHERE id = ?").run(w.resetsAt, row.id);
          changed = true;
        }
      }
      const mark = settings[CLAUDE[why].setting];
      if (!inUse || mark === null || !w || over) continue;
      if (w.percent >= mark) {
        this.reached(why, account, mark, w.resetsAt);
        changed = true;
      } else if (w.percent >= mark - WARN_BEFORE) this.notify(`warn:${why}:${mark}`, `${Math.floor(w.percent)}% of Claude’s ${CLAUDE[why].name} limit is used`, `All agents stop at ${mark}%, as you set it. Finish what matters most, or set more under Limits.`, w.resetsAt);
    }
    return changed;
  }

  /** The stop comes and its percent goes in one step, so it counts once whatever happens in between. */
  private reached(why: ClaudeWhy, account: string, mark: number, until: string | null): void {
    const { db } = this.deps;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM settings WHERE key = ?").run(CLAUDE[why].setting);
      const before = this.row(why, account);
      if (before) this.drop(before);
      this.put(why, mark, until, account);
      db.prepare("INSERT INTO limit_last (why, mark, at) VALUES (?, ?, ?) ON CONFLICT (why) DO UPDATE SET mark = excluded.mark, at = excluded.at").run(why, mark, new Date(this.now()).toISOString());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    this.emptied = true;
    this.notify(`stop:${this.row(why, account)!.id}`, "All agents stopped", `${mark}% of Claude’s ${CLAUDE[why].name} limit is used, as you set it. ${this.goesOnText(until)} The limit is empty again: set a new one if you want.`);
  }

  /** These don't wait for a click: a cable that is in again says enough. */
  private lookOutside(ended: Row[]): boolean {
    const now = this.deps.outside?.() ?? [];
    let changed = false;
    for (const why of ["battery", "offline"] as const) {
      const [told, row] = [now.find((o) => o.why === why), this.row(why)];
      if (told && !row) this.put(why, null, told.until);
      else if (told && row!.until !== told.until) this.deps.db.prepare("UPDATE limit_stops SET until = ? WHERE id = ?").run(told.until, row!.id);
      else {
        if (!told && row) {
          this.drop(row);
          if (!row.lifted) ended.push(row);
        }
        continue;
      }
      changed = true;
    }
    return changed;
  }

  /** What stopped it is over. */
  private over(row: Row, user: boolean, ended: Row[]): boolean {
    if (user || (!row.waits && this.goesOn())) {
      ended.push(this.drop(row));
      return false;
    }
    if (row.waits) return false;
    this.deps.db.prepare("UPDATE limit_stops SET waits = 1, until = NULL WHERE id = ?").run(row.id);
    this.notify(`over:${row.id}`, "The agents can go on", "The limit that stopped them is over. Open Limits and let them go on.");
    return true;
  }

  /** After every change: chats stop or go on, and those that wait know until when. */
  private settle(ended: Row[], user = false): Promise<void> {
    const { db, store, changes } = this.deps;
    const runs = this.deps.runs();
    runs.followLimits();
    const goes: string[] = [];
    db.prepare("DELETE FROM limit_runs WHERE run_id NOT IN (SELECT id FROM runs WHERE status NOT IN ('completed', 'interrupted', 'cancelled'))").run();
    for (const { id, thread_id } of db.prepare("SELECT r.id, r.thread_id FROM limit_runs l JOIN runs r ON r.id = l.run_id WHERE r.status = 'failed' ORDER BY r.started_at, r.rowid").all() as { id: string; thread_id: string }[]) {
      const hold = this.hold(thread_id);
      if (hold) store.setLimitReset(id, hold.until);
      else {
        // Later than its end, or it would look like a limit that was over before.
        store.setLimitReset(id, new Date(Math.max(this.now(), Date.parse(store.getRun(id)!.completedAt ?? "") + 1 || 0)).toISOString());
        db.prepare("DELETE FROM limit_runs WHERE run_id = ?").run(id);
        goes.push(thread_id);
      }
    }
    if (this.hold() === null && ended.length > 0 && !user) this.notify(`on:${ended[0]!.id}`, "The agents go on", goes.length === 0 ? "What stopped them is over." : `What stopped them is over. ${goes.length === 1 ? "The chat that was stopped goes on" : `${goes.length} chats that were stopped go on, in the order they began`}.`);
    this.tell();
    changes.tell("limits");
    return runs.goOnInOrder(goes).then(() => runs.startWaiting());
  }

  // ---------- small things ----------

  private shown(r: Row): Hold {
    if (isOutside(r.why)) {
      const told = this.deps.outside?.().find((o) => o.why === r.why);
      return { why: r.why, text: told?.text ?? "This computer stopped the agents.", since: r.created_at, until: r.until, ends: told?.ends ?? "it is over", waits: false };
    }
    const text = isClaude(r.why) ? (r.waits ? `Claude’s ${CLAUDE[r.why].name} limit began anew.` : `Stopped at ${r.mark}% of Claude’s ${CLAUDE[r.why].name} limit, as you set it.`) : "You stopped all agents.";
    return { why: r.why, text, since: r.created_at, until: r.waits ? null : r.until, waits: r.why === "you" || r.waits === 1 || !this.goesOn() };
  }
  private goesOnText(until: string | null): string {
    return !this.goesOn() ? "They go on when you say so, under Limits." : until === null ? "They go on when it is over." : `They go on by themselves ${atText(until, this.now())}.`;
  }

  private rows(): Row[] {
    return this.deps.db.prepare("SELECT * FROM limit_stops").all() as unknown as Row[];
  }
  private row(why: StopWhy, account = ""): Row | null {
    return this.rows().find((r) => r.why === why && r.account === account) ?? null;
  }
  private put(why: StopWhy, mark: number | null, until: string | null, account = ""): void {
    this.deps.db.prepare("INSERT INTO limit_stops (id, why, account, mark, until, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (why, account) DO NOTHING").run(randomUUID(), why, account, mark, until, new Date(this.now()).toISOString());
  }
  private drop(row: Row): Row {
    this.deps.db.prepare("DELETE FROM limit_passes WHERE stop_id = ?").run(row.id);
    this.deps.db.prepare("DELETE FROM limit_stops WHERE id = ?").run(row.id);
    return row;
  }
  private passes(stopId: string, threadId: string): boolean {
    return this.deps.db.prepare("SELECT 1 FROM limit_passes WHERE stop_id = ?1 AND thread_id IN (?2, (SELECT part_of FROM threads WHERE id = ?2))").get(stopId, threadId) !== undefined;
  }

  /** What was used last, without asking again. */
  known(account: string): { id: string; name: string; percent: number }[] {
    return this.seen(account).filter((w) => !this.isOver(w)).map(({ id, name, percent }) => ({ id, name, percent }));
  }
  private seen(account: string): (Seen & { at: string })[] {
    return (this.deps.db.prepare("SELECT * FROM account_windows WHERE account = ? ORDER BY rowid").all(account) as { id: string; name: string; percent: number; resets_at: string | null; seen_at: string }[]).map((r) => ({ id: r.id, name: r.name, percent: r.percent, resetsAt: r.resets_at, at: r.seen_at }));
  }
  private keep(account: string, seen: Seen[]): void {
    const at = new Date(this.now()).toISOString();
    const put = this.deps.db.prepare("INSERT INTO account_windows (account, id, name, percent, resets_at, seen_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (account, id) DO UPDATE SET percent = excluded.percent, resets_at = COALESCE(excluded.resets_at, resets_at), seen_at = excluded.seen_at");
    for (const w of seen) put.run(account, w.id, w.name, w.percent, w.resetsAt, at);
    this.deps.changes.tell("limits");
  }
  private isOver(w: Pick<Seen, "resetsAt">): boolean {
    return w.resetsAt !== null && Date.parse(w.resetsAt) <= this.now();
  }

  /** The same thing is said once; with `window`, once in each. */
  private notify(id: string, title: string, text: string, window: string | null = null): void {
    const { db } = this.deps;
    const known = window === null ? undefined : (db.prepare("SELECT id FROM limit_notices WHERE id LIKE ? ORDER BY at DESC LIMIT 1").get(`${id}@%`) as { id: string } | undefined);
    if (known && isSame(known.id.slice(id.length + 1), window!)) return;
    db.prepare("INSERT OR IGNORE INTO limit_notices (id, title, text, at) VALUES (?, ?, ?, ?)").run(window === null ? id : `${id}@${window}`, title, text, new Date(this.now()).toISOString());
  }
  private tell(): void {
    for (const fn of [...this.listeners]) fn();
  }
}

const isSame = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) < SAME_MS;
