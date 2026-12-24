/** Good weeks in a row, counted from the newest. A week without orders is skipped: it neither counts nor ends it. */
export function streak(weeks: (boolean | null)[]): number {
  const counted = weeks.filter((w) => w !== null);
  const bad = counted.indexOf(false);
  return bad === -1 ? counted.length : bad;
}
