import { DatabaseSync } from "node:sqlite";
import { migrate } from "./db/migrations.ts";

/**
 * Open the app database (a file path, or ":memory:" in tests), set the pragmas, and run migrations.
 * Pragmas are set per connection and outside any transaction (`foreign_keys` is ignored inside one).
 */
export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  try {
    return ready(db);
  } catch (err) {
    // Another file may have to take its place.
    db.close();
    throw err;
  }
}

function ready(db: DatabaseSync): DatabaseSync {
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA synchronous = NORMAL");
  migrate(db);
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', ?)").run(
    new Date().toISOString(),
  );
  return db;
}
