import type { DiffLine, LineComment } from "../../../shared/protocol.ts";

export const sideOf = (l: DiffLine): { side: LineComment["side"]; line: number } | null => (l.now !== null ? { side: "now", line: l.now } : l.old !== null ? { side: "old", line: l.old } : null);

/**
 * Which row each comment belongs to: lines move while Claude works, so the same text nearest to where it was wins.
 * The ones whose line is gone come under -1.
 */
export function placeComments(lines: readonly DiffLine[], comments: readonly LineComment[]): Map<number, LineComment[]> {
  const out = new Map<number, LineComment[]>();
  for (const c of comments) {
    let best = -1;
    let distance = Infinity;
    lines.forEach((l, i) => {
      const line = c.side === "now" ? l.now : l.old;
      if (line === null || l.text !== c.code || (c.side === "old" && l.kind !== "del")) return;
      if (Math.abs(line - c.line) < distance) [best, distance] = [i, Math.abs(line - c.line)];
    });
    out.set(best, [...(out.get(best) ?? []), c]);
  }
  return out;
}
