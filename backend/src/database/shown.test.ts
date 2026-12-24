import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DbTask } from "../../../shared/database.ts";
import { firstOf } from "./driver.ts";
import { madeBy, shownOf, withDatabase, withRenamed } from "./shown.ts";
import { type App, newApp, NO_POSTGRES, pgForm, type Server, throwawayPostgres } from "./test/world.ts";

test("the usual one, what was picked, and what is gone or new", () => {
  assert.deepEqual(shownOf(undefined, ["a", "b"], "b"), ["b"]);
  assert.deepEqual(shownOf({ only: ["c", "a", "gone"] }, ["a", "b", "c", "new"], "b"), ["a", "c"]);
  assert.deepEqual(shownOf({ only: ["gone"] }, ["a", "b"], "b"), ["b"]);
  assert.deepEqual(shownOf({ only: [] }, ["a", "b"], "b"), []);
  assert.deepEqual(shownOf({ made: ["mine"] }, ["a", "mine"], "a"), ["a", "mine"]);
  assert.deepEqual(withRenamed({ databases: { only: ["a", "b"] }, schemas: { a: { only: ["x"] } } }, "a", "z"), { databases: { only: ["z", "b"] }, schemas: { z: { only: ["x"] } } });
  assert.deepEqual(shownOf(withDatabase({}, "n").databases, ["n", "p"], "p"), ["n", "p"]);
  // MySQL and SQL Server: never one of the server itself.
  assert.equal(firstOf(["mysql", "shop", "sys"], null, ["mysql", "sys"]), "shop");
  assert.equal(firstOf(["app", "master", "zoo"], "master", ["master"]), "app");
  assert.equal(firstOf(["app", "master", "zoo"], "zoo", ["master"]), "zoo");
});
test("what a statement makes", () => {
  assert.deepEqual(madeBy('CREATE SCHEMA IF NOT EXISTS Stock; create database "My ""shop"""; CREATE SCHEMA AUTHORIZATION joe', "postgres"), [{ what: "schema", name: "stock" }, { what: "database", name: 'My "shop"' }]);
  assert.deepEqual(madeBy("create schema `a``b`", "mysql"), [{ what: "database", name: "a`b" }]);
  assert.deepEqual(madeBy("CREATE SCHEMA [a b]", "sqlserver"), [{ what: "schema", name: "a b" }]);
});

let server: Server;
let app: App;
let id: string;
const skip = NO_POSTGRES;
before(async () => {
  if (skip) return;
  server = await throwawayPostgres();
  app = newApp();
  id = (await app.dbs.save({ id: null, fields: pgForm(server.port, "change") })).id;
});
after(async () => {
  if (skip) return;
  await app.close();
  await server.stop();
});
const manage = async (database: string | null, task: DbTask) => {
  const asks = await app.dbs.manage({ id, database, task, yes: null });
  assert.equal(asks.state, "asks");
  const done = await app.dbs.manage({ id, database, task, yes: asks.state === "asks" ? asks.token : null });
  assert.ok(done.state === "ended" && done.parts.every((p) => p.kind !== "error"), JSON.stringify(done));
};
const schemas = async (database: string | null) => (await app.dbs.objects({ id, database })).schemas;
const tables = async (database: string) => (await app.dbs.names({ id, database })).tables.map((t) => `${t.schema}.${t.name}`);

test("tree: the first database and public, the rest off until it is ticked", { skip }, async () => {
  await app.sure(id, "CREATE TABLE here (a int)");
  // Made elsewhere, so nothing of it is ticked.
  const away = await app.dbs.save({ id: null, fields: pgForm(server.port, "change", { name: "Away" }) });
  for (const name of ["billing", "shop"]) await app.sure(away.id, `CREATE DATABASE ${name}`);
  await app.sure(away.id, "CREATE TABLE orders (a int); CREATE SCHEMA stock; CREATE TABLE stock.items (a int); CREATE SCHEMA audit", { database: "shop" });
  await app.sure(away.id, "CREATE SCHEMA app; CREATE TABLE app.bills (a int)", { database: "billing" });

  assert.deepEqual(await app.dbs.tree({ id }), { databases: ["billing", "postgres", "shop"], shown: ["postgres"] });
  app.dbs.show({ id, database: null, names: ["shop", "billing", "gone"] });
  assert.deepEqual((await app.dbs.tree({ id })).shown, ["billing", "shop"]);
  assert.deepEqual((await app.dbs.databases({ id })).databases.length, 3);

  const shop = await app.dbs.objects({ id, database: "shop" });
  assert.deepEqual([shop.schemas, shop.all, shop.objects.map((o) => o.name)], [["public"], ["audit", "public", "stock"], ["orders"]]);
  assert.deepEqual(await tables("shop"), ["public.orders"]);
  // Nothing in public there: the first with tables.
  assert.deepEqual(await schemas("billing"), ["app"]);

  app.dbs.show({ id, database: "shop", names: ["stock"] });
  assert.deepEqual([await schemas("shop"), await tables("shop")], [["stock"], ["stock.items"]]);
  app.dbs.show({ id, database: "shop", names: [] });
  assert.deepEqual([await schemas("shop"), await tables("shop")], [[], []]);
  // What was typed reaches it all the same.
  assert.deepEqual(await app.rows(id, "SELECT count(*) FROM stock.items", { database: "shop" }), [["0"]]);
});
test("tree: what is made in the app is ticked, and the choice stays with the connection", { skip }, async () => {
  app.dbs.show({ id, database: null, names: ["shop"] });
  app.dbs.show({ id, database: "shop", names: ["public"] });
  await manage(null, { do: "database.create", name: "fresh", owner: null });
  await manage("shop", { do: "schema.create", name: "mine" });
  await app.sure(id, "CREATE SCHEMA typed", { database: "shop" });
  assert.deepEqual((await app.dbs.tree({ id })).shown, ["fresh", "shop"]);
  assert.deepEqual(await schemas("shop"), ["mine", "public", "typed"]);
  await manage(null, { do: "database.rename", name: "fresh", to: "newer" });
  assert.deepEqual((await app.dbs.tree({ id })).shown, ["newer", "shop"]);
  // The form knows nothing of it.
  await app.dbs.save({ id, fields: pgForm(server.port, "change", { name: "Renamed" }) });
  assert.deepEqual((await app.dbs.tree({ id })).shown, ["newer", "shop"]);
  assert.deepEqual(await schemas("shop"), ["mine", "public", "typed"]);
});
