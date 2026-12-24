import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What the app was called until December 2026. Chats, sign-ins and undo points from then go on working under it. */
export const OLD_NAME = "nodiens-agent";
export const OLD_DB = "nodiens.db";
export const OLD_REFS = "refs/nodiens";
export const OLD_RULES_FOLDER = "nodiens-skills";

/** The app's folder, when nobody said another one: the old one while there is no new one beside it. */
export function usualDataDir(home = homedir()): string {
  const [now, old] = [join(home, ".z7-code"), join(home, `.${OLD_NAME}`)];
  return !existsSync(now) && existsSync(join(old, OLD_DB)) ? old : now;
}

/** The file with the chats. One from before keeps its name: another program of ours could still have it open. */
export function dbFile(dataDir: string): string {
  const [now, old] = [join(dataDir, "z7.db"), join(dataDir, OLD_DB)];
  return !existsSync(now) && existsSync(old) ? old : now;
}
