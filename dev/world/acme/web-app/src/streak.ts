/** Good weeks in a row, counted from the newest. */
export function streak(weeks: boolean[]): number {
  const bad = weeks.indexOf(false);
  return bad === -1 ? weeks.length : bad;
}
