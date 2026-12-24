import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError } from "./errors.ts";

let held: DatabaseSync | undefined;

/**
 * One Z7 Code per data folder, whether it is the Mac app or runs in a terminal, and whatever its port is. macOS
 * lets go of the file when the program ends, however it ends. One that is just closing gets `waitMs`.
 */
export function onlyOne(dataDir: string, waitMs = 4000): void {
  const db = new DatabaseSync(join(dataDir, "in-use.db"));
  try {
    db.exec(`PRAGMA busy_timeout = ${waitMs}; BEGIN EXCLUSIVE`);
  } catch (err) {
    db.close();
    if ((err as { errcode?: number }).errcode !== 5) throw err;
    throw new AppError("conflict", "Z7 Code is already running with these chats, as the Mac app or in a terminal. Only one can use them at a time. Quit the other one (in a terminal with Ctrl-C), then start again.");
  }
  // Kept, or it would be let go of.
  held = db;
}

/** For tests. */
export function letGo(): void {
  held?.close();
  held = undefined;
}
