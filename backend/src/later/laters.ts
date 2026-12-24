import { readlinkSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { LOOP_TIMES, loopOf } from "../../../shared/commands.ts";
import { clock, dayKey, type Later, type LaterMark, type Repeat, repeatText, timeOn, type Until, USER_MOST, type When, whenText } from "../../../shared/later.ts";
import type { Attachment, LineComment } from "../../../shared/work.ts";
import type { ChatBus } from "../chats/bus.ts";
import { ACTIVE_RUN_STATUSES, type ChatStore, threadNotFound } from "../chats/store.ts";
import type { ChatEvent, Run } from "../chats/types.ts";
import type { Limits } from "../guardrails/limits.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { quote } from "../lib/quote.ts";
import type { RunManager } from "../runs/RunManager.ts";
import { APP_SAYS } from "../runs/userWrites.ts";
import { endOf, nextSlot, readWhen, type Slot, stepMs } from "./when.ts";

const TICK_MS = 5000;
/** Longer between two looks, and the Mac was asleep or its clock was changed. */
const AWAY_MS = 60_000;
/** So late is still on time. */
const LATE_MS = 2 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MOST_FAILED = 3;
/** An agent wakes itself so often without a word of the user, then it has to stop. */
export const MOST_IN_A_ROW = 20;
const SAID = 1500;

interface Row {
  id: string;
  thread_id: string;
  by: Later["by"];
  text: string;
  why: string | null;
  attachments_json: string;
  comments_json: string;
  repeat_json: string | null;
  until_json: string | null;
  /** Null = the last one was sent. */
  next_at: string | null;
  /** The day `next_at` is for, or the last one was. */
  day: string | null;
  sent: number;
  failed: number;
  missed: number;
  last_run: string | null;
  created_at: string;
}

export interface LatersDeps {
  db: DatabaseSync;
  store: ChatStore;
  bus: ChatBus;
  changes: Changes;
  runs: () => Pick<RunManager, "dispatch" | "asking">;
  limits: Pick<Limits, "reached">;
  now?: () => Date;
  /** How long a minute of "every … minutes" is; shorter for a try. */
  minuteMs?: number;
}

const ACTIVE = ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(", ");

/** Messages for later: each goes to its chat when it is time and the chat is free. Kept in the database, so a restart loses none. */
export class Laters {
  private readonly deps: LatersDeps;
  /** What there is to say about the program a message was planned for (`running.ts`). */
  about: (laterId: string) => string | null = () => null;
  private timer: NodeJS.Timeout | undefined;
  private off: (() => void) | undefined;
  /** When it was looked last. Null = the app just started. */
  private looked: number | null = null;
  private zone = zoneNow();
  /** Rows that are being sent right now. */
  private readonly sending = new Set<string>();
  /** Rows the page knows are due. */
  private readonly due = new Set<string>();

  constructor(deps: LatersDeps) {
    this.deps = deps;
  }

  /** Call once the chats have recovered. */
  start(): void {
    const { bus } = this.deps;
    const onEvent = (e: ChatEvent) => {
      if (e.type === "thread.deleted") this.removeOf(e.threadId);
      // Not in the middle of somebody's write.
      else if (e.type === "run.upserted") setImmediate(() => this.heard(e.payload));
    };
    bus.on("event", onEvent);
    this.off = () => bus.off("event", onEvent);
    for (const { last_run } of this.rows("last_run IS NOT NULL")) {
      const run = this.deps.store.getRun(this.newest(last_run!));
      if (run) this.heard(run);
    }
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }
  stop(): void {
    clearInterval(this.timer);
    this.off?.();
  }

  // ---------- what the user and the agent do with them ----------

  list(threadId: string): Later[] {
    const now = this.now();
    return this.rows("thread_id = ? ORDER BY next_at IS NULL, next_at, rowid", threadId).map((r) => ({
      id: r.id,
      threadId,
      by: r.by,
      text: r.text,
      why: r.why,
      repeat: repeatOf(r),
      until: untilOf(r),
      nextAt: r.next_at,
      sent: r.sent,
      files: (JSON.parse(r.attachments_json) as unknown[]).length,
      state: r.missed ? "missed" : r.next_at !== null && new Date(r.next_at) <= now ? "due" : "waiting",
    }));
  }

  /** The same id twice is one. */
  add(l: { id: string; threadId: string; by: Later["by"]; text: string; why?: string | null; attachments?: Attachment[]; comments?: LineComment[]; when: unknown }): Later {
    const { db, store } = this.deps;
    const thread = store.getThread(l.threadId);
    if (!thread) throw threadNotFound();
    if (this.row(l.id)) return this.view(l.id);
    if (thread.archivedAt !== null) throw new AppError("conflict", "This chat is archived. Bring it back from the archive first.");
    const text = l.text.trim();
    if (text === "" && !l.attachments?.length && !l.comments?.length) throw new AppError("bad_request", "Type a message before you pick a time for it.");
    if (this.rows("thread_id = ?", l.threadId).length >= USER_MOST) throw new AppError("conflict", `${USER_MOST} messages wait in this chat already. Remove one first.`);
    const when = readWhen(l.when, this.now());
    const slot = this.first(when);
    db.prepare("INSERT INTO laters (id, thread_id, by, text, why, attachments_json, comments_json, repeat_json, until_json, next_at, day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(l.id, l.threadId, l.by, text, l.why?.trim() || null, JSON.stringify(l.attachments ?? []), JSON.stringify(l.comments ?? []), ...jsonOf(when), slot.at.toISOString(), slot.day, this.now().toISOString());
    this.tell();
    return this.view(l.id);
  }

  /** "/loop 10m look at the deploy" was sent: the task comes again by itself. Twice is fine. */
  loop(threadId: string, commandId: string, text: string): void {
    const loop = loopOf(text);
    if (loop?.minutes != null) this.add({ id: `loop:${commandId}`, threadId, by: "you", text: loop.task, when: { repeat: { kind: "every", n: loop.minutes, unit: "minutes" }, until: { kind: "times", n: LOOP_TIMES } } });
  }

  change(threadId: string, id: string, text: string, given: unknown): void {
    const row = this.mine(threadId, id);
    const said = text.trim();
    if (said === "" && row.attachments_json === "[]" && row.comments_json === "[]") throw new AppError("bad_request", "Write something, or remove the message.");
    const when = readWhen(given, this.now());
    const [repeat, until] = jsonOf(when);
    // Only the words or the end are new: its time stays.
    const same = repeat !== null && repeat === row.repeat_json && row.next_at !== null;
    const slot = same ? { at: new Date(row.next_at!), day: row.day } : this.first(when);
    this.deps.db.prepare("UPDATE laters SET text = ?, repeat_json = ?, until_json = ?, next_at = ?, day = ?, missed = 0, failed = 0 WHERE id = ?").run(said, repeat, until, slot.at.toISOString(), slot.day, id);
    const now = this.row(id)!;
    if (repeat !== null) this.endIfOver(now);
    this.tell();
  }

  /** Twice is fine. */
  remove(threadId: string, id: string): void {
    this.deps.db.prepare("DELETE FROM laters WHERE thread_id = ? AND id = ?").run(threadId, id);
    this.tell();
  }

  async sendNow(threadId: string, id: string): Promise<void> {
    const row = this.mine(threadId, id);
    if (this.isOpen(row)) throw new AppError("conflict", "It was sent already and is being answered, or waits for its turn.");
    await this.send(row);
  }

  // ---------- the clock ----------

  tick(): void {
    const now = this.now();
    const before = this.looked;
    this.looked = now.getTime();
    const zone = zoneNow();
    const moved = zone !== this.zone;
    if (moved) {
      this.zone = zone;
      forgetZone();
    }
    const away = before === null || now.getTime() - before > AWAY_MS;
    let told = false;
    for (let row of this.rows("next_at IS NOT NULL AND missed = 0")) {
      const repeat = repeatOf(row);
      if (repeat !== null && repeat.kind !== "every" && (moved || before === null)) {
        const at = timeOn(row.day!, repeat.at).toISOString();
        if (at !== row.next_at) row = this.move(row, { at: new Date(at), day: row.day });
      }
      // The clock was set back: it doesn't wait for what is far away now.
      if (repeat?.kind === "every" && Date.parse(row.next_at!) - now.getTime() > stepMs(repeat, this.deps.minuteMs) + 1000) row = this.move(row, nextSlot(repeat, now, null, this.deps.minuteMs));
      const late = now.getTime() - Date.parse(row.next_at!);
      if (late < 0) continue;
      told ||= !this.due.has(row.id);
      this.due.add(row.id);
      const archived = this.deps.store.getThread(row.thread_id)?.archivedAt !== null;
      const slept = away && (before === null || Date.parse(row.next_at!) > before);
      if (repeat === null && (archived || (slept && late > DAY_MS))) this.deps.db.prepare("UPDATE laters SET missed = 1 WHERE id = ?").run(row.id);
      // It doesn't make up for what it missed.
      else if (repeat !== null && (archived || (slept && late > LATE_MS))) this.goOn(row, repeat, now);
      else if (this.isFree(row)) void this.send(row).catch((err: unknown) => console.error(`the planned message ${row.id} could not be sent`, err));
    }
    if (told) this.tell();
  }

  /** It leaves this one out. */
  private goOn(row: Row, repeat: Repeat, now: Date): void {
    this.endIfOver(this.move(row, nextSlot(repeat, now, slotOf(row), this.deps.minuteMs)));
  }

  /** Nothing of the chat is being answered or in line, and nobody is asked something. */
  private isFree(row: Row): boolean {
    const { db, store, runs } = this.deps;
    if (this.isOpen(row) || [...this.sending].some((id) => this.row(id)?.thread_id === row.thread_id)) return false;
    if (store.getThread(row.thread_id)?.runState === "limited" || runs().asking(row.thread_id) !== null) return false;
    return db.prepare(`SELECT 1 FROM runs WHERE thread_id = ? AND (status IN (${ACTIVE}) OR (status = 'queued' AND queue_held = 0)) LIMIT 1`).get(row.thread_id) === undefined;
  }
  /** What it sent last has no answer yet, so there is never more than one of it. */
  private isOpen(row: Row): boolean {
    if (this.sending.has(row.id)) return true;
    const run = row.last_run === null ? null : this.deps.store.getRun(this.newest(row.last_run));
    return run !== null && (run.status === "queued" || (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status));
  }

  private async send(row: Row): Promise<void> {
    const { db, runs, limits } = this.deps;
    const repeat = repeatOf(row);
    if (repeat !== null) {
      if (limits.reached(row.thread_id)) return this.end(row, "has stopped: this chat reached its limit of time. Raise it under Limits, then set it again.", true);
    }
    this.sending.add(row.id);
    this.due.delete(row.id);
    try {
      const until = untilOf(row);
      const n = row.sent + 1;
      const later: LaterMark = { id: row.id, by: row.by, repeat, n, of: until?.kind === "times" ? until.n : null, why: row.why, setAt: row.created_at, before: row.last_run === null ? null : this.newest(row.last_run) };
      const attachments = JSON.parse(row.attachments_json) as Attachment[];
      // Once is enough for these.
      const comments = row.sent === 0 ? (JSON.parse(row.comments_json) as LineComment[]) : [];
      // The number is in the id: cut off right after this, the next start sends it no second time.
      const { runId } = await runs().dispatch({ commandId: `later:${row.id}:${n}`, threadId: row.thread_id, text: row.text, ...(attachments.length === 0 ? {} : { attachments }), ...(comments.length === 0 ? {} : { comments }), later, source: row.by === "you" ? "user" : "schedule" });
      if (repeat === null) db.prepare("DELETE FROM laters WHERE id = ?").run(row.id);
      else {
        const slot = nextSlot(repeat, this.now(), slotOf(row), this.deps.minuteMs);
        const last = (until!.kind === "times" && n >= until!.n) || (until!.kind === "day" && slot.at > endOf(until!.day));
        db.prepare("UPDATE laters SET sent = ?, last_run = ?, next_at = ?, day = ?, missed = 0 WHERE id = ?").run(n, runId, last ? null : slot.at.toISOString(), slot.day, row.id);
        db.prepare("INSERT OR IGNORE INTO later_runs (run_id, later_id) SELECT ?, id FROM laters WHERE id = ?").run(runId, row.id);
      }
    } finally {
      this.sending.delete(row.id);
      this.tell();
    }
  }

  /** An answer goes on or is over. */
  private heard(run: Run): void {
    const { db, store } = this.deps;
    try {
      if (run.continuationOfRunId !== null) db.prepare("INSERT OR IGNORE INTO later_runs (run_id, later_id) SELECT ?, later_id FROM later_runs WHERE run_id = ?").run(run.id, run.continuationOfRunId);
      if (!["completed", "failed", "interrupted", "cancelled"].includes(run.status)) return;
      const row = this.rows("id = (SELECT later_id FROM later_runs WHERE run_id = ?)", run.id)[0];
      if (row && this.newest(row.last_run!) === run.id && db.prepare("UPDATE later_runs SET over = 1 WHERE run_id = ? AND over = 0").run(run.id).changes > 0) {
        // It goes on by itself when the limit of Claude is over.
        const waits = run.status === "failed" && run.errorClass === "usage_limit";
        const failed = run.status === "completed" ? 0 : run.status === "failed" && !waits ? row.failed + 1 : row.failed;
        db.prepare("UPDATE laters SET failed = ? WHERE id = ?").run(failed, row.id);
        if (failed >= MOST_FAILED) this.end(row, `has stopped: it went wrong ${MOST_FAILED} times in a row. Look at the last answer, then set it again.`, true);
        else if (!waits) this.endIfOver(this.row(row.id)!);
        this.tell();
      }
      // The chat may be free for one that waits.
      if (this.rows("thread_id = ? AND next_at <= ? AND missed = 0", run.threadId, this.now().toISOString()).length > 0 && store.getThread(run.threadId)) this.tick();
    } catch (err) {
      // The app is closing, or the chat was deleted meanwhile. The next start looks again.
      if (db.isOpen) console.error("a planned message could not be followed", err);
    }
  }

  private endIfOver(row: Row): void {
    const until = untilOf(row)!;
    const answering = this.isOpen(row);
    if (answering) return;
    if (until.kind === "times" && row.sent >= until.n) this.end(row, `has ended: it was sent ${row.sent === 1 ? "once" : `${row.sent} times`}.`);
    else if (until.kind === "day" && (row.next_at === null || new Date(row.next_at) > endOf(until.day))) this.end(row, "has ended: its last day is over.");
  }

  private end(row: Row, how: string, tell = false): void {
    const { db, store } = this.deps;
    db.prepare("DELETE FROM laters WHERE id = ?").run(row.id);
    this.say(row.thread_id, `${row.id}:over`, `“${repeatText(repeatOf(row)!)}” ${how}`, tell);
    this.tell();
  }

  /** A line of the app in the chat. `tell` = also as a notice of the computer. */
  say(threadId: string, id: string, text: string, tell: boolean): void {
    const { db, store } = this.deps;
    if (!store.getThread(threadId)) return;
    const at = db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined;
    if (at) store.upsertItem({ id, threadId, runId: at.id, type: "notice", status: "completed", text, payload: { tell, beside: true } });
  }

  // ---------- what a woken agent is told ----------

  /** In front of the message. Null = it was not planned. */
  note(run: Run): string | null {
    const { store } = this.deps;
    const later = (store.getItem(run.userItemId)?.payload as { later?: LaterMark } | null)?.later;
    if (!later) return null;
    const now = this.now();
    const who = later.by === "you" ? "The user" : "You";
    const times = later.repeat === null ? "" : ` It repeats: ${repeatText(later.repeat).toLowerCase()}, this is number ${later.n}${later.of === null ? "" : ` of ${later.of}`}.`;
    const said = later.before === null ? null : this.said(later.before);
    return [
      `${APP_SAYS} it is ${clock(now)} on ${dayKey(now)}, and this message was planned for now. ${who} set it ${dayKey(new Date(later.setAt)) === dayKey(now) ? "today" : `on ${dayKey(new Date(later.setAt))}`} at ${clock(new Date(later.setAt))}${later.why === null ? "" : `, because: ${later.why}`}.${times} The user may not be here. Nothing more is allowed than before: what needs their OK waits in their Inbox.`,
      this.about(later.id) ?? "",
      said === null ? "" : `This is what you said the last time:\n${quote("last_time", said)}`,
      later.repeat === null && later.by === "you" ? "" : `When nothing is new since then, answer with one short line that begins with "Nothing new" and stop.${later.repeat !== null && later.by === "agent" ? " When what you waited for has happened, take the repeat out with the same tool and tell the user what came of it." : ""}`,
    ].filter(Boolean).join("\n");
  }
  private said(runId: string): string | null {
    const r = this.deps.db.prepare("SELECT text FROM items WHERE run_id = ? AND type = 'assistant_message' AND parent_item_id IS NULL AND text <> '' ORDER BY position DESC LIMIT 1").get(runId) as { text: string } | undefined;
    return r ? r.text.trim().slice(0, SAID) : null;
  }

  /** The agent wakes itself soon: what the user reads. One for certain days is no pause in its work. */
  waits(threadId: string): string | null {
    const at = this.rows("thread_id = ? AND by = 'agent' AND missed = 0 AND next_at IS NOT NULL ORDER BY next_at", threadId).find((r) => (repeatOf(r)?.kind ?? "every") === "every")?.next_at;
    if (!at) return null;
    return new Date(at) <= this.now() ? "Goes on as soon as the chat is free." : `Waits until ${whenText(new Date(at), this.now())}, as Claude planned.`;
  }
  /** How often it woke itself since the user last wrote. */
  wokenSince(threadId: string): number {
    return (this.deps.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE thread_id = ?1 AND source = 'schedule' AND ordinal > COALESCE((SELECT MAX(ordinal) FROM runs WHERE thread_id = ?1 AND source = 'user'), 0)").get(threadId) as { n: number }).n;
  }

  // ---------- small things ----------

  now(): Date {
    return this.deps.now?.() ?? new Date();
  }
  private first(when: When): Slot {
    return "at" in when ? { at: new Date(when.at), day: null } : nextSlot(when.repeat, this.now(), null, this.deps.minuteMs);
  }
  private move(row: Row, { at, day }: Slot): Row {
    this.due.delete(row.id);
    this.deps.db.prepare("UPDATE laters SET next_at = ?, day = ? WHERE id = ?").run(at.toISOString(), day, row.id);
    return { ...row, next_at: at.toISOString(), day };
  }
  /** Where an answer went on after a restart or a limit. */
  private newest(runId: string): string {
    return (this.deps.db.prepare("WITH RECURSIVE on_(id) AS (SELECT ? UNION SELECT r.id FROM runs r JOIN on_ ON r.continuation_of_run_id = on_.id) SELECT r.id FROM runs r JOIN on_ ON on_.id = r.id ORDER BY r.ordinal DESC LIMIT 1").get(runId) as { id: string } | undefined)?.id ?? runId;
  }
  private view(id: string): Later {
    const row = this.row(id)!;
    return this.list(row.thread_id).find((l) => l.id === id)!;
  }
  private rows(where: string, ...values: string[]): Row[] {
    return this.deps.db.prepare(`SELECT * FROM laters WHERE ${where}`).all(...values) as unknown as Row[];
  }
  private row(id: string): Row | null {
    return this.rows("id = ?", id)[0] ?? null;
  }
  private mine(threadId: string, id: string): Row {
    const row = this.row(id);
    if (row?.thread_id !== threadId) throw new AppError("conflict", "This message was sent already, or it was removed.");
    return row;
  }
  private removeOf(threadId: string): void {
    this.deps.db.prepare("DELETE FROM laters WHERE thread_id = ?").run(threadId);
  }
  private tell(): void {
    this.deps.changes.tell("later");
  }
}

const repeatOf = (r: Row): Repeat | null => (r.repeat_json === null ? null : (JSON.parse(r.repeat_json) as Repeat));
const untilOf = (r: Row): Until | null => (r.until_json === null ? null : (JSON.parse(r.until_json) as Until));
const slotOf = (r: Row): Slot => ({ at: new Date(r.next_at ?? 0), day: r.day });
const jsonOf = (w: When): [string | null, string | null] => ("at" in w ? [null, null] : [JSON.stringify(w.repeat), JSON.stringify(w.until)]);

/** Where this computer is now. */
function zoneNow(): string {
  try {
    return readlinkSync("/etc/localtime");
  } catch {
    return "";
  }
}
/** Node keeps the zone it was started in until this variable is touched. */
function forgetZone(): void {
  if (process.env.TZ !== undefined) return;
  process.env.TZ = "UTC";
  delete process.env.TZ;
}
