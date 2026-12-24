/** Round numbers from below `low` to above `high`, about `count` of them. */
export function ticks(low: number, high: number, count = 5): number[] {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return [0, 1];
  if (low === high) [low, high] = low === 0 ? [0, 1] : [Math.min(0, low), Math.max(0, high)];
  const raw = (high - low) / count;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= raw * 0.999)!;
  const from = Math.floor(low / step + 1e-9);
  const to = Math.ceil(high / step - 1e-9);
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
}
/** Which of `n` names under a chart are written when only `room` fit. */
export function shownNames(n: number, room: number): (i: number) => boolean {
  const every = Math.max(1, Math.ceil(n / Math.max(1, room)));
  return (i) => i % every === 0;
}
export const numberOf = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
/** Moves labels that stand on each other apart, each as near to its place as it can. Between `from` and `to`. */
export function spread(places: readonly number[], gap: number, from: number, to: number): number[] {
  const order = places.map((at, i) => ({ at, i })).sort((a, b) => a.at - b.at);
  let before = from - gap;
  for (const p of order) before = p.at = Math.max(p.at, before + gap);
  let after = to + gap;
  for (const p of order.reverse()) after = p.at = Math.min(p.at, after - gap);
  const out: number[] = [];
  for (const p of order) out[p.i] = p.at;
  return out;
}
