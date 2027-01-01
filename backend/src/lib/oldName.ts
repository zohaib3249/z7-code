import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** What the app was called until December 2026. Chats, sign-ins and undo points from then go on working under it. */
export const OLD_NAME = "nodiens-agent";
export const OLD_DB = "nodiens.db";
export const OLD_REFS = "refs/nodiens";
export const OLD_RULES_FOLDER = "nodiens-skills";

/** The app's folder, when nobody said another one: the old one as long as it holds the chats and the new one does not yet. Electron may make the new folder for the window's own files before the backend looks — an empty `.z7-code` beside `.nodiens-agent/nodiens.db` does not count as a new home. */
export function usualDataDir(home = homedir()): string {
  const [now, old] = [join(home, ".z7-code"), join(home, `.${OLD_NAME}`)];
  const hasNewDb = existsSync(join(now, "z7.db")) || existsSync(join(now, OLD_DB));
  const hasOldDb = existsSync(join(old, OLD_DB));
  return !hasNewDb && hasOldDb ? old : now;
}

/** The file with the chats. One from before keeps its name: another program of ours could still have it open. */
export function dbFile(dataDir: string): string {
  const [now, old] = [join(dataDir, "z7.db"), join(dataDir, OLD_DB)];
  return !existsSync(now) && existsSync(old) ? old : now;
}
