import { ordersOf } from "./orders.ts";
import { remembered } from "./remember.ts";

/** One query instead of one for each order, and the answer is kept for a minute. */
export function report(user: string) {
  return remembered(user, 60_000, async () => {
    const rows = (await ordersOf(user)).map(({ customer, date, total }) => ({ customer, date, total }));
    return { user, rows, total: rows.map((r) => r.total).reduce((a, b) => a + b) };
  });
}
