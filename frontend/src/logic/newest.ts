import type { TimelineRow } from "./timeline.ts";

/** So many rows a chat is drawn with when it opens. */
export const FIRST_ROWS = 40;
/** So many more each time the user comes near the top. */
export const MORE_ROWS = 60;

/** Where the drawn part begins: its first row, and how many follow, for when that row became part of another one. */
export interface Start {
  key: string;
  count: number;
}

const has = (r: TimelineRow, id: string): boolean => r.key === id || ("item" in r && r.item.id === id) || ("id" in r && r.id === id) || ("steps" in r && r.steps.some((s) => s.item.id === id)) || ("rows" in r && r.rows.some((x) => has(x, id)));

/**
 * The first row to draw. A long chat has thousands of steps, and drawing all of them takes seconds on a phone each time it
 * is opened. What comes in above stays out until the user goes there, so nothing moves meanwhile. `target` = a message that has to be there.
 */
export function drawnFrom(rows: readonly TimelineRow[], start: Start | null, target: string | null): number {
  const known = start ? rows.findIndex((r) => r.key === start.key) : -1;
  const from = known >= 0 ? known : Math.max(0, rows.length - (start?.count ?? FIRST_ROWS));
  const at = target === null ? -1 : rows.findIndex((r) => has(r, target));
  return at < 0 ? from : Math.min(from, Math.max(0, at - 3));
}
