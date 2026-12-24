import type { DbCell, DbRows } from "../../../../shared/database.ts";

/** How the user put the columns. By key, so it still fits when a column comes or goes. */
export interface Layout { order: string[]; hidden: string[]; pinned: string[] }
export const AS_IS: Layout = { order: [], hidden: [], pinned: [] };

type Result = Pick<DbRows, "columns" | "rows">;
/** The name of each column; the second one with the same name gets a number. */
export function keysOf(columns: Result["columns"]): string[] {
  const seen = new Map<string, number>();
  return columns.map(({ name }) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name}\n${n}`;
  });
}

/** The places of the columns as they are shown: the pinned ones first. */
export function arrange(keys: readonly string[], { order, hidden, pinned }: Layout): { cols: number[]; pinned: number } {
  const known = order.filter((k) => keys.includes(k));
  // A new column stands behind the one it follows in the table.
  const all = [...known];
  keys.forEach((k, i) => {
    if (!known.includes(k)) all.splice(i === 0 ? 0 : all.indexOf(keys[i - 1]!) + 1, 0, k);
  });
  const seen = all.filter((k) => !hidden.includes(k));
  const first = seen.filter((k) => pinned.includes(k));
  return { cols: [...first, ...seen.filter((k) => !pinned.includes(k))].map((k) => keys.indexOf(k)), pinned: first.length };
}
export function project<R extends Result>(result: R, cols: readonly number[]): R {
  if (cols.length === result.columns.length && cols.every((c, i) => c === i)) return result;
  return { ...result, columns: cols.map((c) => result.columns[c]!), rows: result.rows.map((r) => cols.map((c) => r[c] ?? null)) };
}

/** Puts one column where another one is now, as they are seen. */
export function move(keys: readonly string[], layout: Layout, from: number, to: number): Layout {
  const { cols, pinned } = arrange(keys, layout);
  const seen = cols.map((c) => keys[c]!);
  const [one] = seen.splice(from, 1);
  if (one === undefined || to < 0 || to > seen.length) return layout;
  seen.splice(to, 0, one);
  // Among the pinned ones it is one of them, elsewhere it isn't.
  const inPinned = from < pinned ? to < pinned : to < pinned;
  const order = [...seen, ...keys.filter((k) => !seen.includes(k))];
  return { ...layout, order, pinned: inPinned ? [...new Set([...layout.pinned, one])] : layout.pinned.filter((k) => k !== one) };
}
export const pin = (layout: Layout, key: string): Layout => ({ ...layout, pinned: layout.pinned.includes(key) ? layout.pinned.filter((k) => k !== key) : [...layout.pinned, key] });
/** Null = the last one that is seen stays. */
export const hide = (keys: readonly string[], layout: Layout, key: string): Layout | null => (keys.filter((k) => !layout.hidden.includes(k)).length < 2 ? null : { ...layout, hidden: [...layout.hidden, key] });
export const isAsIs = (l: Layout): boolean => l.order.length + l.hidden.length + l.pinned.length === 0;

const text = (c: DbCell): string | null => (c === null ? null : typeof c === "string" ? c : "cut" in c ? c.cut : String(c.bytes));
/** Rows that were read, sorted here. NULL comes last. */
export function sorted(result: Result, sort: { col: number; down: boolean } | null, only: readonly { col: number; value: DbCell; not: boolean }[]): number[] {
  const rows = result.rows.flatMap((r, i) => (only.every(({ col, value, not }) => (text(r[col] ?? null) === text(value)) !== not) ? [i] : []));
  if (!sort) return rows;
  const { col, down } = sort;
  const numeric = result.columns[col]?.numeric;
  const by = new Intl.Collator(undefined, { numeric: false });
  return rows.sort((a, b) => {
    const [x, y] = [text(result.rows[a]![col] ?? null), text(result.rows[b]![col] ?? null)];
    if (x === null || y === null) return x === y ? a - b : x === null ? 1 : -1;
    const way = numeric ? Number(x) - Number(y) || by.compare(x, y) : by.compare(x, y);
    return way === 0 || Number.isNaN(way) ? a - b : down ? -way : way;
  });
}
