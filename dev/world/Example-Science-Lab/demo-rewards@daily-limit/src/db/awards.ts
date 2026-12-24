import type { Award } from "../types.ts";

/** Stands for the table `awards`. */
const awards: Award[] = [];

export async function insertAward(award: Award): Promise<void> {
  awards.push(award);
}

export async function pointsOf(userId: string): Promise<number> {
  return awards.filter((a) => a.userId === userId).reduce((sum, a) => sum + a.points, 0);
}

/** What a user got on one day. */
export async function pointsOn(userId: string, day: string): Promise<number> {
  return awards.filter((a) => a.userId === userId && a.day === day).reduce((sum, a) => sum + a.points, 0);
}
