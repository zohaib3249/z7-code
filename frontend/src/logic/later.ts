import { clock as shown } from "../../../shared/clock.ts";
import { clock, dayAfter, dayKey, dayText, type Later, type LaterMark, type Repeat, repeatText, timeOn, type Until, USUAL_TIMES, type When, whenText } from "../../../shared/later.ts";

/** What is picked in the dialog. Fields that don't count at the moment keep what was in them. */
export interface LaterForm {
  again: boolean;
  day: string;
  time: string;
  unit: "minutes" | "hours" | "days" | "weekdays";
  n: number;
  at: string;
  days: number[];
  end: Until["kind"];
  times: number;
  lastDay: string;
}

export function startForm(again: boolean, now: Date): LaterForm {
  const soon = new Date(now.getTime() + 60 * 60_000);
  return { again, day: dayKey(soon), time: clock(soon), unit: "minutes", n: 30, at: "09:00", days: [1, 2, 3, 4, 5], end: "times", times: USUAL_TIMES, lastDay: dayAfter(dayKey(now), 7) };
}

export function formOf({ repeat, until, nextAt, state }: Later, now: Date): LaterForm {
  const form = startForm(repeat !== null, now);
  if (repeat === null) {
    const at = nextAt === null || state === "missed" ? null : new Date(nextAt);
    return at === null || at < now ? form : { ...form, day: dayKey(at), time: clock(at) };
  }
  const often = repeat.kind === "every" ? { unit: repeat.unit, n: repeat.n } : repeat.kind === "days" ? { unit: "days" as const, n: repeat.n, at: repeat.at } : { unit: "weekdays" as const, days: repeat.days, at: repeat.at };
  const end = until!.kind === "times" ? { times: until!.n } : { lastDay: until!.day };
  return { ...form, ...often, ...end, end: until!.kind };
}

/** Null = something is not filled in. */
export function whenOf(f: LaterForm): When | null {
  if (!f.again) return f.day === "" || f.time === "" ? null : { at: timeOn(f.day, f.time).toISOString() };
  const until: Until = f.end === "times" ? { kind: "times", n: f.times } : { kind: "day", day: f.lastDay };
  if (Number.isNaN("n" in until ? until.n : 0) || (until.kind === "day" && until.day === "")) return null;
  const repeat: Repeat = f.unit === "weekdays" ? { kind: "weekdays", days: f.days, at: f.at } : f.unit === "days" ? { kind: "days", n: f.n, at: f.at } : { kind: "every", n: f.n, unit: f.unit };
  if (("n" in repeat && Number.isNaN(repeat.n)) || ("at" in repeat && repeat.at === "") || ("days" in repeat && repeat.days.length === 0)) return null;
  return { repeat, until };
}

/** What will happen, in one sentence. */
export function saysWhen(when: When, now: Date): string {
  if ("at" in when) return `Goes to this chat ${on(whenText(new Date(when.at), now))}.`;
  const { repeat, until } = when;
  const end = until.kind === "times" ? (until.n === 1 ? "once" : `${until.n} times`) : `until ${dayText(until.day, now)}`;
  return `${repeatText(repeat)}, ${end}.${repeat.kind === "every" ? ` First at ${whenText(new Date(now.getTime() + repeat.n * (repeat.unit === "hours" ? 60 : 1) * 60_000), now)}.` : ""}`;
}
const on = (text: string) => (/^(\d|tomorrow)/.test(text) ? text.replace(/^(?=\d)/, "at ") : `on ${text}`);

/** The choices beside Send. */
export function soonChoices(now: Date): { text: string; at: string }[] {
  const morning = timeOn(dayAfter(dayKey(now)), "09:00");
  return [
    { text: "In 10 minutes", at: new Date(now.getTime() + 10 * 60_000).toISOString() },
    { text: "In 1 hour", at: new Date(now.getTime() + 60 * 60_000).toISOString() },
    { text: `Tomorrow morning at ${shown(morning)}`, at: morning.toISOString() },
  ];
}

/** "3 of 10", for a message that was sent by the clock. */
export const countText = ({ n, of, repeat }: LaterMark): string => (repeat === null ? "" : of === null ? `number ${n}` : `${n} of ${of}`);
