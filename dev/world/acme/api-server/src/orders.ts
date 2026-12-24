export interface Order {
  id: number;
  user: string;
  customer: string;
  date: string;
  total: number;
}

const ORDERS: Order[] = [
  { id: 1, user: "ann", customer: "Blue Door Bakery", date: "2026-12-14", total: 12_950 },
  { id: 2, user: "ann", customer: "Nordic Tools", date: "2026-12-15", total: 48_000 },
  { id: 3, user: "ben", customer: "Lena's Flowers", date: "2026-12-16", total: 7_425 },
];

/** Stands for a query on `shop.public.orders`. */
export async function ordersOf(user: string): Promise<Order[]> {
  return ORDERS.filter((o) => o.user === user);
}

export async function orderById(id: number): Promise<Order | undefined> {
  return ORDERS.find((o) => o.id === id);
}
