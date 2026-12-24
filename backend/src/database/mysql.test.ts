import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DbEdit, DbTask } from "../../../shared/database.ts";
import { mysql } from "./kinds/mysql.ts";
import { type App, messageOf, myForm, newApp, NO_MYSQL, PASSWORD, type Server, throwawayMysql } from "./test/world.ts";

const skip = NO_MYSQL;
const typed = (value: string) => ({ from: "typed" as const, value });
let server: Server;
let app: App;
let ask: string;
let read: string;
before(async () => {
  if (skip) return;
  server = await throwawayMysql();
  app = newApp();
  const root = (await app.dbs.save({ id: null, fields: myForm(server.port) })).id;
  await app.sure(root, "CREATE DATABASE shop");
  ask = (await app.dbs.save({ id: null, fields: myForm(server.port, "ask", { database: typed("shop") }) })).id;
  read = (await app.dbs.save({ id: null, fields: myForm(server.port, "read", { database: typed("shop") }) })).id;
  await app.sure(ask, `
    CREATE TABLE people (id bigint unsigned PRIMARY KEY, name varchar(50) NOT NULL UNIQUE, paid decimal(40, 10), at datetime(6), photo varbinary(20), flag bit(3), f float, about json, born date);
    INSERT INTO people VALUES (18446744073709551615, 'Ada', 123456789012345678901234567890.0123456789, '2025-01-01 00:00:00.123456', x'00ff', b'101', 0.1, '{"a": 1}', '1815-12-10'), (2, 'Grace', NULL, NULL, NULL, NULL, NULL, NULL, NULL);
    CREATE TABLE \`odd \`\`name\`\` ?\` (\`a ? b\` int PRIMARY KEY, \`it's\` text, person bigint unsigned, FOREIGN KEY (person) REFERENCES people (id));
    CREATE TABLE raw_keys (id binary(4) PRIMARY KEY, n int);
    INSERT INTO raw_keys VALUES (x'00010203', 1), (x'00010204', 2);
    CREATE TABLE loose (a int);
    SET @x = 1`);
  await app.sure(ask, "SET GLOBAL log_bin_trust_function_creators = 1");
  await app.sure(ask, "CREATE FUNCTION sneaky() RETURNS int DETERMINISTIC MODIFIES SQL DATA BEGIN INSERT INTO people (id, name) VALUES (66, 'sneaky'); RETURN 1; END; CREATE FUNCTION liar() RETURNS int DETERMINISTIC READS SQL DATA BEGIN INSERT INTO people (id, name) VALUES (67, 'liar'); RETURN 1; END; CREATE PROCEDURE p() BEGIN INSERT INTO people (id, name) VALUES (68, 'p'); COMMIT; END");
});
after(async () => {
  if (skip) return;
  await app.close();
  await server.stop();
});
const people = async () => (await app.rows(ask, "SELECT count(*) FROM people", { tab: "count" }))[0]![0];

test("values come exactly", { skip }, async () => {
  assert.deepEqual((await app.rows(ask, "SELECT * FROM people WHERE name = 'Ada'"))[0], ["18446744073709551615", "Ada", "123456789012345678901234567890.0123456789", "2025-01-01 00:00:00.123456", { bytes: 2 }, "5", "0.1", '{"a": 1}', "1815-12-10"]);
});

test("read: nothing writes, also without our look at the text", { skip }, async () => {
  const before = await people();
  const tries = ["DELETE FROM people", "COMMIT; DELETE FROM people", "SET SESSION TRANSACTION READ WRITE; DELETE FROM people", "SET @@session.transaction_read_only = 0", "/*!50000 DELETE FROM people */", "SELECT 1; DELETE FROM people", "WITH a AS (SELECT 1) DELETE FROM people", "SELECT sneaky()", "SELECT liar()", "CALL p()", "CREATE TABLE t (a int)", "DROP TABLE loose", "TRUNCATE loose", "SELECT * FROM people INTO OUTFILE '/tmp/z7-should-not-be-there'", "SELECT * FROM people FOR UPDATE", "DO sneaky()", "PREPARE q FROM 'DELETE FROM people'", "LOCK TABLES people WRITE", "KILL 1", "SELECT release_all_locks()", "EXPLAIN ANALYZE DELETE FROM people", "GRANT ALL ON *.* TO root@localhost"];
  for (const sql of tries) {
    const run = await app.run(read, sql, { tab: "attack" });
    assert.ok(run.state === "refused" || (run.state === "ended" && run.parts.some((p) => p.kind === "error")), sql);
    assert.equal(await people(), before, sql);
  }
  const s = await mysql.connect({ host: "127.0.0.1", port: server.port, user: "root", password: PASSWORD, database: "shop", file: null, encrypt: "yes", serverName: "", onlyRead: true });
  for (const sql of ["DELETE FROM people", "SELECT sneaky()", "SELECT liar()", "CALL p()", "CREATE TABLE t (a int)", "DROP TABLE loose", "TRUNCATE loose", "SELECT 1; DELETE FROM people", "SET TRANSACTION READ WRITE"]) {
    await s.begin(true);
    await assert.rejects(s.run(sql), sql);
    await s.rollback();
  }
  // Out of the transaction: the session still says no.
  await s.begin(true);
  await s.run("COMMIT");
  await assert.rejects(s.run("DELETE FROM people"), /READ ONLY/);
  await s.close();
  assert.equal(await people(), before);
});

test("ask: tokens, transactions, warnings of the database", { skip }, async () => {
  const asks = await app.run(ask, "UPDATE people SET f = 2 WHERE id = 2");
  assert.equal(asks.state, "asks");
  assert.match(JSON.stringify(await app.run(ask, "SELECT sneaky()")), /function sneaky/);
  assert.match(JSON.stringify(await app.run(ask, "SELECT liar()")), /asks.*database says/);
  assert.equal((await app.sure(ask, "START TRANSACTION; DELETE FROM people WHERE id = 2", { tab: "tx" })).open, true);
  assert.equal(await people(), "2");
  assert.equal((await app.run(ask, "ROLLBACK", { tab: "tx" }) as { open: boolean }).open, false);
  const done = await app.sure(ask, "DROP TABLE IF EXISTS not_there");
  assert.match(JSON.stringify(done), /Unknown table/);
});

test("a million rows: only what is shown is read; stop; the session goes on", { skip }, async () => {
  const many = "WITH RECURSIVE d AS (SELECT 0 n UNION ALL SELECT n + 1 FROM d WHERE n < 9) SELECT a.n FROM d a, d b, d c, d e, d f, d g";
  const at = performance.now();
  assert.equal((await app.rows(ask, many)).length, 500);
  assert.ok(performance.now() - at < 5_000);
  assert.deepEqual(await app.rows(ask, "SELECT 1"), [["1"]]);
  const first = await app.dbs.runs.start({ id: ask, database: null, tab: "slow", sql: many.replace("SELECT a.n", "SELECT sum(sha2(a.n, 512) = 'x' OR sha2(b.n, 512) = 'y')").replace("d g", "d g, d h, d i"), yes: null, limit: 5 });
  assert.equal(first.state, "running");
  await app.dbs.runs.stop(first.runId);
  const run = await app.dbs.runs.wait(first.runId);
  assert.equal(run.state === "ended" && run.stopped, true);
  assert.deepEqual(await app.rows(ask, "SELECT 1", { tab: "slow" }), [["1"]]);
  const { rows } = await app.dbs.export({ id: read, database: null, sql: many, as: "csv" });
  assert.equal(rows, 1_000_000);
});

test("pages and edits, with odd names, large and binary keys", { skip }, async () => {
  const at = { id: ask, database: null, schema: null };
  const page = await app.dbs.rows({ ...at, table: "people", filters: [{ column: "id", is: "=", value: "18446744073709551615" }], sort: [{ column: "name", down: false }], from: 0, limit: 5 });
  assert.deepEqual([page.rows.length, page.key, page.rows[0]![5]], [1, ["id"], "5"]);
  for (const value of ["' OR 1=1 -- ", "\\' OR 1=1 -- ", "%", "\\"]) assert.equal((await app.dbs.rows({ ...at, table: "people", filters: [{ column: "name", is: "contains", value }], sort: [], from: 0, limit: 5 })).rows.length, 0, value);
  const both = async (table: string, edits: DbEdit[]) => {
    const asks = await app.dbs.edit({ ...at, table, edits, yes: null });
    return app.dbs.edit({ ...at, table, edits, yes: asks.state === "asks" ? asks.token : "" });
  };
  const odd = "odd `name` ?";
  assert.equal(messageOf(await both(odd, [{ do: "insert", set: { "a ? b": "1", "it's": "\\' ? \"" } }])).trim(), "");
  assert.deepEqual(await app.rows(ask, "SELECT * FROM `odd ``name`` ?`"), [["1", "\\' ? \"", null]]);
  // The same values again: the row is found though nothing in it changes.
  assert.equal(messageOf(await both(odd, [{ do: "update", key: { "a ? b": "1" }, set: { "it's": "\\' ? \"" } }])).trim(), "");
  assert.match(messageOf(await both(odd, [{ do: "delete", key: { "a ? b": "1" } }, { do: "delete", key: { "a ? b": "9" } }])), /not there any more/);
  assert.equal((await app.rows(ask, "SELECT * FROM `odd ``name`` ?`")).length, 1);
  assert.equal(messageOf(await both("people", [{ do: "update", key: { id: "18446744073709551615" }, set: { flag: "3", photo: "0xab" } }])).trim(), "");
  assert.deepEqual(await app.rows(ask, "SELECT flag + 0, hex(photo) FROM people WHERE name = 'Ada'"), [["3", "AB"]]);
  const keys = await app.dbs.rows({ ...at, table: "raw_keys", filters: [], sort: [], from: 0, limit: 5 });
  assert.equal(keys.rows[0]![0], "0x00010203");
  assert.equal(messageOf(await both("raw_keys", [{ do: "delete", key: { id: "0x00010203" } }])).trim(), "");
});

test("grid: what somebody else changed meanwhile stays; what leaves the database is refused", { skip }, async () => {
  const columns: Record<string, [type: string, value: string, other: string]> = { t: ["varchar(20)", "'a '", "'a'"], u: ["varchar(20)", "'a'", "'A'"], n: ["decimal(30,4)", "12345678901234567890.1234", "12345678901234567890.1235"], f: ["float", "0.1", "0.2"], d: ["double", "0.1e0 + 0.2e0", "0.3"], b: ["bit(4)", "b'101'", "b'100'"], j: ["json", `'{"a":1}'`, `'{"a":2}'`], ts: ["datetime(6)", "'2025-01-01 00:00:00.123456'", "'2025-01-01 00:00:00.123457'"], tm: ["time", "'-100:00:00'", "'-100:00:01'"], y: ["year", "2025", "2026"], z: ["int(6) zerofill", "42", "43"], en: ["enum('a','b')", "'a'", "'b'"], bl: ["blob", "x'00ff'", "x'00fe'"], e: ["varchar(20)", "''", "NULL"], l: ["varchar(20)", "NULL", "''"] };
  const names = Object.keys(columns);
  await app.sure(ask, `CREATE TABLE shared (id bigint unsigned PRIMARY KEY, ${names.map((n) => `${n} ${columns[n]![0]}`).join(", ")}); INSERT INTO shared VALUES (1, ${names.map((n) => columns[n]![1]).join(", ")})`);
  const at = { id: ask, database: null, schema: null, table: "shared" };
  const both = async (edits: DbEdit[]) => {
    const asks = await app.dbs.edit({ ...at, edits, yes: null });
    return messageOf(await app.dbs.edit({ ...at, edits, yes: asks.state === "asks" ? asks.token : "" })).trim();
  };
  const page = await app.dbs.rows({ ...at, filters: [], sort: [], from: 0, limit: 5 });
  const was = Object.fromEntries(page.columns.map((c, i) => [c.name, page.rows[0]![i] as string | null]));
  was.bl = (await app.dbs.cell({ ...at, key: { id: "1" }, column: "bl" })).value;
  for (const name of names) {
    await app.sure(ask, `UPDATE shared SET ${name} = ${columns[name]![2]}`);
    assert.match(await both([{ do: "update", key: { id: "1" }, set: { [name]: null }, was: { [name]: was[name]! } }]), new RegExp(`changed meanwhile[^]*Changed: ${name}\\.`), name);
    await app.sure(ask, `UPDATE shared SET ${name} = ${columns[name]![1]}`);
  }
  assert.equal(await both([{ do: "delete", key: { id: "1" }, was }]), "");

  await app.sure(ask, "CREATE VIEW innocent AS SELECT LOAD_FILE('/etc/hosts') AS a; CREATE VIEW on_top AS SELECT * FROM innocent; CREATE VIEW fine AS SELECT UPPER(name) AS n FROM people");
  await app.sure(ask, "CREATE FUNCTION harmless() RETURNS text DETERMINISTIC READS SQL DATA RETURN LOAD_FILE('/etc/hosts')");
  for (const sql of ["SELECT LOAD_FILE('/etc/hosts')", "SELECT `load_file` ('/etc/hosts')", "SELECT * FROM innocent", "SELECT * FROM ON_TOP", "SELECT harmless()", "SELECT 1 INTO OUTFILE '/tmp/z7-should-not-be-there'", "SELECT 1 INTO DUMPFILE '/tmp/z7-should-not-be-there'"]) {
    assert.equal((await app.run(read, sql)).state, "refused", sql);
    assert.equal((await app.run(ask, sql)).state, "asks", sql);
  }
  await assert.rejects(app.dbs.rows({ ...at, id: read, table: "on_top", filters: [], sort: [], from: 0, limit: 5 }), /isn't opened here/);
  assert.equal((await app.run(read, "SELECT * FROM fine")).state, "ended");
});

test("manage and tree", { skip }, async () => {
  const manage = async (task: DbTask, database: string | null = null) => {
    const asks = await app.dbs.manage({ id: ask, database, task, yes: null });
    assert.equal(messageOf(await app.dbs.manage({ id: ask, database, task, yes: asks.state === "asks" ? asks.token : "" })).trim(), "", task.do);
    return JSON.stringify(asks);
  };
  await manage({ do: "database.create", name: "o`ther; ä", owner: null });
  await manage({ do: "database.drop", name: "o`ther; ä" });
  const shown = await manage({ do: "login.create", name: "it's@127.0.0.1", password: "hunter\\2'", canLogin: true, makesDatabases: false, makesLogins: false, memberOf: [] });
  assert.ok(!shown.includes("hunter"));
  await manage({ do: "grant", login: "it's@127.0.0.1", on: { kind: "database", schema: null, name: "shop" }, may: ["SELECT"] });
  const as = await app.dbs.connections.try(null, myForm(server.port, "ask", { user: typed("it's"), password: typed("hunter\\2'"), database: typed("shop") }));
  assert.equal(as.ok, true, as.message);
  assert.ok((await app.dbs.logins({ id: ask })).logins.some((l) => l.name === "it's@127.0.0.1"));
  await manage({ do: "login.drop", name: "it's@127.0.0.1" });
  await manage({ do: "column.add", schema: null, table: "loose", name: "b", type: "varchar(10)", nullable: false, default: "'it''s'" });
  await manage({ do: "column.change", schema: null, table: "loose", name: "b", to: "c", type: "varchar(20)" });
  const loose = await app.dbs.table({ id: ask, database: null, schema: null, name: "loose" });
  assert.deepEqual(loose.columns.map((c) => [c.name, c.type, c.nullable, c.default]), [["a", "int", true, null], ["c", "varchar(20)", false, "it's"]]);
  const odd = await app.dbs.table({ id: ask, database: null, schema: null, name: "odd `name` ?" });
  assert.deepEqual(odd.columns[2]!.to, { schema: null, table: "people", column: "id" });
  assert.match(odd.text, /^CREATE TABLE/);
  assert.match((await app.dbs.source({ id: ask, database: null, schema: null, name: "p", kind: "procedure" })).text, /DELIMITER/);
  const { objects } = await app.dbs.objects({ id: ask, database: null });
  assert.equal(objects.find((o) => o.name === "sneaky")?.kind, "function");
  assert.ok((await app.dbs.databases({ id: ask })).databases.some((d) => d.name === "shop"));
  assert.ok((await app.dbs.sessions({ id: ask })).sessions.some((s) => s.own));
  assert.ok((await app.dbs.names({ id: ask, database: null })).tables.length >= 4);
  assert.match((await app.dbs.explain({ id: ask, database: null, tab: "x", sql: "DELETE FROM people WHERE id = 2" })).text, /people/);
});

test("quotes are read as the database is set", { skip }, async () => {
  await app.sure(ask, "SET SESSION sql_mode = 'NO_BACKSLASH_ESCAPES,ANSI_QUOTES'", { tab: "modes" });
  const run = await app.run(ask, "SELECT '\\'; DELETE FROM people -- '", { tab: "modes" });
  assert.equal(run.state, "asks");
  assert.equal(run.state === "asks" && run.checks.length, 2);
});

test("errors: plain words, the place, and never the password", { skip }, async () => {
  const run = await app.run(ask, "SELECT 1;\nSELECT 1,\n nope FROM people");
  const part = run.state === "ended" ? run.parts.at(-1)! : null;
  assert.ok(part?.kind === "error" && part.at === 21, JSON.stringify(run));
  const syntax = await app.run(ask, "SELECT 1;\nSELECT 1 FROMM people x");
  assert.match(messageOf(syntax), /can't be read as SQL/);
  const wrong = await app.dbs.connections.try(null, myForm(server.port, "ask", { password: typed("wrong-word") }));
  assert.match(wrong.message, /doesn't accept this user and password/);
  assert.match((await app.dbs.connections.try(null, myForm(server.port, "ask", { encrypt: "checked" }))).message, /certificate/);
});
