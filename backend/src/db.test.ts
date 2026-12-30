import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "./db.ts";
import { migrate, migrations } from "./db/migrations.ts";
import { tempHome } from "./test/tempHome.ts";

/** Some of them; every area adds its own. */
const TABLES = ["checkpoints", "command_receipts", "events", "items", "meta", "projects", "runs", "threads"];

function tables(db: ReturnType<typeof openDb>): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map((r) => r.name);
}

test("opening twice runs migrations once and keeps user_version at the list length", () => {
  const home = tempHome();
  try {
    const file = join(home.dir, "z7.db");
    const first = openDb(file);
    const createdAt = (first.prepare("SELECT value FROM meta WHERE key = 'created_at'").get() as { value: string }).value;
    first.close();

    const db = openDb(file);
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, migrations.length);
    assert.deepEqual(TABLES.filter((t) => !tables(db).includes(t)), []);
    // meta row written on first open is kept
    assert.equal((db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get() as { value: string }).value, createdAt);
    db.close();
  } finally {
    home.cleanup();
  }
});

test("pragmas are set on a file database", () => {
  const home = tempHome();
  try {
    const db = openDb(join(home.dir, "z7.db"));
    const one = (sql: string) => Object.values(db.prepare(sql).get() as object)[0];
    assert.equal(one("PRAGMA journal_mode"), "wal");
    assert.equal(one("PRAGMA busy_timeout"), 5000);
    assert.equal(one("PRAGMA foreign_keys"), 1);
    assert.equal(one("PRAGMA synchronous"), 1); // NORMAL
    db.close();
  } finally {
    home.cleanup();
  }
});

test("an old database with only the meta table is upgraded in place", () => {
  const home = tempHome();
  try {
    const file = join(home.dir, "z7.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    old.prepare("INSERT INTO meta VALUES ('created_at', 'before')").run();
    old.close();

    const db = openDb(file);
    assert.deepEqual(TABLES.filter((t) => !tables(db).includes(t)), []);
    assert.equal((db.prepare("SELECT value FROM meta WHERE key = 'created_at'").get() as { value: string }).value, "before");
    db.close();
  } finally {
    home.cleanup();
  }
});

test("a failing migration rolls back and leaves user_version unchanged", () => {
  const db = openDb(":memory:");
  const list = [...migrations, "CREATE TABLE extra (id TEXT); THIS IS NOT SQL;"];
  assert.throws(() => migrate(db, list));
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, migrations.length);
  assert.ok(!tables(db).includes("extra"));
  db.close();
});

test("a database newer than this build is refused", () => {
  const db = openDb(":memory:");
  db.exec(`PRAGMA user_version = ${migrations.length + 1}`);
  const orig = console.error;
  console.error = () => {};
  try {
    assert.throws(() => migrate(db), { message: "Your data was saved by a newer Z7 Code. Update the app, or use another data folder." });
  } finally {
    console.error = orig;
  }
  db.close();
});

test("what waited because of money ends when the limits on it go, and a percent that was reached is empty", () => {
  const at = migrations.findIndex((m) => String(m).includes("CREATE TABLE limit_last"));
  const db = new DatabaseSync(":memory:");
  migrate(db, migrations.slice(0, at));
  const now = "2026-12-23T10:00:00.000Z";
  db.exec(`
    PRAGMA foreign_keys = OFF;
    INSERT INTO items (id, thread_id, position, type, status, payload_json, created_at, updated_at) VALUES ('r:money', 't', 1, 'approval_request', 'pending', '{}', '${now}', '${now}'), ('i', 't', 2, 'approval_request', 'pending', '{}', '${now}', '${now}');
    INSERT INTO decisions (id, kind, key, title, details_json, status, created_at) VALUES ('m', 'limit', 'a', 'x', '{"what":"money"}', 'open', '${now}'), ('t', 'limit', 'b', 'x', '{"what":"time"}', 'open', '${now}');
    INSERT INTO laters (id, thread_id, by, text, attachments_json, comments_json, repeat_json, until_json, sent, created_at) VALUES ('l', 't', 'user', 'x', '[]', '[]', '{}', '{"kind":"dollars","n":2}', 3, '${now}'), ('k', 't', 'user', 'x', '[]', '[]', '{}', '{"kind":"times","n":5}', 3, '${now}');
    INSERT INTO settings (key, value_json, updated_at) VALUES ('dollarsPerChat', '5', ''), ('dollarsPerDay', '25', ''), ('stopAtFiveHours', '80', ''), ('stopAtWeek', '90', ''), ('minutesPerChat', '45', '');
    INSERT INTO limit_stops (id, why, mark, until, created_at) VALUES ('d', 'day', 25, NULL, '${now}'), ('f', 'five_hour', 80, NULL, '${now}'), ('y', 'you', NULL, NULL, '${now}');
    INSERT INTO limit_passes (stop_id, thread_id) VALUES ('d', 't'), ('f', 't');
  `);
  migrate(db);
  const all = (sql: string) => db.prepare(sql).all().map((r) => Object.values(r).join(" "));
  assert.deepEqual(all("SELECT key, value_json FROM settings ORDER BY key"), ["minutesPerChat 45", "stopAtWeek 90"]);
  assert.deepEqual(all("SELECT id FROM limit_stops ORDER BY id"), ["f", "y"]);
  assert.deepEqual(all("SELECT stop_id FROM limit_passes"), ["f"]);
  assert.deepEqual(all("SELECT why, mark, at FROM limit_last"), [`five_hour 80 ${now}`]);
  assert.deepEqual(all("SELECT id, status FROM items ORDER BY id"), ["i pending", "r:money cancelled"]);
  assert.deepEqual(all("SELECT id, status, answered_at IS NULL FROM decisions ORDER BY id"), ["m gone 0", "t open 1"]);
  assert.deepEqual(all("SELECT id, until_json FROM laters ORDER BY id"), ['k {"kind":"times","n":5}', 'l {"kind":"times","n":13}']);
  db.close();
});

test("agents from before they had names get one after their work, the same each time they went on", () => {
  const db = new DatabaseSync(":memory:");
  const at = migrations.findIndex((m) => typeof m !== "string");
  migrate(db, migrations.slice(0, at));
  db.exec("PRAGMA foreign_keys = OFF");
  const put = (id: number, payload: object) => db.prepare("INSERT INTO items (id, thread_id, run_id, position, type, status, payload_json, created_at, updated_at) VALUES (?, 't', 'r', ?, 'subagent', 'completed', ?, '', '')").run(String(id), id, JSON.stringify(payload));
  put(1, { agentId: "a", task: "Part refund keeps the sale going" });
  put(2, { agentId: "a", task: "Resume it" });
  put(3, { agentId: "b", who: "Silas", task: "Review part refund" });
  put(4, { agentId: "c", who: "Parcels", task: "Shows them" });
  put(5, { task: "" });
  migrate(db, migrations.slice(0, at + 1));
  const names = db.prepare("SELECT json_extract(payload_json, '$.who') AS who FROM items ORDER BY position").all().map((r) => r.who);
  assert.deepEqual(names, ["Part refund", "Part refund", "Part refund 2", "Parcels", null]);
  db.close();
});
