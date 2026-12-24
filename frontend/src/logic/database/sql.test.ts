import assert from "node:assert/strict";
import { test } from "node:test";
import type { DbKind } from "../../../../shared/database.ts";
import { quoteName, statementAt, statements, tableName, tokens } from "./sql.ts";

const split = (text: string, kind: DbKind = "postgres") => statements(text, kind).map((s) => s.text);

test("a ; in a text, a comment or a function's body ends nothing", () => {
  assert.deepEqual(split("select ';' ; -- a;b\nselect 1 /* ; /* ; */ ; */ + 1;\n"), ["select ';'", "select 1 /* ; /* ; */ ; */ + 1"]);
  assert.deepEqual(split("create function f() returns int as $x$ begin; return 1; end $x$ language plpgsql; select 2"), ["create function f() returns int as $x$ begin; return 1; end $x$ language plpgsql", "select 2"]);
  assert.deepEqual(split("select 'it''s;', E'a\\';b'; select 2"), ["select 'it''s;', E'a\\';b'", "select 2"]);
  assert.deepEqual(split('select "a;b", \'\\\';\'; select 2 # x;y', "mysql"), ['select "a;b", \'\\\';\'', "select 2"]);
});
test("the body of a trigger stays in one piece", () => {
  const trigger = "create trigger t after insert on a begin update b set x = case when 1 then 2 end; delete from c; end";
  assert.deepEqual(split(`${trigger}; select 1;`, "sqlite"), [trigger, "select 1"]);
  assert.deepEqual(split("begin; select 1; end;", "sqlite"), ["begin", "select 1", "end"]);
});
test("GO alone on a line ends a batch, only on SQL Server", () => {
  assert.deepEqual(split("select 1\nGO\nselect go from a", "sqlserver"), ["select 1", "select go from a"]);
});
test("nothing that is never closed hangs or loses text", () => {
  for (const t of ["select 'abc", "/* a", "/*", '"', "$$ a", "[", "'"]) assert.ok(tokens(t, "postgres").at(-1)!.to === t.length);
});
test("the statement at the cursor", () => {
  const text = "select 1;\n\nselect 2;  select 3\n\n";
  const found = (offset: number) => statementAt(text, offset, "postgres")?.text;
  assert.equal(found(0), "select 1");
  assert.equal(found(9), "select 1"); // right behind the ;
  assert.equal(found(10), "select 1"); // the empty line
  assert.equal(found(12), "select 2");
  assert.equal(found(20), "select 2");
  assert.equal(found(25), "select 3");
  assert.equal(found(text.length), "select 3");
  assert.equal(statementAt("  -- only words\n", 3, "postgres"), null);
  assert.equal(statementAt("\n\nselect 1", 0, "postgres")?.text, "select 1");
});
test("names get quotes only when they need them", () => {
  assert.equal(quoteName("orders", "postgres"), "orders");
  assert.equal(quoteName("Orders", "postgres"), '"Orders"');
  assert.equal(quoteName("Order_2", "mysql"), "Order_2");
  assert.equal(quoteName("user", "mysql"), "`user`");
  assert.equal(quoteName("a]b", "sqlserver"), "[a]]b]");
  assert.equal(tableName("public", "orders", "postgres"), "orders");
  assert.equal(tableName("my shop", "orders", "postgres"), '"my shop".orders');
});
