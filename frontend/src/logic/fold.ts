import type { DiffLine } from "../../../shared/protocol.ts";

/** So many lines stay above and below a change. */
const AROUND = 3;
/** So many more come with one press on an arrow. */
export const STEP = 20;

/** Lines of the new file that were opened, by their numbers. */
export type Range = readonly [from: number, to: number];

/** What a gap leaves out, in lines of the new file. */
export interface Gap {
  from: number;
  to: number;
}

/** From all lines of a file: the changes with a few lines around them and what was opened. The lines themselves stay the same objects. */
export function folded<T extends DiffLine>(whole: readonly T[], opened: readonly Range[]): T[] {
  const near = new Uint8Array(whole.length);
  whole.forEach((l, i) => {
    if (l.kind !== "same") near.fill(1, Math.max(0, i - AROUND), i + AROUND + 1);
  });
  const out: T[] = [];
  for (const [i, l] of whole.entries()) {
    if (near[i] === 1 || opened.some(([from, to]) => l.now !== null && l.now >= from && l.now <= to)) out.push(l);
    else if (out.at(-1)?.kind !== "gap") out.push({ ...l, kind: "gap", old: null, now: null, text: "", ...("at" in l ? { at: -1, block: null } : {}) });
  }
  return out;
}

/** What the gap in this row leaves out. `last` = the number of the last line of the file; null = not known. Null = it can't be told. */
export function gapAt(shown: readonly DiffLine[], i: number, last: number | null): Gap | null {
  const from = (shown.slice(0, i).findLast((l) => l.now !== null)?.now ?? 0) + 1;
  const next = shown.slice(i + 1).find((l) => l.now !== null)?.now;
  const to = next != null ? next - 1 : last;
  return to === null || to < from ? null : { from, to };
}

export const gapWords = ({ from, to }: Gap): string => `${(to - from + 1).toLocaleString("en")} ${to === from ? "line" : "lines"} not changed`;

/** Both texts of a file, put together again from all its lines. */
export function bothTexts(whole: readonly DiffLine[]): { before: string; after: string } {
  const side = (not: DiffLine["kind"]) => whole.filter((l) => l.kind !== not).map((l) => `${l.text}\n`).join("");
  return { before: side("add"), after: side("del") };
}

/** Where a row stands after more or fewer rows are shown. -1 = it is not shown any more. */
export const sameRow = (was: readonly DiffLine[], now: readonly DiffLine[], i: number): number => {
  const l = was[i];
  return l === undefined || l.kind === "gap" ? -1 : now.findIndex((x) => x.kind === l.kind && x.old === l.old && x.now === l.now);
};
