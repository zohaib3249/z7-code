const PER_MINUTE = 60;
const seen = new Map<string, number[]>();

/** Counts the requests of the last minute, for each user. */
export function allowed(user: string, now: number): boolean {
  const last = (seen.get(user) ?? []).filter((at) => at > now - 60_000);
  last.push(now);
  seen.set(user, last);
  return last.length <= PER_MINUTE;
}
