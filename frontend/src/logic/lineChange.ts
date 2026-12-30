/** A piece of a file that is different from the last commit. */
export interface LineChange {
  kind: "new" | "changed" | "deleted";
  /** The lines as they are now; for `deleted` the one it stood below, 0 = at the top. */
  from: number;
  to: number;
  /** The lines in the last commit; `oldTo` before `oldFrom` = there were none. */
  oldFrom: number;
  oldTo: number;
}

/** What to put where, as an editor takes it. */
export interface Put {
  from: [line: number, column: number];
  to: [line: number, column: number];
  text: string;
}

/** Puts back what stood there. `now` = all lines of the file, without their ends. */
export function undoOf({ kind, from, to }: Pick<LineChange, "kind" | "from" | "to">, old: readonly string[], now: readonly string[]): Put {
  const end = (line: number): [number, number] => [line, (now[line - 1] ?? "").length + 1];
  const text = old.join("\n");
  if (kind === "changed") return { from: [from, 1], to: end(to), text };
  if (kind === "deleted") return from === 0 ? { from: [1, 1], to: [1, 1], text: `${text}\n` } : { from: end(from), to: end(from), text: `\n${text}` };
  if (to < now.length) return { from: [from, 1], to: [to + 1, 1], text: "" };
  return from > 1 ? { from: end(from - 1), to: end(to), text: "" } : { from: [1, 1], to: end(to), text: "" };
}

/** The change a line belongs to, by its place in the list. -1 = none. */
export const changeAt = (changes: readonly LineChange[], line: number): number => changes.findIndex((c) => line >= c.from && line <= Math.max(c.to, c.from));
/** The next one from a line, or the one before it; from the last on to the first. */
export function changeFrom(changes: readonly LineChange[], line: number, step: 1 | -1): number {
  if (changes.length === 0) return -1;
  const found = step === 1 ? changes.findIndex((c) => c.from > line) : changes.findLastIndex((c) => Math.max(c.to, c.from) < line);
  return found >= 0 ? found : step === 1 ? 0 : changes.length - 1;
}
