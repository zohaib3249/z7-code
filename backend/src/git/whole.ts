import type { DiffLine, FileDiff } from "../../../shared/work.ts";
import { AppError } from "../lib/errors.ts";
import { cutLine } from "./lines.ts";

/** A page with more lines than this gets slow. The editor takes them. */
export const WHOLE_LINES = 10_000;
export function mayBeWhole(lines: number): void {
  if (lines > WHOLE_LINES) throw new AppError("bad_request", `This file has ${lines.toLocaleString("en")} lines, too many to show all of them here. Only what changed is shown. To read all of it, open the file in Code.`);
}
const MOVED = () => new AppError("conflict", "The whole file could not be put together with its changes. Reload the page, then try again.");

/** The changes of a file with all lines between them, taken from the text of the new version. */
export function withAllLines(diff: FileDiff, text: string): FileDiff {
  if (diff.state !== "lines") return diff;
  if (diff.more > 0) throw MOVED();
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  mayBeWhole(all.length + diff.lines.filter((l) => l.kind === "del").length);
  const out: DiffLine[] = [];
  let [old, now] = [1, 1];
  const upTo = (end: number) => {
    for (; now < end; now++) {
      if (all[now - 1] === undefined) throw MOVED();
      out.push({ kind: "same", old: old++, now, text: cutLine(all[now - 1]!) });
    }
  };
  for (const [i, l] of diff.lines.entries()) {
    if (l.kind === "gap") {
      // Without lines around them, a change can stand right behind the gap.
      const next = diff.lines.slice(i + 1).find((x) => x.now !== null)?.now;
      if (next == null) throw MOVED();
      upTo(next);
      continue;
    }
    if (l.kind !== "del" && (l.now !== now || cutLine(all[now - 1] ?? "") !== l.text)) throw MOVED();
    out.push(l);
    if (l.kind !== "add") old++;
    if (l.kind !== "del") now++;
  }
  upTo(all.length + 1);
  return { state: "lines", lines: out, more: 0 };
}
