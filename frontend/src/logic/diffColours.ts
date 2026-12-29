import type { DiffLine } from "../../../shared/protocol.ts";
import { languageOf, type Open, openBefore, type Token, tokensOf } from "./highlight.ts";

export interface Piece extends Token {
  /** This part of the line is what is different. */
  changed?: true;
}

/** The lines of a diff in the colours of their language, with the words that changed marked. One list for each line. */
export function coloured(lines: readonly DiffLine[], path: string): Piece[][] {
  const language = languageOf(path);
  const out: Piece[][] = lines.map(() => []);
  // Each side is a text of its own, and what lies between two pieces is not known.
  let from = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && lines[i]!.kind !== "gap") continue;
    for (const other of ["add", "del"] as const) {
      const its: number[] = [];
      for (let k = from; k < i; k++) if (lines[k]!.kind !== other) its.push(k);
      let open: Open = openBefore(its.map((k) => lines[k]!.text), language);
      for (const k of its) {
        const line = tokensOf(lines[k]!.text, language, open);
        open = line.open;
        out[k] = line.tokens;
      }
    }
    from = i + 1;
  }
  for (const [del, add] of pairs(lines)) {
    const parts = differs(lines[del]!.text, lines[add]!.text);
    if (!parts) continue;
    out[del] = marked(out[del]!, parts[0]);
    out[add] = marked(out[add]!, parts[1]);
  }
  return out;
}

/** Lines that came in place of others: the first for the first, and so on. */
function pairs(lines: readonly DiffLine[]): [del: number, add: number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind !== "del") {
      i++;
      continue;
    }
    let mid = i;
    while (lines[mid]?.kind === "del") mid++;
    let end = mid;
    while (lines[end]?.kind === "add") end++;
    if (mid - i === end - mid) for (let k = 0; k < mid - i; k++) out.push([i + k, mid + k]);
    i = end;
  }
  return out;
}

type Range = [from: number, to: number];
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_$]/u.test(c);
/** What is different between two lines, in whole words. Null = too much to be of help. */
export function differs(a: string, b: string): [Range, Range] | null {
  const short = Math.min(a.length, b.length);
  let start = 0;
  while (start < short && a[start] === b[start]) start++;
  let end = 0;
  while (end < short - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  while (start > 0 && isWord(a[start - 1]) && (isWord(a[start]) || isWord(b[start]))) start--;
  while (end > 0 && isWord(a[a.length - end]) && (isWord(a[a.length - end - 1]) || isWord(b[b.length - end - 1]))) end--;
  const same = a.slice(0, start).trim().length + a.slice(a.length - end).trim().length;
  if (a === b || same * 3 < Math.max(a.trim().length, b.trim().length)) return null;
  return [[start, a.length - end], [start, b.length - end]];
}

function marked(tokens: readonly Piece[], [from, to]: Range): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const t of tokens) {
    const [a, b] = [Math.max(0, Math.min(t.text.length, from - at)), Math.max(0, Math.min(t.text.length, to - at))];
    if (a > 0) out.push({ ...t, text: t.text.slice(0, a) });
    if (b > a) out.push({ ...t, text: t.text.slice(a, b), changed: true });
    if (b < t.text.length) out.push({ ...t, text: t.text.slice(Math.max(a, b)) });
    at += t.text.length;
  }
  return out;
}

/** What is left out between two pieces. */
export function gapText(lines: readonly DiffLine[], i: number): string {
  const next = lines[i + 1]?.now;
  const count = next == null ? 0 : next - 1 - (lines.slice(0, i).findLast((l) => l.now !== null)?.now ?? 0);
  return count > 0 ? `${count.toLocaleString("en")} ${count === 1 ? "line" : "lines"} not changed` : "⋯";
}

/** Where a line that is too long for the page goes on: a little further in than it began. In letters. */
export const hang = (text: string): number => Math.min(40, /^[ \t]*/.exec(text)![0].replaceAll("\t", "    ").length + 2);
