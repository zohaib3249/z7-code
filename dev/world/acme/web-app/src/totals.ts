import type { Row } from "./rows.ts";

/** The sum of all rows, in cents. */
export function total(rows: Row[]): number {
  return rows.reduce((sum, r) => sum + r.total, 0);
}

export function money(cents: number): string {
  return `€${(cents / 100).toLocaleString("en-IE", { minimumFractionDigits: 2 })}`;
}
