import { atText, untilText, type ClaudeWindow, type Hold, type LimitsView } from "../../../shared/limits.ts";
import type { Settings } from "../../../shared/protocol.ts";
import { clock } from "../../../shared/clock.ts";
import { dayAfter, dayKey, dayText } from "../../../shared/later.ts";

/** "$25", "$3.20" */
export const dollarText = (n: number): string => (n > 0 && n < 0.01 ? "under $0.01" : `$${n.toFixed(2).replace(/\.00$/, "")}`);

/** "2 days 4 h", "2 h 5 min", "5 min" */
export function longText(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60];
  const parts = d > 0 ? [`${d} ${d === 1 ? "day" : "days"}`, h > 0 && `${h} h`] : [h > 0 && `${h} h`, m > 0 && `${m} min`];
  return parts.filter(Boolean).join(" ");
}

export type Level = "ok" | "near" | "full";
/** How full a bar looks. Without a mark the end itself counts. */
export function level(used: number, end: number, near: number): Level {
  return used >= end ? "full" : used >= near ? "near" : "ok";
}

export type MarkKey = "stopAtFiveHours" | "stopAtWeek";
/** The user can set a mark on these two. */
export const markKey = (id: string): MarkKey | null => (id === "five_hour" ? "stopAtFiveHours" : id === "seven_day" ? "stopAtWeek" : null);

/** Shown whole, and never "100%" before it is full. */
export const percentText = (percent: number): string => `${percent >= 100 ? Math.round(percent) : Math.floor(percent)}%`;

/** "Starts again at 16:10, in 2 h 5 min." */
export function resetText(w: Pick<ClaudeWindow, "percent" | "resetsAt">, now: number, name = "Claude"): string {
  if (w.percent === null) return `It started again. The new number comes with the next answer from ${name}.`;
  if (w.resetsAt === null) return `${name} didn’t say when it starts again.`;
  return `Starts again ${atText(w.resetsAt, now)}, in ${longText(Date.parse(w.resetsAt) - now)}.`;
}

/** What Claude's numbers are worth. */
export function askedText(at: string | undefined, asking: boolean, now: number, name = "Claude"): string | null {
  if (at === undefined) return asking ? `Asking ${name} how much is used…` : null;
  const min = Math.floor((now - Date.parse(at)) / 60_000);
  return `${min < 1 ? `Read from ${name} just now.` : `Read from ${name} ${longText(min * 60_000)} ago.`}${asking ? " Asking again…" : ""}`;
}

/** What Claude said, with the two that can be set also while it said nothing yet. Empty = they can't work here. */
export function shownWindows({ windows, works }: Pick<LimitsView, "windows" | "works">): ClaudeWindow[] {
  if (!works) return [];
  const two = [["five_hour", "5-hour limit"], ["seven_day", "Weekly limit"]] as const;
  return [...two.map(([id, name]) => windows.find((w) => w.id === id) ?? { id, name, percent: null, resetsAt: null, at: "" }), ...windows.filter((w) => markKey(w.id) === null)];
}

/** "80", "80 %" or "80,5" as a number. NaN = the server says what is wrong with it. */
export const readMark = (typed: string): number => Number(typed.replace("%", "").trim().replace(",", ".") || Number.NaN);

/** Below the field: what will happen, or what did. */
export function markText(mark: number | null, last: { mark: number; at: string } | undefined, now: number): string {
  if (mark !== null) return `Stops all agents once at ${mark}%, then this is empty again.`;
  return last ? `Stopped at ${last.mark}% ${pastText(last.at, now)}. Set a new one if you want.` : "Stops all agents once at the percent you set, then this is empty again.";
}
/** "today at 4:10 pm", "yesterday at 16:10", "on Saturday 20 December at 16:10" */
function pastText(at: string, now: number): string {
  const [day, today] = [dayKey(new Date(at)), dayKey(new Date(now))];
  return `${day === today ? "today" : dayAfter(day) === today ? "yesterday" : `on ${dayText(day, new Date(now))}`} at ${clock(at)}`;
}

/** What a new percent does at once, when it stops everything. Null = it can be saved without asking. */
export function stopsNow(view: Pick<LimitsView, "windows">, patch: Partial<Pick<Settings, MarkKey>>): string | null {
  for (const w of view.windows) {
    const key = markKey(w.id);
    const mark = key && patch[key];
    if (mark && w.percent !== null && w.percent >= mark) return `${percentText(w.percent)} of Claude’s ${w.id === "five_hour" ? "5-hour" : "weekly"} limit is used already, so all agents stop right now.`;
  }
  return null;
}

/** When what is stopped goes on. */
export function goesOnText(hold: Hold, now: number): string {
  if (hold.waits) return "They go on when you say so.";
  return hold.until === null ? `They go on by themselves once ${hold.ends ?? "the limit is over"}.` : `They go on by themselves ${atText(hold.until, now)}.`;
}

/** What "Let them go on" risks. Null = nothing, so nobody has to be asked. */
export function letGoText(stops: readonly Hold[]): string | null {
  return stops.some((s) => s.why === "battery") ? "Everything that was stopped goes on where it was. The battery is low, so this computer may switch off while they work. What they do until then is kept." : null;
}

/** What a chat is doing while everything is stopped. */
export type Doing = "works" | "asks" | "still";
/** In a chat, after why it is stopped. */
export function heldText(hold: Hold, doing: Doing, now: number): string {
  const until = hold.waits ? "until you let it go on" : hold.until === null ? `until ${hold.ends ?? "the limit is over"}` : `until ${untilText(hold.until, now)}`;
  if (doing === "asks") return `Claude stops after your answer, ${until}.`;
  return doing === "works" ? `Claude stops after the step it is at, ${until}.` : `New messages here wait ${until}.`;
}

/** "Weekly limit" → "Week", "5-hour limit, Gemini" → "5 h, Gemini": beside the message box there is little room. */
export const shortName = (name: string): string => name.replace(/^(\d+)-hour limit/, "$1 h").replace(/^Weekly limit/, "Week").replace(/^Monthly limit/, "Month");
