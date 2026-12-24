import type { DbCell, DbKind, DbRows } from "../../../../shared/database.ts";
import { quoteName, quoteText } from "./sql.ts";

export interface Spot { row: number; col: number }
/** From where the marking began to where it is now. `more` = what was marked before with ⌘ held. */
export interface Marked { from: Spot; to: Spot; more?: Box[] }
export interface Box { top: number; bottom: number; left: number; right: number }

export const boxOf = ({ from, to }: Marked): Box => ({ top: Math.min(from.row, to.row), bottom: Math.max(from.row, to.row), left: Math.min(from.col, to.col), right: Math.max(from.col, to.col) });
export const inBox = (b: Box, row: number, col: number): boolean => row >= b.top && row <= b.bottom && col >= b.left && col <= b.right;

const sameBox = (a: Box, b: Box) => a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right;
export const boxesOf = (m: Marked): Box[] => [...(m.more ?? []), boxOf(m)];
export const isMarked = (boxes: readonly Box[], row: number, col: number): boolean => boxes.some((b) => inBox(b, row, col));
/** Marks one more place, or lets go of it when it was marked just so. */
export function alsoMark(now: Marked, from: Spot, to: Spot): Marked {
  const next = boxOf({ from, to });
  const rest = boxesOf(now).filter((b) => !sameBox(b, next));
  if (rest.length === boxesOf(now).length || rest.length === 0) return { from, to, ...(rest.length > 0 && { more: rest }) };
  const last = rest.at(-1)!;
  return { from: { row: last.top, col: last.left }, to: { row: last.bottom, col: last.right }, ...(rest.length > 1 && { more: rest.slice(0, -1) }) };
}
/** Which rows and columns have something marked. `whole` = all where they cross is. */
export function crossOf(boxes: readonly Box[]): { rows: number[]; cols: number[]; whole: boolean } {
  const rows = new Set<number>();
  const cols = new Set<number>();
  for (const b of boxes) {
    for (let r = b.top; r <= b.bottom; r++) rows.add(r);
    for (let c = b.left; c <= b.right; c++) cols.add(c);
  }
  const [r, c] = [[...rows].sort((a, b) => a - b), [...cols].sort((a, b) => a - b)];
  return { rows: r, cols: c, whole: boxes.length === 1 || r.every((row) => c.every((col) => isMarked(boxes, row, col))) };
}
export interface Sums { cells: number; numbers: number; sum: number; least: number; most: number }
/** Null when there is too much to add up while it is marked. */
export function sumsOf({ columns, rows }: Pick<DbRows, "columns" | "rows">, boxes: readonly Box[]): Sums | null {
  if (boxes.reduce((n, b) => n + (b.bottom - b.top + 1) * (b.right - b.left + 1), 0) > 300_000) return null;
  const out: Sums = { cells: 0, numbers: 0, sum: 0, least: Infinity, most: -Infinity };
  boxes.forEach((b, i) => {
    const seen = boxes.slice(0, i);
    for (let r = b.top; r <= b.bottom; r++)
      for (let c = b.left; c <= b.right; c++) {
        if (seen.length > 0 && isMarked(seen, r, c)) continue;
        out.cells++;
        const cell = rows[r]?.[c];
        if (!columns[c]?.numeric || typeof cell !== "string" || cell === "" || !Number.isFinite(Number(cell))) continue;
        const n = Number(cell);
        out.numbers++;
        out.sum += n;
        out.least = Math.min(out.least, n);
        out.most = Math.max(out.most, n);
      }
  });
  return out;
}
/** Cells with this text in them, row after row. */
export function hits({ rows }: Pick<DbRows, "rows">, text: string, most = 5_000): Spot[] {
  const find = text.trim().toLowerCase();
  const out: Spot[] = [];
  if (find === "") return out;
  for (let row = 0; row < rows.length; row++)
    for (let col = 0; col < rows[row]!.length; col++) {
      const cell = rows[row]![col]!;
      if (cell === null ? find === "null" : cellText(cell).toLowerCase().includes(find)) if (out.push({ row, col }) === most) return out;
    }
  return out;
}

/** Null when the key moves nothing. `page` = how many rows are seen at once. */
export function moved(now: Marked, key: string, { far, hold, rows, cols, page }: { far: boolean; hold: boolean; rows: number; cols: number; page: number }): Marked | null {
  let { row, col } = now.to;
  if (key === "ArrowUp") row = far ? 0 : row - 1;
  else if (key === "ArrowDown") row = far ? rows - 1 : row + 1;
  else if (key === "ArrowLeft") col = far ? 0 : col - 1;
  else if (key === "ArrowRight") col = far ? cols - 1 : col + 1;
  else if (key === "PageUp") row -= page;
  else if (key === "PageDown") row += page;
  else if (key === "Home") [row, col] = [far ? 0 : row, 0];
  else if (key === "End") [row, col] = [far ? rows - 1 : row, cols - 1];
  else return null;
  const to = { row: Math.max(0, Math.min(rows - 1, row)), col: Math.max(0, Math.min(cols - 1, col)) };
  return { from: hold ? now.from : to, to };
}

export const isWhole = (cell: DbCell | undefined): cell is string | null => cell === null || typeof cell === "string";
export const bytesText = (n: number): string => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} kB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`);
export const cellText = (cell: DbCell): string => (cell === null ? "" : typeof cell === "string" ? cell : "cut" in cell ? `${cell.cut}…` : `(${bytesText(cell.bytes)})`);
/** For one line of the grid. */
export const cellLine = (cell: DbCell): string => {
  const text = cellText(cell);
  return (text.length > 300 ? text.slice(0, 300) : text).replace(/\r?\n/g, " ↵ ").replaceAll("\t", " ");
};

export const COPY_AS = { tab: "Text", head: "Text with column names", csv: "CSV", json: "JSON", insert: "INSERT", markdown: "Markdown table", in: "List for IN (…)" } as const;
export type CopyAs = keyof typeof COPY_AS;

const csv = (text: string, sep: string) => (text.includes(sep) || /["\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
const isNumber = (text: string) => /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(text);

/** The marked cells as text. `cut` = some were too long to be here whole. */
export function copied(result: Pick<DbRows, "columns" | "rows">, box: Box | readonly Box[], as: CopyAs, to: { kind: DbKind; table: string }): { text: string; cut: boolean } {
  const boxes = "top" in box ? [box] : box;
  const cross = crossOf(boxes);
  const has = (r: number, c: number) => cross.whole || isMarked(boxes, cross.rows[r]!, cross.cols[c]!);
  const columns = cross.cols.map((c) => result.columns[c]!);
  // What isn't marked between marked cells stays empty.
  const rows = cross.rows.filter((r) => result.rows[r]).map((r, i) => cross.cols.map((c, n) => (has(i, n) ? (result.rows[r]![c] ?? null) : null)));
  const cut = rows.some((r) => r.some((c) => !isWhole(c)));
  const one = rows.length === 1 && columns.length === 1;
  const value = (c: DbCell, i: number) => (c === null ? "NULL" : isWhole(c) && columns[i]!.numeric && isNumber(c) ? c : quoteText(cellText(c), to.kind));
  if (as === "head") return { text: [columns.map((c) => csv(c.name, "\t")), ...rows.map((r) => r.map((c) => csv(cellText(c), "\t")))].map((r) => r.join("\t")).join("\n"), cut };
  if (as === "markdown") {
    const line = (r: string[]) => `| ${r.map((c) => c.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, "<br>")).join(" | ")} |`;
    return { text: [line(columns.map((c) => c.name)), `| ${columns.map((c) => (c.numeric ? "---:" : "---")).join(" | ")} |`, ...rows.map((r) => line(r.map(cellText)))].join("\n"), cut };
  }
  // NULL is never IN a list, so it is left out.
  if (as === "in") return { text: `(${[...new Set(rows.flatMap((r) => r.flatMap((c, i) => (c === null ? [] : [value(c, i)]))))].join(", ")})`, cut };
  if (as === "tab") return { text: one ? cellText(rows[0]![0]!) : rows.map((r) => r.map((c) => csv(cellText(c), "\t")).join("\t")).join("\n"), cut };
  // An empty text is written "", so it is not taken for NULL.
  if (as === "csv") return { text: [columns.map((c) => csv(c.name, ",")), ...rows.map((r) => r.map((c) => (c === "" ? '""' : csv(cellText(c), ","))))].map((r) => r.join(",")).join("\n"), cut };
  if (as === "json") {
    const plain = (cell: DbCell, c: DbRows["columns"][number]) => {
      if (!isWhole(cell)) return cellText(cell);
      if (cell === null) return null;
      // Numbers too long for JavaScript stay text, or their last digits would change.
      if (c.numeric && isNumber(cell) && String(Number(cell)) === cell) return Number(cell);
      if (/^bool/i.test(c.type) && /^(t|f|true|false)$/i.test(cell)) return /^t/i.test(cell);
      if (/^json/i.test(c.type)) {
        try {
          return JSON.parse(cell) as unknown;
        } catch {
          return cell;
        }
      }
      return cell;
    };
    return { text: JSON.stringify(rows.map((r, n) => Object.fromEntries(columns.flatMap((c, i) => (has(n, i) ? [[c.name, plain(r[i]!, c)]] : [])))), null, 2), cut };
  }
  const into = `INSERT INTO ${to.table} (${columns.map((c) => quoteName(c.name, to.kind)).join(", ")}) VALUES`;
  const values = rows.map((r) => `(${r.map(value).join(", ")})`);
  return { text: `${into}\n  ${values.join(",\n  ")};`, cut };
}

const LETTER = 7.3;
/** How wide each column starts: what is in the first rows, within bounds. */
export const widthsOf = ({ columns, rows }: Pick<DbRows, "columns" | "rows">, room = 0): number[] =>
  columns.map((c, i) => {
    let most = c.name.length + 1 + room / LETTER;
    for (const r of rows.slice(0, 60)) most = Math.max(most, r[i] === null ? 4 : cellLine(r[i] ?? null).length);
    return Math.round(Math.max(72, Math.min(columns.length === 1 ? 720 : 320, most * LETTER + 22)));
  });

/** Which of many are to be drawn. `ends` = where each one ends, growing. */
export function seen(ends: readonly number[], from: number, to: number): [first: number, last: number] {
  const find = (x: number) => {
    let [a, b] = [0, ends.length];
    while (a < b) {
      const m = (a + b) >> 1;
      if (ends[m]! <= x) a = m + 1;
      else b = m;
    }
    return a;
  };
  return [find(from), Math.min(ends.length - 1, find(to))];
}

/** JSON with a line for each part; null when it is none. */
export function readable(text: string): string | null {
  if (!/^\s*[[{]/.test(text) || text.length > 2_000_000) return null;
  try {
    // Big numbers would change on the way through JavaScript.
    if (/[^"\w.-]\d{16,}/.test(text)) return null;
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

/** "412 ms", "3.2 s", "2 min 5 s" */
export const timeText = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const NUMBER = new Intl.NumberFormat("en-US");
export const countText = (n: number, one: string, many = `${one}s`): string => `${NUMBER.format(n)} ${n === 1 ? one : many}`;
export const shortCount = (n: number): string => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`).replace(".0", "");
