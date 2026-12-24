import { createElement, Fragment, type ReactNode } from "react";

// How words and amounts stand in a table or a piece of code. The closed frame has a smaller one of these for tables of
// plain HTML: backend/src/artifacts/frame/tables.js.

/** "12", "€4.35", "~94.1 %", "1.8 d", "120 /month"; not "3 days left". */
export const isAmount = (text: string): boolean => /^[~≈<>≤≥+\-−–±]*\s*[€$£¥]?\s*[+\-−]?\d[\d.,\s]*(?:[a-z€$£¥%°]{1,3}|(?:\/|per )\w+)?$/i.test(text.trim());
export const isNothing = (text: string): boolean => /^[\s\-–—?]*$/.test(text);
/** A column of amounts stands on the right; an empty cell in it is no reason against it. */
export const areAmounts = (cells: readonly string[]): boolean => cells.some((c) => isAmount(c)) && cells.every((c) => isAmount(c) || isNothing(c));

const LONG = 18;
/** Where a path or a name may end a line: after / . _ : - and before a capital. */
const PLACES = /(?<=[\w)}\]][/._:-]+)(?=[\w({[*])|(?<=[a-z0-9])(?=[A-Z][a-z])/;
/** Lets long paths and names go on in the next line at a good place, and nowhere else. */
export function withBreaks(text: string): ReactNode {
  const pieces = text.split(/(\s+)/).map((word) => (word.length <= LONG ? [word] : word.split(PLACES)));
  if (pieces.every((p) => p.length === 1)) return text;
  return createElement(Fragment, null, ...pieces.flatMap((p) => p.flatMap((part, i) => (i === 0 ? [part] : [createElement("wbr"), part]))));
}

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}
const textOf = (n: Node): string => n.value ?? (n.children ?? []).map(textOf).join("");
/** Says what is in the cells of a table, so the style can give each column its place, and puts the table in a frame that scrolls. */
export const tables = () => (tree: Node) => walk(tree);
function walk(node: Node) {
  node.children?.forEach((child, i) => {
    if (child.tagName !== "table") return walk(child);
    mark(child);
    node.children![i] = { type: "element", tagName: "div", properties: { className: ["table-frame"] }, children: [child] };
  });
}
function mark(table: Node) {
  const rows = (table.children ?? []).flatMap((part) => (part.children ?? []).filter((r) => r.tagName === "tr").map((r) => ({ head: part.tagName === "thead", cells: (r.children ?? []).filter((c) => c.type === "element") })));
  const body = rows.filter((r) => !r.head);
  // A few short columns stand near each other, not at both ends of the page.
  if (!rows.some((r) => r.cells.some((c) => textOf(c).length > 28)) && (rows[0]?.cells.length ?? 0) < 5) table.properties = { ...table.properties, className: ["few"] };
  for (let i = 0; i < (rows[0]?.cells.length ?? 0); i++) {
    const number = i > 0 && areAmounts(body.map((r) => (r.cells[i] ? textOf(r.cells[i]) : "")));
    for (const { head, cells } of rows) {
      const cell = cells[i];
      if (!cell) continue;
      const { length } = textOf(cell);
      const name = number ? "number" : head ? (length > 18 ? "wraps" : null) : length > 60 ? "long" : length <= 16 ? "short" : null;
      if (name) cell.properties = { ...cell.properties, className: [name] };
    }
  }
}
