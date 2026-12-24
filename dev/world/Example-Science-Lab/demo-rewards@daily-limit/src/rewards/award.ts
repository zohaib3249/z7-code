import { insertAward, pointsOn } from "../db/awards.ts";
import { dayOf, roomLeft } from "./limits.ts";

/** Gives a user points, up to the limit of the day. Answers with how many they got. */
export async function award(userId: string, reason: string, points: number, at = new Date()): Promise<number> {
  if (points <= 0) return 0;
  const day = dayOf(at);
  const today = await pointsOn(userId, day);
  const given = Math.min(points, roomLeft(today));
  if (given === 0) return 0;
  await insertAward({ userId, reason, points: given, at, day });
  return given;
}
