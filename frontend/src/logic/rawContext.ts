import type { RawAsk, RawEntry, RawPart, RawShows } from "../../../shared/context.ts";

export const ROLES: Record<RawShows, string> = { all: "All", system: "System", user: "User", assistant: "Assistant", tool: "Tools" };

export const sameAsk = (a: RawAsk | undefined, b: RawAsk): boolean => a?.shows === b.shows && a.words === b.words;

/** What stands on the page of one stretch of talk: the newest page and the older ones that were asked for, or the same from its start on. */
export interface Loaded {
  ask: RawAsk;
  part: RawPart;
  entries: RawEntry[];
  left: number;
  fromStart: boolean;
}
export const opened = (part: RawPart, ask: RawAsk): Loaded => ({ ask, part, entries: part.entries, left: part.left, fromStart: false });

/** The newest page came again. What was loaded besides it stays where it is still true and nothing is missing between them. */
export function renewed(had: Loaded, part: RawPart, ask: RawAsk): Loaded {
  if (!sameAsk(ask, had.ask) || had.part.first !== part.first) return opened(part, ask);
  const talk = part.parts - part.head.length;
  if (had.fromStart) return talk < had.entries.length ? opened(part, ask) : { ...had, part, left: talk - had.entries.length };
  const more = had.entries.findIndex((e) => e.id === part.entries[0]?.id);
  return more <= 0 || more > part.left ? opened(part, ask) : { ask, part, entries: [...had.entries.slice(0, more), ...part.entries], left: part.left - more, fromStart: false };
}

/** Where the next page goes on. Null = nothing is there yet. */
export const edgeOf = (had: Loaded): string | null => (had.fromStart ? had.entries.at(-1) : had.entries[0])?.id ?? null;

/** `at` = where it was asked to go on. Another list stands there by now: it doesn't belong to that. */
export function added(had: Loaded, got: { entries: RawEntry[]; left: number }, ask: RawAsk, at: string | null): Loaded {
  if (!sameAsk(ask, had.ask) || edgeOf(had) !== at) return had;
  return { ...had, entries: had.fromStart ? [...had.entries, ...got.entries] : [...got.entries, ...had.entries], left: got.left };
}

export const sizeText = (letters: number): string => (letters === 1 ? "1 letter" : letters < 1_000 ? `${letters} letters` : letters < 1_000_000 ? `${(letters / 1_000).toFixed(letters < 10_000 ? 1 : 0)}k letters` : `${(letters / 1_000_000).toFixed(1)}M letters`);

/** Many small parts that belong together, under one line. */
export interface Group {
  name: string;
  entries: RawEntry[];
}

/** In the order the model gets them: instructions, tools, then what was said. What stands alone stays a line of its own. */
export function grouped(entries: readonly RawEntry[]): (RawEntry | Group)[] {
  const some = (start: string) => entries.filter((e) => e.id.startsWith(start));
  const rest = entries.filter((e) => !/^(began|prompt|app|tool):/.test(e.id));
  const out: (RawEntry | Group)[] = [];
  if (some("prompt:").length > 0) out.push({ name: "Claude Code’s own instructions", entries: some("prompt:") });
  out.push(...some("app:"));
  if (some("tool:").length > 0) out.push({ name: "Tools it can use", entries: some("tool:") });
  if (some("began:").length > 0) out.push({ name: "What it was told at the start", entries: some("began:") });
  for (let i = 0; i < rest.length; ) {
    let to = i;
    while (rest[to]?.role === "system") to++;
    if (to - i > 1) out.push({ name: "Notes put in along the way", entries: rest.slice(i, to) });
    else out.push(rest[i]!);
    i = to - i > 1 ? to : i + 1;
  }
  return out;
}
