/** More than this a user can't earn in one day. */
export const DAILY_LIMIT = 500;

/** The day an award counts for, in UTC. */
export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function roomLeft(today: number): number {
  return Math.max(0, DAILY_LIMIT - today);
}
