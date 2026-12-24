import type { Row } from "./rows.ts";
import { total } from "./totals.ts";

const cell = (text: string) => (text.includes(",") ? `"${text}"` : text);

/** The report as a file for Excel, with the sum as its last line. */
export function toCsv(rows: Row[]): string {
  const lines = rows.map((r) => [cell(r.customer), r.date, (r.total / 100).toFixed(2)].join(","));
  return ["Customer,Date,Total", ...lines, `Sum,,${(total(rows) / 100).toFixed(2)}`].join("\n");
}
