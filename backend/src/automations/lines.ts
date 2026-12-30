import type { DiffLine, FileDiff } from "../../../shared/work.ts";
import { linesOf } from "../git/snapshots.ts";
import { TOO_BIG } from "../github/pullQuery.ts";
import { isSecretPath } from "../tools/guards.ts";
import { type Patch, plainPath } from "./asks.ts";
import type { CodePlace, PullFile } from "./types.ts";

/** What is said about lines, with what stood there: enough to find them again after a push. */
export interface Marked {
  place: CodePlace;
  /** The lines themselves. */
  code: string;
  /** The line above and the one below. Null = the shown part ends there. */
  before: string | null;
  after: string | null;
}

const numberOn = (l: DiffLine, side: CodePlace["side"]) => (l.kind === "gap" ? null : side === "old" ? l.old : l.now);

/** The first and last row of a place. Null = GitHub would not take a comment there. */
function rowsOf(lines: readonly DiffLine[], { side, line, from }: CodePlace): [number, number] | null {
  const end = lines.findIndex((l) => numberOn(l, side) === line);
  const start = from === null ? end : lines.findIndex((l) => numberOn(l, from.side) === from.line);
  if (end < 0 || start < 0 || start > end || lines.slice(start, end).some((l) => l.kind === "gap")) return null;
  return [start, end];
}

export function markedAt(lines: readonly DiffLine[], place: CodePlace): Marked | null {
  const rows = rowsOf(lines, place);
  if (!rows) return null;
  const text = (i: number) => (lines[i] === undefined || lines[i].kind === "gap" ? null : lines[i].text);
  return { place, code: lines.slice(rows[0], rows[1] + 1).map((l) => l.text).join("\n"), before: text(rows[0] - 1), after: text(rows[1] + 1) };
}

/**
 * Where the same lines stand in newer changes. The lines must be the same and a neighbour too, and only one place may fit:
 * a comment is rather marked as lost than put on a wrong line.
 */
export function placeAgain(lines: readonly DiffLine[], { place, code, before, after }: Marked): CodePlace | null {
  const block = code.split("\n");
  const fits: { place: CodePlace; near: number }[] = [];
  for (let i = 0; i + block.length <= lines.length; i++) {
    const rows = lines.slice(i, i + block.length);
    if (rows.some((l, k) => l.kind === "gap" || l.text !== block[k])) continue;
    const line = numberOn(rows.at(-1)!, place.side);
    const from = place.from === null ? null : { side: place.from.side, line: numberOn(rows[0]!, place.from.side) };
    if (line === null || (from !== null && from.line === null)) continue;
    // A line that was taken away and one that is still there say different things.
    if (place.side === "old" && rows.at(-1)!.kind !== "del") continue;
    const found: CodePlace = { side: place.side, line, from: from as CodePlace["from"] };
    const now = markedAt(lines, found);
    if (now) fits.push({ place: found, near: Number(before !== null && now.before === before) + Number(after !== null && now.after === after) });
  }
  const alone = before === null && after === null && /\w/.test(code) && fits.length === 1;
  const both = fits.filter((f) => f.near === 2);
  const one = fits.filter((f) => f.near > 0);
  return (alone ? fits[0] : both.length === 1 ? both[0] : both.length === 0 && one.length === 1 && /\w/.test(code) ? one[0] : undefined)?.place ?? null;
}

const headOf = (p: Patch) => p.patch.split(/^@@ /m)[0]!;
export function diffOf(p: Patch, most?: number): FileDiff {
  if (isSecretPath(p.path)) return { state: "secret" };
  const head = headOf(p);
  if (/^(Binary files|GIT binary patch)/m.test(head)) return { state: "binary" };
  return head.includes(`\n${TOO_BIG}`) ? { state: "huge" } : linesOf(p.patch, most);
}

/** The file is deleted, so there is no text of it. */
export const isGone = (p: Patch): boolean => /^deleted file mode/m.test(headOf(p));

/** For the list: everything but its lines. */
export function fileOf(p: Patch): PullFile {
  const head = headOf(p);
  const was = /^rename from "?(.*?)"?$/m.exec(head)?.[1];
  const from = was === undefined ? null : plainPath(was);
  const { state } = diffOf(p);
  return {
    path: p.path,
    from,
    kind: /^new file mode/m.test(head) ? "new" : isGone(p) ? "deleted" : from !== null ? "moved" : "changed",
    plus: p.plus,
    minus: p.minus,
    state,
    rows: state === "lines" ? p.patch.split("\n").length - head.split("\n").length : 0,
  };
}
