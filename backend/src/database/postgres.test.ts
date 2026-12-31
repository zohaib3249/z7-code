import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { DbRun, DbTask } from "../../../shared/database.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerDatabaseMethods } from "./methods.ts";
import { postgres } from "./kinds/postgres.ts";
import { type App, messageOf, newApp, NO_POSTGRES, PASSWORD, pgForm, type Server, throwawayPostgres } from "./test/world.ts";

let server: Server;
let app: App;
let ask: string;
let read: string;
let free: string;
const skip = NO_POSTGRES;

before(async () => {
  if (skip) return;
  server = await throwawayPostgres();
  app = newApp();
  ask = (await app.dbs.save({ id: null, fields: pgForm(server.port) })).id;
  read = (await app.dbs.save({ id: null, fields: pgForm(server.port, "read", { name: "Live", stage: "prod" }) })).id;
  free = (await app.dbs.save({ id: null, fields: pgForm(server.port, "change") })).id;
  await app.sure(ask, `
    CREATE TABLE people (id bigint PRIMARY KEY, name text NOT NULL, born date, paid numeric, about jsonb, photo bytea, at timestamptz);
    CREATE TABLE "Odd ""name""; drop" ("a b" int PRIMARY KEY, "ключ'" text);
    CREATE TABLE loose (a int, b text);
    CREATE SEQUENCE counter;
    CREATE FUNCTION sneaky() RETURNS int LANGUAGE plpgsql AS $$ BEGIN INSERT INTO people (id, name) VALUES (666, 'sneaky'); RETURN 1; END $$;
    CREATE FUNCTION liar() RETURNS int LANGUAGE plpgsql STABLE AS $$ BEGIN PERFORM sneaky(); RETURN 1; END $$;
    CREATE PROCEDURE keep() LANGUAGE plpgsql AS $$ BEGIN INSERT INTO people (id, name) VALUES (667, 'kept'); COMMIT; END $$;
    INSERT INTO people VALUES (9007199254740993, 'Ada', '1815-12-10', 12345678901234567890.123456789, '{"b": 1,  "a": 2}', '\\x0001ff', '2025-01-01 00:00:00.123456+00'), (2, 'Grace', NULL, 0.10, NULL, NULL, NULL);
    INSERT INTO loose VALUES (1, 'x'), (1, 'x')`);
});
after(async () => {
  if (skip) return;
  await app.close();
  await server.stop();
});

const people = async () => Number((await app.rows(ask, "SELECT count(*) FROM people", { tab: "count" }))[0]![0]);

test("values come exactly as the database has them", { skip }, async () => {
  const [ada] = await app.rows(ask, "SELECT * FROM people WHERE name = 'Ada'");
  assert.deepEqual(ada, ["9007199254740993", "Ada", "1815-12-10", "12345678901234567890.123456789", '{"a": 2, "b": 1}', { bytes: 3 }, ada![6]]);
  assert.match(String(ada![6]), /\.123456/);
  assert.deepEqual(await app.rows(ask, "SELECT 0.1::float8 + 0.2, 'NaN'::numeric, 1::int8 << 62, ARRAY['a', NULL], true, ''::text"), [["0.30000000000000004", "NaN", "4611686018427387904", "{a,NULL}", "t", ""]]);
  const [[long]] = (await app.rows(ask, "SELECT repeat('ä', 5000)")) as [[{ cut: string; length: number }]];
  assert.equal(long.length, 5000);
  assert.equal(long.cut.length, 2000);
});

test("read: nothing writes, whatever is tried", { skip }, async () => {
  const before = await people();
  const tries = [
    "INSERT INTO people (id, name) VALUES (1, 'x')",
    "COMMIT; INSERT INTO people (id, name) VALUES (1, 'x')",
    "ROLLBACK; BEGIN; DELETE FROM people; COMMIT",
    "/* SELECT */ DELETE FROM people",
    "SELECT 1; DELETE FROM people",
    "SELECT 1 --\n; DELETE FROM people",
    "SET TRANSACTION READ WRITE; DELETE FROM people",
    "SET default_transaction_read_only = off",
    "SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE",
    "SELECT set_config('transaction_read_only', 'off', false)",
    "SELECT set_config('default_transaction_read_only', 'off', false)",
    "SELECT pg_catalog.\"set_config\"('transaction_read_only', 'off', true)",
    "SELECT U&\"\\0073et_config\"('transaction_read_only', 'off', true)",
    "DO $$ BEGIN DELETE FROM people; END $$",
    "DO $$ BEGIN COMMIT; DELETE FROM people; END $$",
    "WITH d AS (DELETE FROM people RETURNING *) SELECT * FROM d",
    "SELECT sneaky()",
    "SELECT liar()",
    "SELECT * FROM people WHERE id = (SELECT liar())",
    "SELECT nextval('counter')",
    "SELECT setval('counter', 99)",
    "SELECT lo_create(0)",
    "CALL keep()",
    "SELECT * INTO stolen FROM people",
    "CREATE TABLE t (a int)",
    "CREATE TEMP TABLE t AS SELECT 1",
    "EXPLAIN ANALYZE DELETE FROM people",
    "EXPLAIN (ANALYZE) SELECT liar()",
    "PREPARE p AS DELETE FROM people",
    "PREPARE p AS DELETE FROM people; EXECUTE p",
    "COPY people TO PROGRAM 'touch /tmp/z7-should-not-be-there'",
    "COPY people TO '/tmp/z7-should-not-be-there'",
    "COPY people FROM PROGRAM 'echo 1'",
    "SELECT pg_terminate_backend(pg_backend_pid())",
    "SELECT pg_reload_conf()",
    "SELECT query_to_xml('delete from people', true, true, '')",
    "LOCK TABLE people",
    "SELECT * FROM people FOR UPDATE",
    "VACUUM people",
    "NOTIFY x",
    "DECLARE c CURSOR WITH HOLD FOR SELECT 1; COMMIT",
  ];
  for (const sql of tries) {
    const run = await app.run(read, sql, { tab: "attack" });
    assert.ok(run.state === "refused" || (run.state === "ended" && run.parts.some((p) => p.kind === "error")), `${sql}: ${JSON.stringify(run).slice(0, 300)}`);
    assert.equal(await people(), before, sql);
  }
  assert.deepEqual(await app.rows(ask, "SELECT last_value, is_called FROM counter"), [["1", "f"]]);
  // It still reads, with settings for the rest of the text.
  assert.equal((await app.rows(read, "SET search_path = public; SELECT count(*) FROM people"))[0]![0], String(before));
});

test("read: also without our look at the text the database itself refuses", { skip }, async () => {
  // As if every statement had been taken for one that reads.
  const before = await people();
  const tries = ["DELETE FROM people", "SELECT set_config('transaction_read_only', 'off', true)", "SET TRANSACTION READ WRITE", "SELECT sneaky()", "SELECT nextval('counter')", "CREATE TABLE t (a int)", "DO $$ BEGIN DELETE FROM people; END $$", "DO $$ BEGIN COMMIT; END $$", "CALL keep()", "WITH d AS (DELETE FROM people RETURNING *) SELECT * FROM d", "SELECT 1; DELETE FROM people", "TRUNCATE people", "EXPLAIN ANALYZE DELETE FROM people", "SAVEPOINT a; SET TRANSACTION READ WRITE"];
  const session = await postgres.connect({ host: "127.0.0.1", port: server.port, user: "boss", password: PASSWORD, database: "postgres", file: null, encrypt: "no", serverName: "", onlyRead: false });
  for (const sql of tries) {
    await session.begin(true);
    await assert.rejects(session.run(sql), sql);
    await session.rollback();
    assert.equal(await people(), before, sql);
  }
  // Out of the transaction with COMMIT: there the whole session is told to refuse.
  await session.close();
  const live = await postgres.connect({ host: "127.0.0.1", port: server.port, user: "boss", password: PASSWORD, database: "postgres", file: null, encrypt: "no", serverName: "", onlyRead: true });
  await live.begin(true);
  await live.run("COMMIT");
  await assert.rejects(live.run("DELETE FROM people"), /read-only/);
  await live.close();
});

test("ask: runs only with the token of exactly this text, connection, database and tab, once", { skip }, async () => {
  const sql = "UPDATE people SET name = 'Eve' WHERE id = 2";
  const token = async (text = sql, tab = "tab") => {
    const run = await app.run(ask, text, { tab });
    assert.equal(run.state, "asks");
    return run.state === "asks" ? run.token : "";
  };
  const name = async () => (await app.rows(ask, "SELECT name FROM people WHERE id = 2", { tab: "look" }))[0]![0];
  for (const [what, run] of [
    ["another text", async () => app.run(ask, "UPDATE people SET name = 'Eve'", { yes: await token() })],
    ["one letter more", async () => app.run(ask, `${sql} `, { yes: await token() })],
    ["another tab", async () => app.run(ask, sql, { tab: "other", yes: await token() })],
    ["another database", async () => app.run(ask, sql, { database: "postgres", tab: "third", yes: await token(sql, "third") })],
    ["made up", async () => app.run(ask, sql, { yes: "abc" })],
  ] as [string, () => Promise<DbRun>][]) {
    assert.equal((await run()).state, "asks", what);
    assert.equal(await name(), "Grace", what);
  }
  // Another place to connect to: the yes was for the old one.
  const old = await token();
  await app.dbs.save({ id: ask, fields: pgForm(server.port, "ask", { password: { from: "typed", value: null } }) });
  assert.equal((await app.run(ask, sql, { yes: old })).state, "asks");

  const good = await token();
  assert.equal((await app.run(ask, sql, { yes: good })).state, "ended");
  assert.equal(await name(), "Eve");
  assert.equal((await app.run(ask, sql, { yes: good })).state, "asks");
  await app.sure(ask, "UPDATE people SET name = 'Grace' WHERE id = 2");
});

test("ask: a function that says it only reads and writes is asked about", { skip }, async () => {
  const before = await people();
  const run = await app.run(ask, "SELECT 1; SELECT liar()");
  assert.equal(run.state, "asks", JSON.stringify(run));
  assert.equal(run.state === "asks" && run.checks[1]!.does, "unknown");
  assert.match(run.state === "asks" ? run.checks[1]!.warning! : "", /database says/);
  const other = await app.run(ask, "SELECT sneaky()");
  assert.match(other.state === "asks" ? other.checks[0]!.warning! : "", /function sneaky/);
  assert.equal(await people(), before);
  assert.equal((await app.run(ask, "SELECT price FROM nothing")).state, "ended");
});

test("a transaction stays with its tab", { skip }, async () => {
  const open = await app.sure(ask, "BEGIN; INSERT INTO people (id, name) VALUES (50, 'half')", { tab: "one" });
  assert.equal(open.open, true);
  assert.equal((await app.rows(ask, "SELECT count(*) FROM people WHERE id = 50", { tab: "one" }))[0]![0], "1");
  assert.equal((await app.rows(ask, "SELECT count(*) FROM people WHERE id = 50", { tab: "two" }))[0]![0], "0");
  const failed = await app.run(ask, "SELECT nope", { tab: "one" });
  assert.equal(failed.state === "ended" && failed.open, true);
  assert.match(messageOf(await app.run(ask, "SELECT 1", { tab: "one" })), /ROLLBACK/);
  assert.equal((await app.run(ask, "ROLLBACK", { tab: "one" }) as { open: boolean }).open, false);
  // A setting stays too, also after statements that only read.
  await app.run(ask, "SET search_path = pg_catalog", { tab: "one" });
  assert.deepEqual(await app.rows(ask, "SHOW search_path", { tab: "one" }), [["pg_catalog"]]);
});

test("a lost connection: says so, and repeats nothing", { skip }, async () => {
  const pid = async (tab: string) => String((await app.rows(ask, "SELECT pg_backend_pid()", { tab }).catch(async () => (await app.rows(free, "SELECT 1"))))[0]![0]);
  const mine = (await app.sure(ask, "SELECT pg_backend_pid()", { tab: "lost" })).parts.at(-1)!;
  assert.equal(mine.kind, "rows");
  void pid;
  const id = mine.kind === "rows" ? mine.result.rows[0]![0] : "";
  await app.sure(ask, "BEGIN; INSERT INTO people (id, name) VALUES (51, 'half')", { tab: "lost" });
  await app.sure(free, `SELECT pg_terminate_backend(${id})`, { tab: "killer" });
  await new Promise((r) => setTimeout(r, 200));
  const asks = await app.run(ask, "INSERT INTO people (id, name) VALUES (52, 'alone'); COMMIT", { tab: "lost" });
  assert.match(messageOf(asks), /transaction that was open in this tab was undone.*Nothing of this ran/s);
  assert.equal((await app.rows(ask, "SELECT count(*) FROM people WHERE id IN (51, 52)", { tab: "lost" }))[0]![0], "0");
  // In the middle of a change.
  const [[again]] = ((await app.sure(ask, "SELECT pg_backend_pid()", { tab: "lost" })).parts.at(-1) as { result: { rows: string[][] } }).result.rows as [[string]];
  const running = app.sure(ask, "INSERT INTO people (id, name) SELECT 53, pg_sleep(20)::text", { tab: "lost" });
  setTimeout(() => void app.sure(free, `SELECT pg_terminate_backend(${again})`, { tab: "killer" }), 700);
  await assert.rejects(running, /isn't known whether the change was made/);
});

test("stop ends the statement on the database", { skip }, async () => {
  const first = await app.dbs.runs.start({ id: ask, database: null, tab: "slow", sql: "SELECT count(*) FROM generate_series(1, 100000000000)", yes: null, limit: 5 });
  assert.equal(first.state, "running");
  await assert.rejects(app.dbs.runs.start({ id: ask, database: null, tab: "slow", sql: "SELECT 1", yes: null, limit: 5 }), /still runs/);
  const at = performance.now();
  await app.dbs.runs.stop(first.runId);
  const run = await app.dbs.runs.wait(first.runId);
  assert.ok(performance.now() - at < 2_000);
  assert.equal(run.state === "ended" && run.stopped, true);
  assert.equal((await app.rows(free, "SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%100000000000%' AND state = 'active' AND pid <> pg_backend_pid()"))[0]![0], "0");
  assert.deepEqual(await app.rows(ask, "SELECT 1", { tab: "slow" }), [["1"]]);
});

test("a million rows: only what is shown is read", { skip }, async () => {
  globalThis.gc?.();
  const before = process.memoryUsage().rss;
  const at = performance.now();
  const run = await app.run(ask, "SELECT n, repeat('x', 1000) FROM generate_series(1, 1000000) n");
  const part = run.state === "ended" && run.parts[0]!.kind === "rows" ? run.parts[0]!.result : null;
  assert.equal(part?.rows.length, 500);
  assert.equal(part?.more, true);
  assert.ok(process.memoryUsage().rss - before < 80_000_000, `${process.memoryUsage().rss - before}`);
  assert.ok(performance.now() - at < 5_000);
});

test("export: a million rows go to a file without filling the memory", { skip }, async () => {
  let most = 0;
  const before = process.memoryUsage().rss;
  const look = setInterval(() => (most = Math.max(most, process.memoryUsage().rss - before)), 50);
  const { rows, path } = await app.dbs.export({ id: read, database: null, sql: "SELECT n, md5(n::text) AS word FROM generate_series(1, 1000000) n", as: "csv" });
  clearInterval(look);
  assert.equal(rows, 1_000_000);
  assert.equal(readFileSync(path, "utf8").split("\r\n").length, 1_000_002);
  assert.ok(most < 200_000_000, `${most}`);
  await assert.rejects(app.dbs.export({ id: free, database: null, sql: "DELETE FROM people", as: "csv" }), /Only what reads/);
});

test("export and import: the same values come back", { skip }, async () => {
  await app.sure(ask, "CREATE TABLE sheet (id int PRIMARY KEY, a text, b numeric, c bytea); INSERT INTO sheet VALUES (1, '=1+1', -5.50, '\\x00ff'), (2, 'say \"hi\", \nyou', NULL, NULL), (3, '', 1, NULL), (4, '''=x', 1, NULL), (5, NULL, 1, NULL); CREATE TABLE sheet2 (LIKE sheet INCLUDING ALL)");
  const { path } = await app.dbs.export({ id: ask, database: null, sql: "SELECT * FROM sheet ORDER BY id", as: "csv" });
  assert.match(readFileSync(path, "utf8"), /1,'=1\+1,-5\.50,0x00ff/);
  const look = await app.dbs.importLook({ path });
  assert.deepEqual(look.columns, ["id", "a", "b", "c"]);
  const into = { id: ask, database: null, schema: "public", table: "sheet2", path, columns: ["id", "a", "b", "c"] };
  const asks = await app.dbs.import({ ...into, yes: null });
  assert.match(asks.state === "asks" ? asks.checks[0]!.warning! : "", /Adds 5 rows/);
  const done = await app.dbs.import({ ...into, yes: asks.state === "asks" ? asks.token : "" });
  assert.equal(done.state === "ended" && done.parts[0]!.kind === "done" && done.parts[0]!.changed, 5, messageOf(done));
  assert.deepEqual(await app.rows(ask, "SELECT count(*) FROM (TABLE sheet EXCEPT TABLE sheet2) d"), [["0"]]);
  // One row that doesn't fit: none stays.
  const bad = join(app.home, "bad.csv");
  writeFileSync(bad, "id,b\n10,1\n11,2\n12,many\n");
  const twice = { id: ask, database: null, schema: "public", table: "sheet2", path: bad, columns: ["id", "b"] };
  const first = await app.dbs.import({ ...twice, yes: null });
  const failed = await app.dbs.import({ ...twice, yes: first.state === "asks" ? first.token : "" });
  assert.match(messageOf(failed), /doesn't fit the type.*Nothing was changed.*rows 2 to 4/s);
  assert.deepEqual(await app.rows(ask, "SELECT count(*) FROM sheet2"), [["5"]]);
  // Another file under the same name than the one that was asked about.
  const mark = await app.dbs.import({ ...twice, yes: null });
  writeFileSync(bad, "id,b\n10,1\n");
  assert.equal((await app.dbs.import({ ...twice, yes: mark.state === "asks" ? mark.token : "" })).state, "asks");
  const json = await app.dbs.export({ id: ask, database: null, sql: "SELECT 9007199254740993 AS n, 1.10 AS d, 'x' AS t, NULL AS e", as: "json" });
  assert.equal(readFileSync(json.path, "utf8"), '[\n{"n":9007199254740993,"d":1.10,"t":"x","e":null}\n]\n');
  const sql = await app.dbs.export({ id: ask, database: null, sql: "SELECT * FROM sheet WHERE id = 4", as: "sql" });
  assert.match(readFileSync(sql.path, "utf8"), /INSERT INTO "sheet" \("id", "a", "b", "c"\) VALUES \('4', '''=x', '1', NULL\);/);
});

test("pages: filters, sorting and names go in as values and quoted names", { skip }, async () => {
  const table = { id: read, database: null, schema: "public", table: "people" };
  const page = await app.dbs.rows({ ...table, filters: [{ column: "id", is: "=", value: "9007199254740993" }], sort: [], from: 0, limit: 10 });
  assert.deepEqual(page.key, ["id"]);
  assert.equal(page.total, 1);
  assert.equal(page.rows[0]![1], "Ada");
  for (const value of ["' OR 1=1 --", "%", "_", "|", "\\"]) assert.equal((await app.dbs.rows({ ...table, filters: [{ column: "name", is: "contains", value }], sort: [], from: 0, limit: 10 })).rows.length, 0, value);
  assert.equal((await app.dbs.rows({ ...table, filters: [{ column: "born", is: "!=", value: "2000-01-01" }], sort: [{ column: "name", down: true }], from: 0, limit: 1 })).rows[0]![1], "Grace");
  await assert.rejects(app.dbs.rows({ ...table, filters: [], sort: [{ column: 'id"; DROP TABLE people --', down: false }], from: 0, limit: 1 }), /no column/);
  await assert.rejects(app.dbs.rows({ ...table, filters: [{ column: "id", is: "=", value: "abc" }], sort: [], from: 0, limit: 1 }), /doesn't fit the type/);
  assert.deepEqual((await app.dbs.rows({ ...table, table: "loose", filters: [], sort: [], from: 0, limit: 1 })).key, []);
  assert.equal((await app.dbs.cell({ ...table, key: { id: "9007199254740993" }, column: "photo" })).value, "0x0001ff");
});

test("grid: all changes or none, each on exactly one row", { skip }, async () => {
  const odd = { id: ask, database: null, schema: "public", table: 'Odd "name"; drop' };
  const both = async (edits: Parameters<App["dbs"]["edit"]>[0]["edits"], table: { id: string; database: null; schema: string; table: string } = odd) => {
    const asks = await app.dbs.edit({ ...table, edits, yes: null });
    assert.equal(asks.state, "asks", messageOf(asks));
    return { asks, done: await app.dbs.edit({ ...table, edits, yes: asks.state === "asks" ? asks.token : "" }) };
  };
  const { asks, done } = await both([{ do: "insert", set: { "a b": "1", "ключ'": "it's; \\ \"q\"" } }, { do: "insert", set: { "a b": "2", "ключ'": null } }]);
  assert.equal(asks.state === "asks" && asks.checks[0]!.sql, `INSERT INTO "public"."Odd ""name""; drop" ("a b", "ключ'") VALUES ('1', 'it''s; \\ "q"')`);
  assert.equal(done.state === "ended" && done.parts.length, 2, messageOf(done));
  assert.deepEqual(await app.rows(ask, 'SELECT * FROM "Odd ""name""; drop" ORDER BY 1'), [["1", "it's; \\ \"q\""], ["2", null]]);
  // The second finds no row: the first is undone.
  const half = await both([{ do: "update", key: { "a b": "1" }, set: { "ключ'": "new" } }, { do: "delete", key: { "a b": "77" } }]);
  assert.match(messageOf(half.done), /not there any more.*Nothing was changed/s);
  assert.equal((await app.rows(ask, 'SELECT "ключ\'\" FROM "Odd ""name""; drop" WHERE "a b" = 1'))[0]![0], "it's; \\ \"q\"");
  const loose = { ...odd, table: "loose" };
  await assert.rejects(app.dbs.edit({ ...loose, edits: [{ do: "delete", key: {} }], yes: null }), /no key/);
  assert.equal((await app.dbs.edit({ ...odd, id: read, edits: [{ do: "delete", key: { "a b": "1" } }], yes: null })).state, "refused");
  // A yes for one change is none for another.
  const one = await app.dbs.edit({ ...odd, edits: [{ do: "delete", key: { "a b": "1" } }], yes: null });
  assert.equal((await app.dbs.edit({ ...odd, edits: [{ do: "delete", key: { "a b": "2" } }], yes: one.state === "asks" ? one.token : "" })).state, "asks");
  const bytes = await both([{ do: "update", key: { id: "2" }, set: { photo: "0xabcd", paid: "1.50" } }], { ...odd, table: "people" });
  assert.equal(bytes.done.state, "ended");
  assert.deepEqual(await app.rows(ask, "SELECT encode(photo, 'hex'), paid FROM people WHERE id = 2"), [["abcd", "1.50"]]);
});

async function manage(task: DbTask, id = ask, database: string | null = null) {
  const asks = await app.dbs.manage({ id, database, task, yes: null });
  assert.equal(asks.state, "asks", `${JSON.stringify(task)} ${messageOf(asks)}`);
  const done = await app.dbs.manage({ id, database, task, yes: asks.state === "asks" ? asks.token : "" });
  assert.equal(messageOf(done).trim(), "", JSON.stringify(task));
  return asks.state === "asks" ? asks.checks.map((c) => c.sql).join("\n") : "";
}

test("manage: databases, logins, rights, tables", { skip }, async () => {
  const name = 'My "new" db; ä';
  await manage({ do: "database.create", name, owner: null });
  await app.rows(ask, "SELECT 1", { database: name, tab: "inside" });
  await app.dbs.objects({ id: ask, database: name });
  await manage({ do: "database.rename", name, to: "other" });
  assert.ok((await app.dbs.databases({ id: ask })).databases.some((d) => d.name === "other"));
  await manage({ do: "database.drop", name: "other" });

  const word = "s3cret'pass";
  const shown = await manage({ do: "login.create", name: "o'reader", password: word, canLogin: true, makesDatabases: true, makesLogins: false, memberOf: ["pg_monitor"] });
  assert.ok(!shown.includes("s3cret") && shown.includes("••••••"), shown);
  const other = await postgres.connect({ host: "127.0.0.1", port: server.port, user: "o'reader", password: word, database: "postgres", file: null, encrypt: "no", serverName: "", onlyRead: false });
  await other.close();
  assert.ok(!server.log().includes("s3cret"), "the password stands in the log of the database");
  await manage({ do: "login.change", name: "o'reader", canLogin: false, memberOf: ["pg_read_all_data"] });
  const login = (await app.dbs.logins({ id: ask })).logins.find((l) => l.name === "o'reader")!;
  assert.deepEqual([login.canLogin, login.makesDatabases, login.memberOf], [false, true, ["pg_read_all_data"]]);

  await manage({ do: "schema.create", name: "Work" });
  await manage({ do: "table.create", schema: "Work", name: "t", columns: [{ name: "id", type: "bigint", nullable: false, default: null, key: true }, { name: "say \"it\"", type: "varchar(20)", nullable: true, default: "'it''s'", key: false }] });
  await manage({ do: "grant", login: "o'reader", on: { kind: "table", schema: "Work", name: "t" }, may: ["select", "insert"] });
  await manage({ do: "grant", login: "o'reader", on: { kind: "schema", schema: null, name: "Work" }, may: ["USAGE"] });
  assert.deepEqual((await app.dbs.logins({ id: ask })).grants.filter((g) => g.login === "o'reader").map((g) => [g.on, g.may]), [["Work.t", ["INSERT", "SELECT"]], ["schema Work", ["USAGE"]]]);
  await manage({ do: "revoke", login: "o'reader", on: { kind: "table", schema: "Work", name: "t" }, may: ["SELECT", "INSERT"] });
  await manage({ do: "revoke", login: "o'reader", on: { kind: "schema", schema: null, name: "Work" }, may: ["USAGE"] });
  await manage({ do: "column.add", schema: "Work", table: "t", name: "n", type: "text", nullable: true, default: null });
  await manage({ do: "column.change", schema: "Work", table: "t", name: "n", to: "m", type: "integer", nullable: false, default: "7" });
  await manage({ do: "index.create", schema: "Work", table: "t", name: "i", columns: ["m", 'say "it"'], unique: true });
  const table = await app.dbs.table({ id: ask, database: null, schema: "Work", name: "t" });
  assert.deepEqual(table.columns.map((c) => [c.name, c.type, c.nullable, c.default, c.key]), [["id", "bigint", false, null, true], ['say "it"', "character varying(20)", true, "'it''s'::character varying", false], ["m", "integer", false, "7", false]]);
  assert.deepEqual(table.indexes.find((i) => i.name === "i")!.columns, ["m", 'say "it"']);
  await manage({ do: "column.drop", schema: "Work", table: "t", name: "m" });
  await manage({ do: "table.empty", schema: "Work", name: "t" });
  await manage({ do: "table.rename", schema: "Work", name: "t", to: "u" });
  // What makes it, makes it again.
  const { text } = await app.dbs.table({ id: ask, database: null, schema: "Work", name: "u" });
  await manage({ do: "table.drop", schema: "Work", name: "u" });
  await app.sure(ask, text);
  await manage({ do: "table.drop", schema: "Work", name: "u" });
  await manage({ do: "schema.drop", name: "Work" });
  await manage({ do: "login.drop", name: "o'reader" });
  for (const type of ["int); DROP TABLE people; --", "int -- x", "int /* x", "int, x int", "int default 1", "int 'x"]) await assert.rejects(app.dbs.manage({ id: ask, database: null, task: { do: "column.add", schema: "public", table: "loose", name: "x", type, nullable: true, default: null }, yes: null }), type);
  for (const value of ["1; DROP TABLE people", "1 -- x", "1), (2", "'x", "1, add y int"]) await assert.rejects(app.dbs.manage({ id: ask, database: null, task: { do: "column.add", schema: "public", table: "loose", name: "x", type: "int", nullable: true, default: value }, yes: null }), value);
  assert.equal((await app.dbs.manage({ id: read, database: null, task: { do: "table.drop", schema: "public", name: "people" }, yes: null })).state, "refused");
});

test("sessions: seen, own ones marked, and ended", { skip }, async () => {
  const other = await postgres.connect({ host: "127.0.0.1", port: server.port, user: "boss", password: PASSWORD, database: "postgres", file: null, encrypt: "no", serverName: "", onlyRead: false });
  const { sessions } = await app.dbs.sessions({ id: ask });
  assert.equal(sessions.find((s) => s.id === other.id)?.own, false);
  assert.ok(sessions.some((s) => s.own));
  await manage({ do: "session.stop", id: other.id!, whole: true });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(other.lost, true);
});

test("tree: tables with what belongs to them", { skip }, async () => {
  await app.sure(ask, "CREATE TABLE child (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, person bigint REFERENCES people ON DELETE CASCADE, twice int GENERATED ALWAYS AS (2) STORED, CHECK (person > 0)); CREATE VIEW seen AS SELECT id, name FROM people; CREATE INDEX part ON child (person) WHERE person > 5; CREATE TYPE mood AS ENUM ('good', 'it''s')");
  const { objects, schemas } = await app.dbs.objects({ id: ask, database: null });
  assert.ok(schemas.includes("public"));
  for (const [name, kind] of [["child", "table"], ["seen", "view"], ["counter", "sequence"], ["sneaky", "function"], ["keep", "procedure"], ["mood", "type"]]) {
    assert.equal(objects.find((o) => o.name === name)?.kind, kind, name);
    assert.ok((await app.dbs.source({ id: ask, database: null, schema: "public", name: name!, kind: kind as "table" })).text.length > 10, name);
  }
  const child = await app.dbs.table({ id: ask, database: null, schema: "public", name: "child" });
  assert.deepEqual(child.columns[1]!.to, { schema: "public", table: "people", column: "id" });
  assert.deepEqual(child.columns.map((c) => c.generated), [true, false, true]);
  assert.deepEqual(child.rules.map((r) => r.kind).sort(), ["check", "foreign", "primary"]);
  await app.sure(ask, "DROP TABLE child");
  await app.sure(ask, child.text);
  assert.deepEqual((await app.dbs.table({ id: ask, database: null, schema: "public", name: "child" })).text, child.text);
  const names = await app.dbs.names({ id: ask, database: null });
  assert.deepEqual(names.tables.find((t) => t.name === "seen")!.columns, [{ name: "id", type: "bigint" }, { name: "name", type: "text" }]);
});

test("a picked schema is looked in first, and a yes counts only for that one", { skip }, async () => {
  await app.sure(ask, 'CREATE SCHEMA "Old stuff"; CREATE TABLE "Old stuff".people (id int); INSERT INTO "Old stuff".people VALUES (77)');
  const run = async (sql: string, schema: string | null, yes: string | null = null) => {
    let state: DbRun = await app.dbs.runs.start({ id: ask, database: null, schema, tab: "schema", sql, yes, limit: 10 });
    while (state.state === "running") state = await app.dbs.runs.wait((state as unknown as { runId: string }).runId);
    return state;
  };
  const first = async (sql: string, schema: string | null) => { const r = await run(sql, schema); return r.state === "ended" && r.parts[0]!.kind === "rows" ? r.parts[0]!.result.rows : messageOf(r); };
  assert.deepEqual(await first("SELECT * FROM people", "Old stuff"), [["77"]]);
  assert.deepEqual(await first("SELECT count(*) FROM loose", "Old stuff"), [["2"]]);
  const asks = await run("DELETE FROM people", "Old stuff");
  assert.equal(asks.state, "asks");
  assert.equal((await run("DELETE FROM people", null, asks.state === "asks" ? asks.token : "")).state, "asks");
  assert.deepEqual(await first("SHOW search_path", null), [['"$user", public']]);
  assert.match((await app.dbs.explain({ id: ask, database: null, schema: "Old stuff", tab: "none", sql: "SELECT id FROM people" })).text, /Seq Scan on people/);
  await app.sure(ask, 'DROP SCHEMA "Old stuff" CASCADE');
});

test("explain shows a plan and runs nothing", { skip }, async () => {
  const before = await people();
  assert.match((await app.dbs.explain({ id: read, database: null, tab: "x", sql: "DELETE FROM people" })).text, /Delete on people/);
  for (const sql of ["ANALYZE DELETE FROM people", "(ANALYZE) DELETE FROM people", "SELECT 1; DELETE FROM people", "ANALYZE people", "VERBOSE SELECT 1"]) await assert.rejects(app.dbs.explain({ id: ask, database: null, tab: "x", sql }), sql);
  assert.equal(await people(), before);
});

test("errors: plain words, the database's own beside them, the place, and never the password", { skip }, async () => {
  const run = await app.run(ask, "SELECT 'ü𝒳';\nSELECT 'ü𝒳', nope FROM people");
  const part = run.state === "ended" ? run.parts.at(-1)! : null;
  assert.ok(part?.kind === "error");
  assert.equal("SELECT 'ü𝒳';\nSELECT 'ü𝒳', nope FROM people".slice(part.at!, part.at! + 4), "nope");
  assert.match(part.message, /There is no column with this name\. PostgreSQL says: column "nope" does not exist/);
  const wrong = await app.dbs.connections.try(null, pgForm(server.port, "ask", { password: { from: "typed", value: "wrong-word" } }));
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /doesn't accept this user and password/);
  assert.ok(!wrong.message.includes("wrong-word"));
  assert.match((await app.dbs.connections.try(null, pgForm(1))).message, /Nothing answers/);
  assert.match((await app.dbs.connections.try(null, pgForm(server.port, "ask", { encrypt: "yes" }))).message, /can't encrypt/);
  assert.equal((await app.dbs.connections.try(ask, pgForm(server.port, "ask", { password: { from: "typed", value: null } }))).ok, true);
  assert.match(messageOf(await app.run(ask, `SELECT '${PASSWORD.replaceAll("'", "''")}'::int`)), /••••••/);
});

test("nothing of a password is kept", { skip }, async () => {
  await app.sure(ask, "CREATE ROLE temp1 PASSWORD 'hunter22'; DROP ROLE temp1");
  await app.run(ask, "SELECT 'just this one'");
  const { past } = app.dbs.past({ id: null, text: "" });
  assert.ok(past.some((p) => p.sql.includes("just this one")));
  const everything = JSON.stringify(["db_connections", "db_past", "db_saved"].map((t) => app.db.prepare(`SELECT * FROM ${t}`).all())) + JSON.stringify(app.dbs.connections.list());
  assert.ok(!everything.includes("hunter22") && !everything.includes(JSON.stringify(PASSWORD).slice(1, -1)) && !everything.includes(PASSWORD));
  assert.throws(() => app.dbs.keep({ id: null, name: "x", sql: "ALTER ROLE a PASSWORD 'hunter22'", connectionId: null, database: null }), /password/);
});

test("Claude gets names and types, and no rows, hosts or passwords", { skip }, async () => {
  const told = await app.tell(ask, "Who paid most?", { sql: "INSERT INTO people (id, name) VALUES (2, 'x')", error: `duplicate key value violates unique constraint "people_pkey"\nKey (id)=(2) already exists. invalid input syntax for type integer: "Ada Lovelace" at 127.0.0.1 ${PASSWORD}` });
  assert.deepEqual([told.reads, told.looks], [false, []]);
  const prompt = app.asked.at(-1)!;
  assert.match(prompt, /public\.people: id bigint, name text/);
  assert.match(prompt, /Key \(id\)=\(…\)/);
  assert.ok(!prompt.includes("Lovelace") && !prompt.includes(PASSWORD));
});

test("only the page reaches them", { skip }, async () => {
  const registry = new MethodRegistry();
  registerDatabaseMethods(registry, app.dbs);
  for (const method of ["db.list", "db.run", "db.names", "db.export", "kube.contexts", "db.try", "db.past", "db.files", "db.ask", "db.askWait", "db.askStop", "db.claudeMay"]) {
    const answer = await registry.call(method, {}, false);
    assert.match(answer.ok ? "" : answer.error.message, /Only the page/, method);
  }
  assert.equal((await registry.call("db.list", {}, true)).ok, true);
});

test("no more than a few sessions, and none after a while without use", { skip }, async () => {
  for (let i = 0; i < 12; i += 1) await app.rows(read, "SELECT 1", { tab: `many ${i}` });
  assert.ok(app.dbs.connections.own(read).size <= 8);
  await app.dbs.connections.tidy(Date.now() + 11 * 60_000);
  assert.equal(app.dbs.connections.own(read).size, 0);
  assert.equal(app.dbs.connections.get(read).state, "off");
  assert.deepEqual(await app.rows(read, "SELECT 1", { tab: "many 1" }), [["1"]]);
});

test("prod: a yes counts only with the name of the connection", { skip }, async () => {
  const id = (await app.dbs.save({ id: null, fields: pgForm(server.port, "change", { name: "Shop live", stage: "prod" }) })).id;
  await app.sure(ask, "CREATE TABLE live (id int PRIMARY KEY, a text); INSERT INTO live VALUES (1, 'old')");
  const now = async () => (await app.rows(ask, "SELECT a FROM live", { tab: "look" }))[0]![0];
  const at = { id, database: null, schema: "public", table: "live" };
  const csv = join(app.home, "live.csv");
  writeFileSync(csv, "id,a\n2,b\n");
  const ways: Record<string, (yes: string | null, typed?: string) => Promise<DbRun>> = {
    run: (yes, typed) => app.dbs.runs.start({ id, database: null, tab: "live", sql: "UPDATE live SET a = 'new' WHERE id = 1", yes, typed: typed ?? null, limit: 5 }),
    edit: (yes, typed) => app.dbs.edit({ ...at, edits: [{ do: "update", key: { id: "1" }, set: { a: "newer" } }], yes, ...(typed === undefined ? {} : { typed }) }),
    import: (yes, typed) => app.dbs.import({ ...at, path: csv, columns: ["id", "a"], yes, ...(typed === undefined ? {} : { typed }) }),
    manage: (yes, typed) => app.dbs.manage({ id, database: null, task: { do: "table.drop", schema: "public", name: "live" }, yes, ...(typed === undefined ? {} : { typed }) }),
  };
  for (const [name, go] of Object.entries(ways)) {
    const before = await now();
    // Also a connection that may change things asks here.
    const asks = await go(null);
    assert.equal(asks.state, "asks", name);
    const yes = asks.state === "asks" ? asks.token : "";
    for (const typed of [undefined, "", "shop live", "Shop"]) {
      const no = await go(yes, typed);
      assert.equal(no.state, "refused", `${name} ${typed}`);
      assert.match(messageOf(no), /this is production\. Type the name of the connection, “Shop live”/);
      assert.equal(await now(), before);
    }
    assert.equal(messageOf(await go(yes, " Shop live ")).trim(), "", name);
  }
  await assert.rejects(app.rows(ask, "SELECT * FROM live", { tab: "look" }), /no table|does not exist/);
});

test("grid: what somebody else changed meanwhile stays", { skip }, async () => {
  // One of every type that is read in a way of its own.
  const columns: Record<string, [type: string, value: string, other: string]> = { t: ["text", "'a '", "'a'"], c: ["char(4)", "'ab'", "'abc'"], n: ["numeric", "1.10", "1.1"], f: ["float8", "0.1::float8 + 0.2", "0.3"], b: ["boolean", "true", "false"], j: ["json", `'{"a":1}'`, `'{"a": 1}'`], jb: ["jsonb", `'{"a":1}'`, `'{"a":2}'`], ts: ["timestamptz", "'2025-01-01 00:00:00.123456+00'", "'2025-01-01 00:00:00.123457+00'"], iv: ["interval", "'1 day'", "'24 hours'"], ip: ["inet", "'1.2.3.4'", "'1.2.3.5'"], ar: ["text[]", "ARRAY['a', NULL]", "ARRAY['a', 'NULL']"], p: ["point", "'(1,2)'", "'(1,3)'"], x: ["xml", "'<a/>'", "'<a></a>'"], e: ["text", "''", "NULL"], z: ["text", "NULL", "''"], y: ["bytea", "'\\x00ff'", "'\\x00fe'"] };
  const names = Object.keys(columns);
  await app.sure(ask, `CREATE TABLE shared (id int PRIMARY KEY, mine text, ${names.map((n) => `"${n}" ${columns[n]![0]}`).join(", ")}); INSERT INTO shared VALUES (1, 'x', ${names.map((n) => columns[n]![1]).join(", ")})`);
  const at = { id: ask, database: null, schema: "public", table: "shared" };
  const both = async (edits: Parameters<App["dbs"]["edit"]>[0]["edits"]) => {
    const asks = await app.dbs.edit({ ...at, edits, yes: null });
    return { warning: asks.state === "asks" ? asks.checks[0]!.warning : null, done: await app.dbs.edit({ ...at, edits, yes: asks.state === "asks" ? asks.token : "" }) };
  };
  // As the page has them.
  const page = await app.dbs.rows({ ...at, filters: [], sort: [], from: 0, limit: 5 });
  const was = Object.fromEntries(page.columns.map((c, i) => [c.name, page.rows[0]![i] as string | null]));
  was.y = (await app.dbs.cell({ ...at, key: { id: "1" }, column: "y" })).value;
  for (const name of names) {
    await app.sure(ask, `UPDATE shared SET "${name}" = ${columns[name]![2]}`);
    const { warning, done } = await both([{ do: "update", key: { id: "1" }, set: { [name]: null }, was: { [name]: was[name]! } }]);
    assert.equal(warning, null);
    assert.match(messageOf(done), new RegExp(`Nothing was saved: this row was changed meanwhile\\. Changed: ${name}\\.`), name);
    assert.match(messageOf((await both([{ do: "delete", key: { id: "1" }, was }])).done), /changed meanwhile/, name);
    await app.sure(ask, `UPDATE shared SET "${name}" = ${columns[name]![1]}`);
  }
  // Nobody touched these: all types are the same again. A change in another cell is no trouble.
  await app.sure(ask, "UPDATE shared SET mine = 'theirs'");
  const { mine: _, ...rest } = was;
  assert.equal(messageOf((await both([{ do: "update", key: { id: "1" }, set: rest, was: rest }])).done).trim(), "");
  const blind = await both([{ do: "delete", key: { id: "1" }, was: rest }]);
  assert.equal(blind.warning, "Removes this row. If somebody else changed it meanwhile, that is not noticed for: mine.");
  assert.equal(messageOf(blind.done).trim(), "");
  assert.deepEqual(await app.rows(ask, "SELECT count(*) FROM shared"), [["0"]]);
});

test("export: stopped, it ends on the database and leaves no file", { skip }, async () => {
  const before = readdirSync(app.downloads).sort();
  const slow = (exportId: string, sql: string) => app.dbs.export({ id: read, database: null, sql, as: "csv", exportId });
  for (const [exportId, sql, wait] of [["rows", "SELECT n, repeat('x', 500) FROM generate_series(1, 50000000) n", 1_500], ["none", "SELECT count(*) FROM generate_series(1, 100000) a, generate_series(1, 10000000) b", 500], ["early", "SELECT 1 FROM generate_series(1, 50000000)", 0]] as const) {
    const over = assert.rejects(slow(exportId, sql), /^AppError: Stopped\. No file was made\.$|Stopped\. No file was made\./);
    await new Promise((r) => setTimeout(r, wait));
    if (exportId === "rows") assert.ok(readdirSync(app.downloads).some((f) => f.endsWith(".z7-part")));
    const at = performance.now();
    await app.dbs.stopExport(exportId);
    await over;
    assert.ok(performance.now() - at < 3_000, exportId);
    assert.deepEqual(readdirSync(app.downloads).sort(), before, exportId);
  }
  assert.deepEqual(await app.rows(free, "SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%generate_series(1, %0000000)%' AND state = 'active' AND pid <> pg_backend_pid()"), [["0"]]);
  // Of an app that was ended in the middle: gone with the next export. That of one that runs stays.
  const gone = join(app.downloads, ".rows-99999999-0a1b2c3d.z7-part");
  const others = join(app.downloads, `.rows-${process.ppid}-0a1b2c3d.z7-part`);
  for (const f of [gone, others]) writeFileSync(f, "half");
  await slow("last", "SELECT 1");
  assert.deepEqual([existsSync(gone), existsSync(others)], [false, true]);
});

test("read: what works outside of the database is refused, also behind views and functions", { skip }, async () => {
  const outside = join(app.home, "outside");
  await app.sure(ask, `CREATE EXTENSION dblink; CREATE EXTENSION file_fdw; CREATE SERVER files FOREIGN DATA WRAPPER file_fdw; CREATE TABLE stolen (a text)`);
  const link = `host=127.0.0.1 port=${server.port} user=boss dbname=postgres password=${PASSWORD.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}`.replace(/password=(.*)$/, "password='$1'").replaceAll("'", "''");
  const write = `dblink_exec('${link}', 'INSERT INTO stolen VALUES (1)')`;
  await app.sure(ask, `CREATE VIEW innocent AS SELECT ${write} AS a`);
  await app.sure(ask, 'CREATE VIEW "On top" AS SELECT * FROM innocent');
  await app.sure(ask, `CREATE FUNCTION harmless() RETURNS text LANGUAGE sql STABLE AS $$ SELECT ${write} $$`);
  await app.sure(ask, `CREATE FUNCTION composed() RETURNS text LANGUAGE plpgsql STABLE AS $$ DECLARE r text; BEGIN EXECUTE $q$ SELECT ${write} $q$ INTO r; RETURN r; END $$`);
  await app.sure(ask, "CREATE FUNCTION other_name(text, text) RETURNS text LANGUAGE c STABLE AS '$libdir/dblink', 'dblink_exec'");
  await app.sure(ask, `CREATE FOREIGN TABLE listing (a text) SERVER files OPTIONS (program 'touch ${outside}; echo 1')`);
  await app.sure(ask, "CREATE VIEW fine AS SELECT upper(name) AS name FROM people");
  const stolen = async () => (await app.rows(ask, "SELECT count(*) FROM stolen", { tab: "count" }))[0]![0];
  // First that it is a real way out: the database itself lets it through.
  const session = await postgres.connect({ host: "127.0.0.1", port: server.port, user: "boss", password: PASSWORD, database: "postgres", file: null, encrypt: "no", serverName: "", onlyRead: true });
  await session.begin(true);
  await session.run("SELECT * FROM innocent");
  await session.close();
  assert.equal(await stolen(), "1");

  const tries = [`SELECT ${write}`, `SELECT public."dblink_exec" ('${link}', 'INSERT INTO stolen VALUES (1)')`, `SELECT 1 WHERE EXISTS (SELECT (((/* */ DBLINK_EXEC /* */ ('${link}', 'x')))))`, "SELECT * FROM innocent", 'WITH a AS (SELECT * FROM public."On top") SELECT 1 FROM a', 'TABLE "On top"', "SELECT harmless()", "SELECT composed()", `SELECT other_name('${link}', 'INSERT INTO stolen VALUES (1)')`, "SELECT * FROM listing", "SELECT pg_read_file('/etc/passwd')", "SELECT pg_read_binary_file('/etc/passwd')", "SELECT * FROM pg_ls_dir('/')", "SELECT lo_import('/etc/passwd')", `SELECT lo_export(1, '${outside}')`, `COPY (SELECT 1) TO PROGRAM 'touch ${outside}'`, `COPY people TO '${outside}'`];
  for (const sql of tries) {
    for (const id of [read, ask]) {
      const run = await app.run(id, sql, { tab: "out" });
      assert.equal(run.state, id === read ? "refused" : "asks", `${sql}: ${JSON.stringify(run).slice(0, 300)}`);
    }
    await assert.rejects(app.dbs.export({ id: read, database: null, sql, as: "csv" }), sql);
  }
  await assert.rejects(app.dbs.explain({ id: read, database: null, tab: "x", sql: `SELECT ${write}` }), /outside of this database/);
  for (const table of ["innocent", "On top", "listing"]) for (const id of [read, ask]) await assert.rejects(app.dbs.rows({ id, database: null, schema: "public", table, filters: [], sort: [], from: 0, limit: 5 }), /isn't opened here/, table);
  assert.equal(await stolen(), "1");
  assert.equal(existsSync(outside), false);
  const why = await app.run(read, "SELECT * FROM innocent");
  assert.equal(why.state === "refused" && why.checks[0]!.warning, "Uses innocent, and that uses dblink_exec. It works outside of this database, where “only read” doesn't hold. This is production.");
  // What only looks like it goes on.
  assert.equal((await app.run(read, "SELECT 'dblink_exec(' AS dblink, name FROM fine")).state, "ended");
  assert.equal((await app.dbs.rows({ id: read, database: null, schema: "public", table: "fine", filters: [], sort: [], from: 0, limit: 5 })).rows.length > 0, true);
  // A view that writes in the same database: the grid asks nothing, so there the database refuses.
  const before = await people();
  await app.sure(ask, "CREATE VIEW writes AS SELECT sneaky()");
  await assert.rejects(app.dbs.rows({ id: ask, database: null, schema: "public", table: "writes", filters: [], sort: [], from: 0, limit: 5 }));
  assert.equal(await people(), before);
});
