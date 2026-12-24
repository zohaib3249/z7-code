export interface Award {
  userId: string;
  /** What it is for, like "daily_login". */
  reason: string;
  points: number;
  at: Date;
}
