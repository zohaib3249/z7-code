import { dayAfter, dayKey, MIN_MINUTES, MOST_TIMES, type Repeat, timeOn, type Until, type When } from "../../../shared/later.ts";
import { AppError } from "../lib/errors.ts";

/** `day` = the day it is for, when it has a time of the day. A day is used once, whatever the clock is set to. */
export interface Slot {
  at: Date;
  day: string | null;
}

export const stepMs = (r: Extract<Repeat, { kind: "every" }>, minuteMs = 60_000) => r.n * (r.unit === "hours" ? 60 : 1) * minuteMs;

/** The next one after `now`. `before` = the one that was sent or left out last. */
export function nextSlot(r: Repeat, now: Date, before: Slot | null, minuteMs = 60_000): Slot {
  if (r.kind === "every") {
    const step = stepMs(r, minuteMs);
    const from = before === null || before.at > now ? now.getTime() : before.at.getTime();
    return { at: new Date(from + step * (Math.floor((now.getTime() - from) / step) + 1)), day: null };
  }
  const fits = (day: string) => timeOn(day, r.at) > now && (before?.day == null || day > before.day);
  if (r.kind === "days") {
    let day = before?.day == null ? dayKey(now) : dayAfter(before.day, r.n);
    while (!fits(day)) day = dayAfter(day, before?.day == null ? 1 : r.n);
    return { at: timeOn(day, r.at), day };
  }
  let day = before?.day != null && before.day > dayKey(now) ? before.day : dayKey(now);
  while (!fits(day) || !r.days.includes(timeOn(day, "12:00").getDay())) day = dayAfter(day);
  return { at: timeOn(day, r.at), day };
}

const bad = (message: string) => new AppError("bad_request", message);
const whole = (v: unknown, from: number, to: number): v is number => Number.isInteger(v) && (v as number) >= from && (v as number) <= to;
const isTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && dayKey(timeOn(v, "12:00")) === v;

/** What came from the page or an agent. The texts are for both. */
export function readWhen(given: unknown, now: Date): When {
  const { at, repeat, until } = (given ?? {}) as { at?: unknown; repeat?: unknown; until?: unknown };
  if (repeat === undefined) {
    const time = typeof at === "string" ? new Date(at) : new Date(NaN);
    if (Number.isNaN(time.getTime())) throw bad("Pick a day and a time.");
    if (time.getTime() < now.getTime() - 60_000) throw bad("This time is over. Pick a later one.");
    if (time.getTime() > now.getTime() + 366 * 24 * 60 * 60_000) throw bad("Pick a time within a year.");
    return { at: time.toISOString() };
  }
  const read = { repeat: readRepeat(repeat), until: readUntil(until, now) };
  if (read.until.kind === "day" && nextSlot(read.repeat, now, null).at > endOf(read.until.day)) throw bad("It would end before it is sent once. Pick a later last day.");
  return read;
}

function readRepeat(given: unknown): Repeat {
  const r = (given ?? {}) as Record<string, unknown>;
  if (r.kind === "every" && (r.unit === "minutes" || r.unit === "hours")) {
    if (!whole(r.n, 1, r.unit === "hours" ? 24 * 30 : 60 * 24 * 7)) throw bad("Write how often as a whole number, for example 30 minutes.");
    if (r.unit === "minutes" && r.n < MIN_MINUTES) throw bad(`The shortest is every ${MIN_MINUTES} minutes.`);
    return { kind: "every", n: r.n, unit: r.unit };
  }
  if ((r.kind === "days" || r.kind === "weekdays") && !isTime(r.at)) throw bad("Pick the time of day.");
  if (r.kind === "days") {
    if (!whole(r.n, 1, 90)) throw bad("Write every how many days, from 1 to 90.");
    return { kind: "days", n: r.n, at: r.at as string };
  }
  if (r.kind === "weekdays") {
    if (!Array.isArray(r.days) || r.days.length === 0 || !r.days.every((d) => whole(d, 0, 6))) throw bad("Pick at least one day of the week.");
    return { kind: "weekdays", days: [...new Set(r.days as number[])].sort(), at: r.at as string };
  }
  throw bad("Say how often it repeats.");
}

function readUntil(given: unknown, now: Date): Until {
  const u = (given ?? {}) as Record<string, unknown>;
  if (u.kind === "times" && whole(u.n, 1, MOST_TIMES)) return { kind: "times", n: u.n };
  if (u.kind === "times") throw bad(`Write after how many times it ends, from 1 to ${MOST_TIMES}.`);
  if (u.kind === "day") {
    if (!isDay(u.day) || u.day < dayKey(now)) throw bad("Pick the last day, today or later.");
    if (u.day > dayAfter(dayKey(now), 366)) throw bad("Pick a last day within a year.");
    return { kind: "day", day: u.day };
  }
  throw bad("It needs an end: a number of times or a last day.");
}

/** The last moment of a day. */
export const endOf = (day: string): Date => new Date(timeOn(dayAfter(day), "00:00").getTime() - 1);
