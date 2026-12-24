export interface Award {
  userId: string;
  /** What it is for, like "daily_login". */
  reason: string;
  points: number;
  at: Date;
  /** Like 2026-12-22, in UTC. */
  day: string;
}
