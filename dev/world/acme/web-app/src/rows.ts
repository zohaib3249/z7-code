export interface Row {
  customer: string;
  date: string;
  /** In cents. */
  total: number;
}

export const SAMPLES: Row[] = [
  { customer: "Blue Door Bakery", date: "2026-12-14", total: 12_950 },
  { customer: "Nordic Tools", date: "2026-12-15", total: 48_000 },
  { customer: "Lena's Flowers", date: "2026-12-16", total: 7_425 },
  { customer: "Harbour, Boats & Co", date: "2026-12-18", total: 130_500 },
];
