// What was said in a meeting, and the part of it that goes along with a message. Both sides use it: the page shows how long the part is.

export interface MeetingLine {
  /** Seconds from its start. Null = the text has no times. */
  t: number | null;
  /** Null = nobody's words: notes about the meeting. */
  who: string | null;
  text: string;
}

export interface MeetingPart {
  /** Null = everybody. */
  people: string[] | null;
  /** Seconds. Null = from its start, or to its end. */
  from: number | null;
  to: number | null;
}

export const WHOLE: MeetingPart = { people: null, from: null, to: null };

/** 75 → "00:01:15". */
export const clock = (seconds: number): string => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60].map((n) => String(n).padStart(2, "0")).join(":");

/** "1:15", "00:01:15" or "75" minutes → seconds. Null = no time. */
export function seconds(typed: string): number | null {
  const parts = typed.trim().split(":");
  if (parts.length > 3 || parts.some((p) => !/^\d{1,3}$/.test(p)) || parts.slice(1).some((p) => Number(p) > 59)) return null;
  if (parts.length === 1) return Number(parts[0]) * 60;
  return parts.reduce((sum, p) => sum * 60 + Number(p), 0);
}

export const lineText = ({ t, who, text }: MeetingLine): string => `${t === null ? "" : `[${clock(t)}] `}${who === null ? "" : `${who}: `}${text}`;
export const linesText = (lines: readonly MeetingLine[]): string => lines.map(lineText).join("\n");

/** A line without a time belongs to the moment of the one before it. */
export function partOf(lines: readonly MeetingLine[], { people, from, to }: MeetingPart): MeetingLine[] {
  let now: number | null = null;
  return lines.filter((l) => {
    now = l.t ?? now;
    if (people !== null && (l.who === null || !people.includes(l.who))) return false;
    if (from !== null && (now ?? 0) < from) return false;
    return to === null || (now ?? 0) <= to;
  });
}

/** For its name: "Ann and Omar, 05:00 to 10:00". Null = all of it. */
export function partWords({ people, from, to }: MeetingPart): string | null {
  const who = people === null ? "" : people.length <= 3 ? people.join(", ") : `${people.slice(0, 2).join(", ")} and ${people.length - 2} more`;
  const short = (s: number) => clock(s).replace(/^00:/, "");
  const when = from === null && to === null ? "" : to === null ? `from ${short(from!)}` : from === null ? `until ${short(to)}` : `${short(from)} to ${short(to)}`;
  return [who, when].filter(Boolean).join(", ") || null;
}
