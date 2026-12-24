import { orderById, ordersOf } from "./orders.ts";

export async function report(user: string) {
  const rows = [];
  for (const { id } of await ordersOf(user)) {
    const order = await orderById(id);
    if (order) rows.push({ customer: order.customer, date: order.date, total: order.total });
  }
  return { user, rows, total: rows.reduce((sum, r) => sum + r.total, 0) };
}
