import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { DbEdit, DbTask } from "../../../shared/database.ts";
import { sqlite } from "./kinds/sqlite.ts";
import { type App, form, messageOf, newApp } from "./test/world.ts";

let app: App;
let file: string;
let ask: string;
let read: string;
before(async () => {
  app = newApp();
  file = join(app.home, "shop ü.db");
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, big INTEGER, exact REAL, photo BLOB, CHECK (length(name) > 0));
    CREATE TABLE pets (owner INTEGER REFERENCES people ON DELETE CASCADE, "the ""name""" TEXT, PRIMARY KEY (owner, "the ""name"""));
    CREATE TABLE loose (a, b);
    CREATE VIEW names AS SELECT name FROM people;
    INSERT INTO people VALUES (1, 'Ada', 9007199254740993, 0.1, x'00ff'), (2, 'Grace', NULL, 5, NULL);
    INSERT INTO pets VALUES (1, 'Rex');
    INSERT INTO loose VALUES (5, 'x');
    CREATE TRIGGER t AFTER INSERT ON pets BEGIN UPDATE people SET big = 1 WHERE id = new.owner; END;
  `);
  db.close();
  ask = (await app.dbs.save({ id: null, fields: form({ file }) })).id;
  read = (await app.dbs.save({ id: null, fields: form({ file, may: "read" }) })).id;
});
after(() => app.close());

test("values come exactly", async () => {
  assert.deepEqual(await app.rows(ask, "SELECT * FROM people ORDER BY id"), [["1", "Ada", "9007199254740993", "0.1", { bytes: 2 }], ["2", "Grace", null, "5.0", null]]);
});

test("read: nothing writes, also without our look at the text", async () => {
  const bytes = readFileSync(file);
  const copy = join(app.home, "copy.db");
  const tries = ["DELETE FROM people", "COMMIT; DELETE FROM people", "WITH a AS (SELECT 1) DELETE FROM people", `VACUUM INTO '${copy}'`, `ATTACH '${copy}' AS other`, `ATTACH '${copy}' AS other; CREATE TABLE other.t (a)`, "PRAGMA query_only = 0; DELETE FROM people", "PRAGMA writable_schema = 1", "PRAGMA user_version = 9", "PRAGMA journal_mode = DELETE", "CREATE TEMP TABLE t (a)", "SELECT load_extension('x')", "DROP TABLE people", "REINDEX", "SELECT 1; DELETE FROM people"];
  for (const sql of tries) {
    const run = await app.run(read, sql);
    assert.ok(run.state === "refused" || (run.state === "ended" && run.parts.some((p) => p.kind === "error")), sql);
  }
  const at = { host: "", port: 0, user: null, password: null, database: null, file, encrypt: "no" as const, serverName: "" };
  for (const onlyRead of [true, false]) {
    const session = await sqlite.connect({ ...at, onlyRead });
    await session.begin(true);
    for (const sql of tries.flatMap((t) => t.split("; ")).filter((s) => !s.startsWith("SELECT 1"))) await assert.rejects(session.run(sql), `${sql} ${onlyRead}`);
    await session.close();
  }
  assert.equal(existsSync(copy), false);
  assert.deepEqual(readFileSync(file), bytes);
});

test("ask: a change waits for its yes, reading does not", async () => {
  const asks = await app.run(ask, "UPDATE people SET big = 7");
  assert.equal(asks.state === "asks" && asks.checks[0]!.warning, "Changes every row of people: there is no WHERE.");
  assert.equal((await app.rows(ask, "SELECT count(*) FROM people WHERE big = 7"))[0]![0], "0");
  const done = await app.run(ask, "UPDATE people SET big = 7", { yes: asks.state === "asks" ? asks.token : "" });
  assert.equal(done.state === "ended" && done.parts[0]!.kind === "done" && done.parts[0]!.changed, 2);
  await app.sure(ask, "UPDATE people SET big = 9007199254740993 WHERE id = 1");
});

test("stop: a statement that never ends, and the tab goes on after it", async () => {
  const first = await app.dbs.runs.start({ id: ask, database: null, tab: "slow", sql: "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT count(*) FROM n", yes: null, limit: 5 });
  assert.equal(first.state, "running");
  // The app itself isn't held up.
  assert.deepEqual(await app.rows(ask, "SELECT 1", { tab: "beside" }), [["1"]]);
  await app.dbs.runs.stop(first.runId);
  const run = await app.dbs.runs.wait(first.runId);
  assert.equal(run.state === "ended" && run.stopped, true);
  const next = await app.run(ask, "SELECT 1", { tab: "slow" });
  assert.equal(next.state === "ended" && next.parts.length, 1);
  await app.sure(ask, "BEGIN; INSERT INTO loose VALUES (1, 'half')", { tab: "slow" });
  const second = await app.dbs.runs.start({ id: ask, database: null, tab: "slow", sql: "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT count(*) FROM n", yes: null, limit: 5 });
  await app.dbs.runs.stop(second.runId);
  assert.match(messageOf(await app.dbs.runs.wait(second.runId)), /Stopped\. The transaction that was open was undone/);
  assert.deepEqual(await app.rows(ask, "SELECT count(*) FROM loose"), [["1"]]);
});

test("a million rows: only what is shown is read; export takes all", async () => {
  const sql = "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 1000000) SELECT x, 'word' AS w FROM n";
  assert.equal((await app.rows(read, sql)).length, 500);
  const { rows, path } = await app.dbs.export({ id: read, database: null, sql, as: "csv" });
  assert.equal(rows, 1_000_000);
  assert.ok(statSync(path).size > 10_000_000);
});

test("grid: edits with a key; none without", async () => {
  const both = async (table: string, edits: DbEdit[]) => {
    const asks = await app.dbs.edit({ id: ask, database: null, schema: null, table, edits, yes: null });
    return app.dbs.edit({ id: ask, database: null, schema: null, table, edits, yes: asks.state === "asks" ? asks.token : "" });
  };
  assert.equal(messageOf(await both("pets", [{ do: "update", key: { owner: "1", 'the "name"': "Rex" }, set: { 'the "name"': "it's" } }, { do: "insert", set: { owner: "2", 'the "name"': "?" } }])).trim(), "");
  assert.deepEqual(await app.rows(ask, "SELECT * FROM pets ORDER BY owner"), [["1", "it's"], ["2", "?"]]);
  assert.match(messageOf(await both("people", [{ do: "update", key: { id: "1" }, set: { exact: "0.25", photo: "0x0102" } }, { do: "insert", set: { id: "3", name: "Ada" } }])), /there may be there only once|there already.*Nothing was changed/s);
  assert.deepEqual(await app.rows(ask, "SELECT exact FROM people WHERE id = 1"), [["0.1"]]);
  assert.equal((await both("people", [{ do: "update", key: { id: "1" }, set: { exact: "0.25", photo: "0x0102" } }])).state, "ended");
  assert.deepEqual(await app.rows(ask, "SELECT typeof(exact), hex(photo) FROM people WHERE id = 1"), [["real", "0102"]]);
  await assert.rejects(app.dbs.edit({ id: ask, database: null, schema: null, table: "loose", edits: [{ do: "delete", key: { a: "5" } }], yes: null }), /no key/);
  await assert.rejects(app.dbs.edit({ id: ask, database: null, schema: null, table: "names", edits: [{ do: "insert", set: { name: "x" } }], yes: null }), /not those of a view/);
  // A number in a column without a type is found by what is shown of it.
  assert.equal((await app.dbs.rows({ id: ask, database: null, schema: null, table: "loose", filters: [{ column: "a", is: "=", value: "5" }], sort: [], from: 0, limit: 5 })).rows.length, 1);
});

test("grid: what somebody else changed meanwhile stays; a stopped export leaves nothing", async () => {
  await app.sure(ask, "CREATE TABLE shared (id INTEGER PRIMARY KEY, a, b REAL, c BLOB); INSERT INTO shared VALUES (1, 5, 0.1, x'00')");
  const at = { id: ask, database: null, schema: null, table: "shared" };
  const both = async (edits: DbEdit[]) => {
    const asks = await app.dbs.edit({ ...at, edits, yes: null });
    return messageOf(await app.dbs.edit({ ...at, edits, yes: asks.state === "asks" ? asks.token : "" })).trim();
  };
  const was = { a: "5", b: "0.1", c: "0x00" };
  assert.match(await both([{ do: "update", key: { id: "1" }, set: { a: "7" }, was: { a: "6" } }]), /changed meanwhile/);
  assert.match(await both([{ do: "delete", key: { id: "1" }, was: { ...was, c: "0x01" } }]), /changed meanwhile.*Changed: c\./s);
  assert.equal(await both([{ do: "delete", key: { id: "1" }, was }]), "");

  const before = readdirSync(app.downloads).sort();
  const over = assert.rejects(app.dbs.export({ id: read, database: null, sql: "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n", as: "csv", exportId: "e" }), /Stopped\. No file was made/);
  await new Promise((r) => setTimeout(r, 700));
  await app.dbs.stopExport("e");
  await over;
  assert.deepEqual(readdirSync(app.downloads).sort(), before);
  await app.sure(ask, "DROP TABLE shared");
});

test("tree and manage", async () => {
  const table = await app.dbs.table({ id: ask, database: null, schema: null, name: "pets" });
  assert.deepEqual(table.columns.map((c) => [c.name, c.key, c.to?.table ?? null, c.to?.column ?? null]), [["owner", true, "people", "id"], ['the "name"', true, null, null]]);
  assert.equal(table.triggers.length, 1);
  assert.deepEqual((await app.dbs.table({ id: ask, database: null, schema: null, name: "people" })).rules.map((r) => r.kind).sort(), ["check", "primary", "unique"]);
  assert.deepEqual((await app.dbs.names({ id: ask, database: null })).tables.map((t) => t.name), ["loose", "names", "people", "pets"]);
  const manage = async (task: DbTask) => {
    const asks = await app.dbs.manage({ id: ask, database: null, task, yes: null });
    assert.equal(messageOf(await app.dbs.manage({ id: ask, database: null, task, yes: asks.state === "asks" ? asks.token : "" })).trim(), "", task.do);
  };
  await manage({ do: "table.create", schema: null, name: 'a "b"', columns: [{ name: "id", type: "INTEGER", nullable: false, default: null, key: true }] });
  await manage({ do: "column.add", schema: null, table: 'a "b"', name: "x", type: "TEXT", nullable: true, default: "'it''s'" });
  await manage({ do: "column.change", schema: null, table: 'a "b"', name: "x", to: "y;" });
  await manage({ do: "index.create", schema: null, table: 'a "b"', name: "i", columns: ["y;"], unique: false });
  await manage({ do: "index.drop", schema: null, table: 'a "b"', name: "i" });
  await manage({ do: "table.rename", schema: null, name: 'a "b"', to: "c" });
  await manage({ do: "table.drop", schema: null, name: "c" });
  await assert.rejects(app.dbs.manage({ id: ask, database: null, task: { do: "login.create", name: "x", password: "y", canLogin: true, makesDatabases: false, makesLogins: false, memberOf: [] }, yes: null }), /without logins/);
  await assert.rejects(app.dbs.logins({ id: ask }), /without logins/);
  assert.match((await app.dbs.explain({ id: ask, database: null, tab: "x", sql: "SELECT * FROM people WHERE id = 1" })).text, /SEARCH people/);
});

test("a file that is none, or not there, is not made into one", async () => {
  const text = join(app.home, "notes.db");
  writeFileSync(text, "just some notes, long enough to look at");
  assert.match((await app.dbs.connections.try(null, form({ file: text }))).message, /no SQLite database/);
  const none = join(app.home, "none.db");
  assert.match((await app.dbs.connections.try(null, form({ file: none }))).message, /no file/);
  assert.equal(existsSync(none), false);
  assert.deepEqual(app.dbs.files({ path: app.home, like: "sqlite" }).files.map((f) => f.name), ["notes.db", "shop ü.db"]);
});

test("a saved query has a name and what it is for; saving its text again keeps both", () => {
  const { dbs } = app;
  const one = dbs.keep({ id: null, name: " Big pets ", about: " Who has more than one.\nFor the vet. ", sql: "SELECT 1", connectionId: ask, database: null });
  assert.deepEqual([one.name, one.about], ["Big pets", "Who has more than one.\nFor the vet."]);
  dbs.keep({ id: one.id, name: "Big pets", sql: "SELECT 2", connectionId: ask, database: null });
  assert.deepEqual(dbs.saved().map((s) => [s.id, s.name, s.about, s.sql]), [[one.id, "Big pets", one.about, "SELECT 2"]]);
  dbs.keep({ ...dbs.saved()[0]!, name: "Pets", about: "" });
  assert.deepEqual(dbs.saved().map((s) => [s.name, s.about, s.sql]), [["Pets", "", "SELECT 2"]]);
  assert.throws(() => dbs.keep({ id: null, name: "Long", about: "x".repeat(2_001), sql: "SELECT 1", connectionId: null, database: null }), /description is too long/);
  dbs.forget(one.id);
  assert.deepEqual(dbs.saved(), []);
});

test("the history keeps the last 2,000", () => {
  const add = app.db.prepare("INSERT INTO db_past (sql, connection_id, at, ms, ok) VALUES (?, 'x', '', 1, 1)");
  for (let i = 0; i < 2_100; i += 1) add.run(`select ${i}`);
  return app.run(ask, "SELECT 'the newest'").then(() => {
    assert.equal((app.db.prepare("SELECT count(*) AS n FROM db_past").get() as { n: number }).n, 2_000);
    const pages = [app.dbs.past({ id: null, text: "" })];
    while (pages.at(-1)!.more) pages.push(app.dbs.past({ id: null, text: "", before: pages.at(-1)!.past.at(-1)!.id }));
    const all = pages.flatMap((p) => p.past);
    assert.deepEqual([pages.length, pages[0]!.past.length, all.length, new Set(all.map((p) => p.id)).size], [10, 200, 2_000, 2_000]);
    const long = `select '${"x".repeat(5_000)}'`;
    add.run(long);
    const [row] = app.dbs.past({ id: null, text: "" }).past;
    assert.deepEqual([row!.sql, row!.cut], [long.slice(0, 300), true]);
    assert.equal(app.dbs.pastSql(row!.id), long);
    assert.throws(() => app.dbs.pastSql("1"), /not in the list any more/);
    assert.equal(app.dbs.past({ id: ask, text: "NEWEST" }).past[0]!.sql, "SELECT 'the newest'");
  });
});
