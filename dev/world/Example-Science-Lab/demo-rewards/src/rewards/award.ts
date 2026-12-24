import { insertAward } from "../db/awards.ts";

/** Gives a user points. Answers with how many they got. */
export async function award(userId: string, reason: string, points: number, at = new Date()): Promise<number> {
  if (points <= 0) return 0;
  await insertAward({ userId, reason, points, at });
  return points;
}
