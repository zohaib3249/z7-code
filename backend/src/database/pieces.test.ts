import assert from "node:assert/strict";
import { test } from "node:test";
import { CsvReader, csvField, plainField } from "./csv.ts";
import { hidePasswords, holdsPassword } from "./names.ts";
import { checkFields } from "./connections.ts";
import { relevant } from "./claude.ts";
import { planOf } from "./tasks.ts";
import { form } from "./test/world.ts";
import { Tokens } from "./tokens.ts";
import type { DbTask } from "../../../shared/database.ts";

test("csv: every way to cut it gives the same rows", () => {
  const text = '﻿a,"b ""q""",c\r\n1,"x,\r\ny",\n,"",z\n"last"';
  const wanted = [["a", 'b "q"', "c"], ["1", "x,\r\ny", null], [null, "", "z"], ["last"]];
  const whole = new CsvReader();
  assert.deepEqual([...whole.read(text), ...whole.end()], wanted);
  for (let size = 1; size < 9; size += 1) {
    const reader = new CsvReader(",");
    const rows = [];
    for (let i = 1; i < text.length; i += size) rows.push(...reader.read(text.slice(i, i + size)));
    assert.deepEqual([...rows, ...reader.end()], wanted, String(size));
  }
  const german = new CsvReader();
  assert.deepEqual([...german.read("a;b\n1,5;2\n"), ...german.end()], [["a", "b"], ["1,5", "2"]]);
});

test("csv: a sheet runs nothing, numbers stay numbers, and it comes back the same", () => {
  for (const evil of ["=1+1", "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)", "\t=1", "'=1", "''=1"]) {
    const field = csvField(evil);
    const [row] = [...new CsvReader(",").read(`${field}\n`)];
    assert.match(row![0]!, /^'/, evil);
    assert.equal(plainField(row![0]!), evil);
  }
  for (const plain of ["-5", "+1.5e10", "it's", "a-b", ""]) assert.equal(csvField(plain).replaceAll('"', ""), plain);
});

test("passwords are hidden in what is shown and not kept in the history", () => {
  for (const sql of ["CREATE ROLE a LOGIN PASSWORD 'hunter2'", "create user a@b identified by 'hunter2'", "ALTER USER a IDENTIFIED WITH caching_sha2_password BY 'hunter2'", "ALTER LOGIN a WITH PASSWORD = N'hunter2'", "SELECT dblink('host=x password=hunter2 user=y')", "CREATE SUBSCRIPTION s CONNECTION 'postgres://u:hunter2@h/d' PUBLICATION p", "SET PASSWORD = 'hunter2'", "ALTER ROLE a PASSWORD 'it''s hunter2"]) {
    assert.ok(!hidePasswords(sql).includes("hunter2"), hidePasswords(sql));
    assert.equal(holdsPassword(sql, true), true, sql);
  }
  assert.equal(holdsPassword("UPDATE users SET passwd = 'hunter2'", false), true);
  assert.equal(holdsPassword("SELECT password_hash FROM users", true), false);
});

test("tokens: once, for a few minutes", () => {
  let now = 0;
  const tokens = new Tokens(() => now);
  const token = tokens.give("a", ["x"]);
  assert.equal(tokens.take(token, "a", ["x"]), true);
  assert.equal(tokens.take(token, "a", ["x"]), false);
  const late = tokens.give("a", ["x"]);
  now = 6 * 60_000;
  assert.equal(tokens.take(late, "a", ["x"]), false);
});

test("the form: no address with a password in it, no other keys kept", () => {
  const typed = (value: string) => ({ from: "typed" as const, value });
  for (const host of ["postgres://u:p@h/d", "u:p@h", "h?password=x"]) assert.throws(() => checkFields(form({ kind: "postgres", host: typed(host) })), /only the name of the computer/);
  assert.throws(() => checkFields(form({ kind: "postgres", host: typed("h"), user: { from: "pod", name: "X" } })), /through Kubernetes/);
  assert.throws(() => checkFields(form({ kind: "postgres", host: typed("h"), port: typed("99999") })), /port/);
  assert.ok(!("secret" in checkFields({ ...form({ kind: "postgres", host: typed("h") }), secret: "x" } as never)));
});

test("what each kind can't do is said in plain words; names are quoted its way", () => {
  const plan = (task: DbTask, kind: "mysql" | "sqlserver" | "postgres" | "sqlite") => planOf(task, { kind }).steps.map((s) => s.shown).join("; ");
  assert.throws(() => plan({ do: "database.rename", name: "a", to: "b" }, "mysql"), /can't rename/);
  assert.throws(() => plan({ do: "schema.create", name: "a" }, "sqlite"), /no schemas/);
  assert.throws(() => plan({ do: "session.stop", id: "5", whole: false }, "sqlserver"), /whole session/);
  assert.throws(() => plan({ do: "session.stop", id: "5; DROP", whole: true }, "postgres"), /not there/);
  assert.equal(plan({ do: "table.drop", schema: "d]b", name: "a]; DROP" }, "sqlserver"), "DROP TABLE [d]]b].[a]]; DROP]");
  assert.equal(plan({ do: "table.drop", schema: null, name: "a`b" }, "mysql"), "DROP TABLE `a``b`");
  assert.equal(plan({ do: "login.create", name: "o'n@%", password: "p\\'", canLogin: true, makesDatabases: false, makesLogins: false, memberOf: [] }, "mysql"), "CREATE USER 'o''n'@'%' IDENTIFIED BY '••••••'");
  assert.equal(planOf({ do: "login.create", name: "a", password: "p\\'", canLogin: true, makesDatabases: false, makesLogins: false, memberOf: [] }, { kind: "mysql" }).steps[0]!.sql, "CREATE USER 'a'@'%' IDENTIFIED BY 'p\\\\'''");
  assert.match(plan({ do: "table.rename", schema: "dbo", name: "it's", to: "x" }, "sqlserver"), /EXEC sp_rename '\[dbo\]\.\[it''s\]', 'x'/);
  assert.equal(plan({ do: "grant", login: "a", on: { kind: "schema", schema: null, name: "s" }, may: ["select"] }, "sqlserver"), "GRANT SELECT ON SCHEMA::[s] TO [a]");
});

test("Claude gets the tables a question is about", () => {
  const tables = [...Array.from({ length: 200 }, (_, i) => ({ schema: null, name: `thing_${i}`, kind: "table" as const, columns: [{ name: "id", type: "int" }] })), { schema: null, name: "customer_orders", kind: "table" as const, columns: [{ name: "id", type: "int" }] }];
  assert.equal(relevant({ schemas: [], tables, functions: [], cut: false }, "How many orders did each customer make?", "postgres")[0]!.name, "customer_orders");
});
