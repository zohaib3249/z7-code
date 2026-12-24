import assert from "node:assert/strict";
import { test } from "node:test";
import type { DbKind, DbNames, DbTable } from "../../../../shared/database.ts";
import { offers, placeAt } from "./complete.ts";

const col = (name: string, type = "text") => ({ name, type });
const names: DbNames = {
  schemas: ["public", "stock"],
  tables: [
    { schema: "public", name: "orders", kind: "table", columns: [col("id", "int"), col("customer_id", "int"), col("total", "numeric")] },
    { schema: "public", name: "customers", kind: "table", columns: [col("id", "int"), col("email"), col("Full Name")] },
    { schema: "stock", name: "items", kind: "table", columns: [col("sku"), col("amount", "int")] },
    { schema: "public", name: "categories", kind: "table", columns: [col("id", "int")] },
    { schema: "public", name: "notes", kind: "table", columns: [col("id", "int"), col("category_id", "int")] },
  ],
  functions: ["my_total"],
  cut: false,
};
const orders = { schema: "public", name: "orders", kind: "table", columns: [{ name: "customer_id", to: { schema: "public", table: "customers", column: "id" } }] } as unknown as DbTable;
const known = (_: string | null, name: string) => (name === "orders" ? orders : null);

/** `|` is the cursor. The best ones first. */
function at(text: string, kind: DbKind = "postgres") {
  const offset = text.indexOf("|");
  const place = placeAt(text.replace("|", ""), offset, kind, names);
  const all = offers(place, kind, names, known).sort((a, b) => a.rank - b.rank);
  return { place, all, labels: all.map((o) => o.label), first: all.filter((o) => o.rank <= 1).map((o) => o.label) };
}

test("tables after FROM and JOIN, with their schema when it is needed", () => {
  assert.deepEqual(at("select * from |").first, ["orders", "customers", "categories", "notes"]);
  assert.equal(at("select * from |").all.find((o) => o.label === "items")!.insert, "stock.items");
  assert.equal(at("select * from orders o join cu|").first[0], "customers"); // what orders points to
  assert.deepEqual(at("select * from orders, |").first.slice(0, 1), ["customers"]);
  assert.deepEqual(at("select * from stock.|").first, ["items"]);
  assert.ok(at("update |").first.includes("orders"));
  assert.ok(at("insert into |").first.includes("orders"));
});
test("columns of the tables that are used, also when FROM comes after the cursor", () => {
  assert.deepEqual(at("select o.| from orders o").first, ["id", "customer_id", "total"]);
  assert.deepEqual(at("select | from orders").first, ["id", "customer_id", "total"]);
  assert.ok(at("select id, tot| from orders").first.includes("total"));
  assert.ok(at("select * from orders where |").first.includes("customer_id"));
  assert.deepEqual(at("select | from orders o join customers c on true").first.slice(0, 3), ["o.id", "customer_id", "total"]);
  assert.equal(at("select c.| from customers c").all.find((o) => o.label === "Full Name")!.insert, '"Full Name"');
  assert.deepEqual(at("select * from orders; select * from customers where |").first, ["id", "email", "Full Name"]);
});
test("a name can be a table's own, and one inside sees those around it", () => {
  assert.deepEqual(at("select orders.| from orders").first, ["id", "customer_id", "total"]);
  assert.deepEqual(at("select * from customers c where exists (select 1 from orders o where o.customer_id = c.|)").first, ["id", "email", "Full Name"]);
  assert.ok(!at("select | from (select id from orders) x").first.includes("total"));
});
test("WITH and a SELECT in FROM give their own columns", () => {
  assert.deepEqual(at("with big as (select id, total as money from orders) select | from big").first, ["id", "money"]);
  assert.ok(at("with big as (select 1) select * from |").first.includes("big"));
  assert.deepEqual(at("select x.| from (select o.*, count(*) as n from orders o) x").first, ["id", "customer_id", "total", "n"]);
});
test("a join is offered whole, by the database's rule, else by its name", () => {
  assert.equal(at("select * from orders o join customers c |").first[0], "on o.customer_id = c.id");
  assert.equal(at("SELECT * FROM orders o JOIN customers c ON |").first[0], "o.customer_id = c.id");
  const guess = at("select * from notes n join categories k on |").all[0]!;
  assert.deepEqual([guess.label, guess.detail], ["n.category_id = k.id", "by its name"]);
});
test("INSERT and UPDATE offer the columns of their table alone", () => {
  assert.deepEqual(at("insert into orders (|").labels, ["id", "customer_id", "total"]);
  assert.deepEqual(at("insert into orders (id, |)").labels, ["id", "customer_id", "total"]);
  assert.deepEqual(at("update orders set |").first, ["id", "customer_id", "total"]);
});
test("a word where only a word can follow", () => {
  assert.ok(at("select * from orders |").first.includes("where"));
  assert.ok(at("SELECT * FROM orders WH|").first.includes("WHERE"));
  assert.ok(at("select id | from orders").first.includes("from"));
  assert.ok(at("select * | orders").first.includes("from"));
  assert.ok(at("|").first.includes("SELECT"));
  assert.ok(at("select 1; |").first.includes("SELECT"));
  assert.ok(at("sel|").first.includes("select"));
  assert.ok(!at("SELECT * FROM t |", "sqlserver").labels.includes("LIMIT"));
});
test("a short name for a table is not taken for a word of SQL", () => {
  for (const t of ["select * from orders o|", "select * from stock.items i|", "select * from orders o join customers c|"]) assert.deepEqual(at(t).labels, [], t);
  assert.ok(at("select * from orders wh|").first.includes("where"));
  assert.ok(at("select * from orders o w|").first.includes("where"));
});
test("functions beside columns, also the database's own", () => {
  assert.ok(at("select | from orders").labels.includes("my_total"));
  assert.equal(at("select cou| from orders").all.find((o) => o.label === "count")!.insert, "count()");
  assert.ok(at("select count(|) from orders").first.includes("id"));
});
test("nothing in a text, a comment, a number or after AS", () => {
  for (const t of ["select 'a|'", "select 'a|", "-- a|", "/* | */", "select 12|", "select id as |"]) assert.deepEqual(at(t).labels, [], t);
  assert.ok(at("select 'a' |").labels.length > 0);
});
test("what is being written is replaced, not doubled", () => {
  const { place } = at("select * from ord|");
  assert.deepEqual([place.from, place.to], [14, 17]);
  assert.deepEqual(at("select cust| from orders").place.used.map((u) => u.name), ["orders"]);
});
