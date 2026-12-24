// Messages for later in a chat: sent once at a time, or again and again until an end. For both sides; only plain functions.
import { clock as shown, clockAt } from "./clock.ts";

/** `at` = "09:00", in the time of this computer. Days as in `Date.getDay()`. */
export type Repeat = { kind: "every"; n: number; unit: "minutes" | "hours" } | { kind: "days"; n: number; at: string } | { kind: "weekdays"; days: number[]; at: string };
/** What ends it. `day` = the last one, "2026-12-30". */
export type Until = { kind: "times"; n: number } | { kind: "day"; day: string };
export type When = { at: string } | { repeat: Repeat; until: Until };

export interface Later {
  id: string;
  threadId: string;
  by: "you" | "agent";
  text: string;
  why: string | null;
  repeat: Repeat | null;
  until: Until | null;
  /** Null: the last one was sent and is being answered. */
  nextAt: string | null;
  sent: number;
  files: number;
  /** `due` = it is time, and it waits for the chat to be free. `missed` = the app was off for too long, so the user decides. */
  state: "waiting" | "due" | "missed";
}

/** In the message it became. */
export interface LaterMark {
  id: string;
  by: Later["by"];
  repeat: Repeat | null;
  n: number;
  of: number | null;
  why: string | null;
  /** When it was set. */
  setAt: string;
  /** The answer before this one, of the same row. */
  before: string | null;
}

export interface LaterMethods {
  "later.list": { params: { threadId: string }; result: { rows: Later[] } };
  /** `comments` = ids, as in `thread.send`. */
  "later.add": { params: { commandId: string; threadId: string; text: string; attachments?: string[]; comments?: string[]; when: When }; result: Record<string, never> };
  "later.change": { params: { threadId: string; id: string; text: string; when: When }; result: Record<string, never> };
  "later.remove": { params: { threadId: string; id: string }; result: Record<string, never> };
  /** One that repeats goes on from now. */
  "later.now": { params: { threadId: string; id: string }; result: Record<string, never> };
}

export const MIN_MINUTES = 5;
export const AGENT_MOST = 3;
export const USER_MOST = 10;
export const MOST_TIMES = 500;
export const USUAL_TIMES = 10;

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n: number) => String(n).padStart(2, "0");
/** For a time field, and for an agent. What the user reads goes through `clock.ts`. */
export const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;
/** A day of this computer, "2026-12-22". */
export const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
/** That time on that day. One the clock leaves out in spring is an hour later; of two in autumn it is the first. */
export function timeOn(day: string, at: string): Date {
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  const [h, m] = at.split(":").map(Number) as [number, number];
  return new Date(y, mo - 1, d, h, m);
}
export function dayAfter(day: string, n = 1): string {
  const d = timeOn(day, "12:00");
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12));
}

/** "Every 30 minutes", "Every day at 09:00", "Monday to Friday at 09:00". */
export function repeatText(r: Repeat): string {
  if (r.kind === "every") return `Every ${r.n === 1 ? r.unit.slice(0, -1) : `${r.n} ${r.unit}`}`;
  if (r.kind === "days") return `Every ${r.n === 1 ? "day" : `${r.n} days`} at ${clockAt(r.at)}`;
  const days = [...new Set(r.days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const names = days.join() === "1,2,3,4,5" ? "Monday to Friday" : days.length === 7 ? "Every day" : days.map((d) => DAYS[d]).join(", ").replace(/, (?=[^,]*$)/, " and ");
  return `${days.length === 7 ? names : days.join() === "1,2,3,4,5" ? names : `Every ${names}`} at ${clockAt(r.at)}`;
}

/** "15:30", "tomorrow at 09:00", "Monday 28 December at 09:00". */
export function whenText(at: Date, now: Date): string {
  if (dayKey(at) === dayKey(now)) return shown(at);
  if (dayKey(at) === dayAfter(dayKey(now))) return `tomorrow at ${shown(at)}`;
  return `${dayText(dayKey(at), now)} at ${shown(at)}`;
}
export function dayText(day: string, now: Date): string {
  const d = timeOn(day, "12:00");
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).replace(",", "");
}

/** One line for what waits: "Every 30 minutes, next at 15:30, 3 of 10". */
export function laterLine(l: Later, now: Date): string {
  const next = l.nextAt === null ? null : new Date(l.nextAt);
  if (l.repeat === null) return l.state === "missed" ? `Not sent ${whenText(next!, now)}: Z7 Code was not running` : l.state === "due" ? "Goes as soon as the chat is free" : `Goes ${/^\d/.test(whenText(next!, now)) ? "at " : ""}${whenText(next!, now)}`;
  const u = l.until!;
  const far = u.kind === "times" ? `${l.sent} of ${u.n}` : `until ${dayText(u.day, now)}`;
  const when = next === null ? "this was the last one" : l.state === "due" ? "next as soon as the chat is free" : `next ${/^\d/.test(whenText(next, now)) ? "at " : ""}${whenText(next, now)}`;
  return `${repeatText(l.repeat)}, ${when}, ${far}`;
}

/** Said by a woken agent when there is nothing to tell; the chat folds these. */
export const isQuiet = (text: string | null | undefined): boolean => typeof text === "string" && text.length <= 300 && /^\W*nothing new\b/i.test(text.trim());

// ---------- programs that go on after the answer ----------

export interface ChatProgram {
  id: string;
  threadId: string;
  by: "you" | "agent";
  name: string;
  command: string;
  /** Below the chat's folder; "" = that itself. */
  folder: string;
  /** `over` = its time was up. `closed` = Z7 Code was closed. */
  state: "running" | "ended" | "failed" | "stopped" | "over" | "closed";
  startedAt: string;
  endedAt: string | null;
  /** Null: until the user stops it. */
  until: string | null;
  /** The last lines it wrote. */
  lines: string[];
  /** It wanted to open these on the computer, which is not let through: "Terminal". */
  held: string[];
  /** Claude goes on by itself then: "it is over", "it writes “ready”". */
  wakes: string[];
}
export interface ProgramMethods {
  "programs.list": { params: { threadId: string }; result: { rows: ChatProgram[] } };
  /** `minutes` null = until the user stops it. */
  "programs.start": { params: { commandId: string; threadId: string; name: string; command: string; folder: string; minutes: number | null }; result: Record<string, never> };
  "programs.stop": { params: { threadId: string; id: string }; result: Record<string, never> };
  /** The same again, once it is over. */
  "programs.again": { params: { threadId: string; id: string }; result: Record<string, never> };
  /** Counted from now. */
  "programs.longer": { params: { threadId: string; id: string; minutes: number | null }; result: Record<string, never> };
  /** Out of the list, once it is over. */
  "programs.forget": { params: { threadId: string; id: string }; result: Record<string, never> };
}
export const PROGRAMS_PER_CHAT = 3;
export const PROGRAMS_IN_ALL = 8;
export const PROGRAM_MINUTES = 60;
const STATE: Record<ChatProgram["state"], string> = { running: "runs", ended: "has finished", failed: "has failed", stopped: "was stopped", over: "was stopped: its time was up", closed: "was stopped: Z7 Code was closed" };
/** "runs since 15:30, at most until 16:30", after its name. */
export function programLine(p: ChatProgram, now: Date): string {
  const t = (at: string) => whenText(new Date(at), now);
  if (p.state === "running") return `runs since ${t(p.startedAt)}, ${p.until === null ? "until you stop it" : `at most until ${t(p.until)}`}`;
  return STATE[p.state];
}
