import type { RawAsk, RawEntry, RawPart, RawShows } from "../../../shared/context.ts";
import { AppError } from "../lib/errors.ts";

/** So many of a talk at once. */
export const PAGE = 100;
/** So much of each stands in a page; the rest comes when it is opened. */
const SHORT = 3_000;
const WORDS_MAX = 500;
const SHOWS: readonly RawShows[] = ["all", "system", "user", "assistant", "tool"];

export function askOf(params: unknown): RawAsk {
  const { shows = "all", words = "" } = (params ?? {}) as { shows?: unknown; words?: unknown };
  if (!SHOWS.includes(shows as RawShows) || typeof words !== "string") throw new AppError("bad_request", "The page sent something the server could not read. Reload the page and try again.");
  if (words.length > WORDS_MAX) throw new AppError("bad_request", "That is too long to look for. Use fewer words.");
  return { shows: shows as RawShows, words };
}

const wordsIn = (words: string) => words.toLowerCase().split(/\s+/).filter(Boolean);

/** Each word stands somewhere in all of it. A call and what came back belong together under "Tools". */
export function fits(e: Pick<RawEntry, "what" | "text"> & { role?: RawEntry["role"] }, { shows, words }: RawAsk): boolean {
  if (shows !== "all" && e.role !== shows && !(shows === "tool" && e.what.startsWith("Calls "))) return false;
  const all = wordsIn(words);
  if (all.length === 0) return true;
  const text = `${e.what}\n${e.text}`.toLowerCase();
  return all.every((w) => text.includes(w));
}

/** What stands at the beginning of a context and was never said. */
const HEAD = /^(?:(?:began:)?(?:prompt|app|tool):|told$)/;

function chosen(entries: readonly RawEntry[], ask: RawAsk): { head: RawEntry[]; talk: RawEntry[] } {
  const some = entries.filter((e) => fits(e, ask));
  const at = some.findIndex((e) => !HEAD.test(e.id));
  return at === -1 ? { head: some, talk: [] } : { head: some.slice(0, at), talk: some.slice(at) };
}

/** What a page shows of each: its beginning, and the place that was looked for when that is further down. */
function short(some: readonly RawEntry[], { words }: RawAsk): RawEntry[] {
  const all = wordsIn(words);
  return some.map((e) => {
    const out = e.text.length > SHORT ? { ...e, text: e.text.slice(0, SHORT) } : e;
    if (all.length === 0) return out;
    const text = e.text.toLowerCase();
    const places = all.map((w) => text.indexOf(w)).filter((i) => i >= 0);
    const at = Math.min(...places);
    if (places.length === 0 || at < 120) return out;
    return { ...out, found: `… ${e.text.slice(Math.max(0, at - 60), at + 160).replace(/\s+/g, " ").trim()} …` };
  });
}

export function partOf(entries: readonly RawEntry[], ask: RawAsk): RawPart {
  const { head, talk } = chosen(entries, ask);
  const times = talk.flatMap((e) => e.at ?? []);
  return {
    head: short(head, ask),
    entries: short(talk.slice(-PAGE), ask),
    left: Math.max(0, talk.length - PAGE),
    parts: head.length + talk.length,
    letters: [...head, ...talk].reduce((n, e) => n + e.letters, 0),
    first: talk[0]?.id ?? null,
    from: times[0] ?? null,
    to: times.at(-1) ?? null,
  };
}

export function moreOf(entries: readonly RawEntry[], ask: RawAsk, to: "older" | "newer", at: string | null): { entries: RawEntry[]; left: number } {
  const { talk } = chosen(entries, ask);
  const i = at === null ? (to === "older" ? talk.length : -1) : talk.findIndex((e) => e.id === at);
  if (i === -1 && at !== null) throw new AppError("not_found", "This chat changed meanwhile. Press Refresh to see how it is now.");
  if (to === "older") return { entries: short(talk.slice(Math.max(0, i - PAGE), i), ask), left: Math.max(0, i - PAGE) };
  return { entries: short(talk.slice(i + 1, i + 1 + PAGE), ask), left: Math.max(0, talk.length - i - 1 - PAGE) };
}
