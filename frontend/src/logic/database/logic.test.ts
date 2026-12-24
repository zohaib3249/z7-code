import assert from "node:assert/strict";
import { test } from "node:test";
import type { DbConnection, DbFound, DbGiven, DbObject, DbRows, DbTable, KubeVariable } from "../../../../shared/database.ts";
import { addRow, asEdits, changesOf, mergeInto, othersElsewhere, otherText, rowId, staleText, touched, wholeOf, type Step } from "./edits.ts";
import { lastFailure, stateLine } from "./steps.ts";
import { doubt, fieldsOf, formOf, guess, guessed, newForm, withContext, withoutMissing, withStage } from "./form.ts";
import { addressOf, formFound, saidOf } from "./found.ts";
import { copied, moved, readable, seen } from "./grid.ts";
import { closeTabs, keepTabs, keptTabs, NO_TABS, openManage, openQuery, openTable, readTabs, withoutConnection } from "./tabs.ts";
import { lately, treeFind, treeKey, treeRows, type Loaded, type Objects, type Place } from "./tree.ts";

const result: Pick<DbRows, "columns" | "rows"> = {
  columns: [{ name: "id", type: "int8", numeric: true }, { name: "Full name", type: "text", numeric: false }, { name: "more", type: "jsonb", numeric: false }],
  rows: [["1", "O'Neil", '{"a":1}'], ["12345678901234567890", null, null], ["3", "", { cut: "abc", length: 9000 }]],
};
const all = { top: 0, bottom: 2, left: 0, right: 2 };
const pg = { kind: "postgres" as const, table: "people" };

test("copy: a tab or a line in a value does not tear the table", () => {
  const rows = { ...result, rows: [["1", "a\tb", 'x\n"y"']] };
  assert.equal(copied(rows, { ...all, bottom: 0 }, "tab", pg).text, '1\t"a\tb"\t"x\n""y"""');
  assert.equal(copied(rows, { top: 0, bottom: 0, left: 1, right: 1 }, "tab", pg).text, "a\tb"); // one cell: as it is
});
test("copy: NULL, empty text and long values", () => {
  const { text, cut } = copied(result, all, "csv", pg);
  assert.equal(text, 'id,Full name,more\n1,O\'Neil,"{""a"":1}"\n12345678901234567890,,\n3,"",abc…');
  assert.equal(cut, true);
  assert.equal(copied(result, { ...all, bottom: 1 }, "csv", pg).cut, false);
});
test("copy: JSON keeps kinds, and digits a number can't hold", () => {
  const rows = JSON.parse(copied(result, { ...all, bottom: 1 }, "json", pg).text);
  assert.deepEqual(rows, [{ id: 1, "Full name": "O'Neil", more: { a: 1 } }, { id: "12345678901234567890", "Full name": null, more: null }]);
});
test("copy: INSERT is right SQL", () => {
  assert.equal(copied(result, { ...all, bottom: 1 }, "insert", pg).text, `INSERT INTO people (id, "Full name", more) VALUES\n  (1, 'O''Neil', '{"a":1}'),\n  (12345678901234567890, NULL, NULL);`);
});
test("keys move and mark, never past the edge", () => {
  const size = { rows: 10, cols: 3, page: 5, far: false, hold: false };
  const start = { from: { row: 1, col: 1 }, to: { row: 1, col: 1 } };
  assert.deepEqual(moved(start, "ArrowDown", { ...size, hold: true }), { from: { row: 1, col: 1 }, to: { row: 2, col: 1 } });
  assert.deepEqual(moved(start, "PageUp", size)!.to, { row: 0, col: 1 });
  assert.deepEqual(moved(start, "End", { ...size, far: true })!.to, { row: 9, col: 2 });
  assert.equal(moved(start, "a", size), null);
});
test("only the columns that are seen are drawn", () => {
  assert.deepEqual(seen([100, 200, 300, 400], 150, 310), [1, 3]);
  assert.deepEqual(seen([100], 0, 900), [0, 0]);
});
test("JSON is laid out, unless that would change it", () => {
  assert.equal(readable('{"a":1}'), '{\n  "a": 1\n}');
  assert.equal(readable('{"a":12345678901234567890}'), null);
  assert.equal(readable("{no"), null);
});

const id = rowId(result.columns, result.rows[0]!, ["id"])!;
test("edits: the same cell twice is one change, back to the old value is none", () => {
  const set = (value: string | null): Step => ({ do: "set", row: id, column: "Full name", value, was: "O'Neil" });
  assert.deepEqual(asEdits([set("A"), set("B")]), [{ do: "update", key: { id: "1" }, set: { "Full name": "B" }, was: { "Full name": "O'Neil" } }]);
  assert.deepEqual(asEdits([set("A"), set("O'Neil")]), []);
  assert.equal(changesOf([set(null)]).set.get(id)!.get("Full name"), null);
});
test("edits: a new row that is deleted again was never there, a deleted one is not changed too", () => {
  const added = addRow([], 1);
  assert.deepEqual(asEdits([...added, { do: "set", row: "new:1", column: "id", value: "9", was: undefined }]), [{ do: "insert", set: { id: "9" } }]);
  assert.deepEqual(asEdits([...added, { do: "delete", rows: ["new:1"] }]), []);
  assert.deepEqual(asEdits([{ do: "set", row: id, column: "more", value: "x", was: null }, { do: "delete", rows: [id] }]), [{ do: "delete", key: { id: "1" }, was: {} }]);
});
test("edits: what was there goes along, only whole values, and the last look counts", () => {
  const [long] = asEdits([{ do: "set", row: id, column: "more", value: "x", was: { cut: "abc", length: 9000 } }]);
  assert.deepEqual(long, { do: "update", key: { id: "1" }, set: { more: "x" }, was: {} });
  const [again] = asEdits([{ do: "set", row: id, column: "more", value: "x", was: "old" }, { do: "set", row: id, column: "more", value: "y", was: "newer" }]);
  assert.deepEqual(again, { do: "update", key: { id: "1" }, set: { more: "y" }, was: { more: "newer" } });
  const third = rowId(result.columns, result.rows[2]!, ["id"])!;
  assert.deepEqual(asEdits([{ do: "delete", rows: [third], was: { [third]: wholeOf(result.columns, result.rows[2]!) } }]), [{ do: "delete", key: { id: "3" }, was: { id: "3", "Full name": "" } }]);
});
const other = rowId(result.columns, result.rows[1]!, ["id"])!;
const cellSet = (row: string, column: string, value: string | null, was: string | null): Step => ({ do: "set", row, column, value, was });
test("merge: both changed the cell: mine stays, theirs is what is compared, and it is marked", () => {
  const { steps, changed, gone } = mergeInto([cellSet(id, "Full name", "Mine", "O'Neil")], new Map([[id, { id: "1", "Full name": "Theirs", more: null }]]));
  assert.deepEqual(asEdits(steps), [{ do: "update", key: { id: "1" }, set: { "Full name": "Mine" }, was: { "Full name": "Theirs" } }]);
  assert.deepEqual([changed, gone], [{ rows: 1, columns: ["Full name"] }, 0]);
  assert.match(otherText(changesOf(steps).others.get(id)!.get("Full name")!), /now: Theirs\nBefore: O'Neil/);
  // Once more: only what is new counts, and the mark says what was there first.
  const again = mergeInto(steps, new Map([[id, { "Full name": "Theirs" }]]));
  assert.equal(staleText(again), null);
  assert.equal(changesOf(again.steps).others.get(id)!.get("Full name")!.before, "O'Neil");
  assert.equal(changesOf(mergeInto(steps, new Map([[id, { "Full name": "O'Neil" }]])).steps).others.size, 0);
  assert.equal(changesOf([...steps, cellSet(id, "Full name", "Looked at it", "Theirs")]).others.size, 0);
  assert.deepEqual(asEdits(mergeInto(steps, new Map([[id, { "Full name": "Mine" }]])).steps), []);
});
test("merge: another column changed, or NULL became empty: only what I changed is looked at", () => {
  const mine = [cellSet(id, "Full name", "Mine", null)];
  assert.equal(staleText(mergeInto(mine, new Map([[id, { "Full name": null, more: "theirs" }]]))), null);
  const empty = mergeInto(mine, new Map([[id, { "Full name": "", more: null }]]));
  assert.deepEqual(changesOf(empty.steps).others.get(id)!.get("Full name"), { before: null, now: "" });
});
test("merge: a row that is gone loses its change, one on another page and one not looked at keep theirs", () => {
  const steps = [cellSet(id, "Full name", "A", "O'Neil"), cellSet(other, "more", "B", null), cellSet('{"id":"99"}', "more", "C", "old")];
  const out = mergeInto(steps, new Map([[id, null], [other, { more: "theirs" }]]));
  assert.deepEqual(asEdits(out.steps).map((e) => e.do === "update" && [e.key.id, e.was]), [["12345678901234567890", { more: "theirs" }], ["99", { more: "old" }]]);
  assert.equal(out.gone, 1);
  assert.match(staleText(out)!, /1 row changed .*\(more\)\. 1 row is not there any more\./);
  assert.equal(othersElsewhere(changesOf(out.steps), [other]).length, 0);
  assert.match(othersElsewhere(changesOf(out.steps), [id])[0]!, /^id 12345678901234567890, more\n/);
  assert.match(staleText({ changed: { rows: 0, columns: [] }, gone: 1 })!, /then save what is left/);
  assert.deepEqual(touched(steps), [id, other, '{"id":"99"}']);
});
test("merge: new rows and deletions stay, with what the row holds now", () => {
  const steps: Step[] = [...addRow([], 1), { do: "set", row: "new:1", column: "more", value: "x", was: undefined }, { do: "delete", rows: [id, other], was: { [id]: { id: "1", "Full name": "O'Neil" }, [other]: { more: null } } }];
  const out = mergeInto(steps, new Map([[id, { id: "1", "Full name": "Theirs", more: { cut: "abc", length: 9000 } }], [other, null]]));
  assert.deepEqual(asEdits(out.steps), [{ do: "delete", key: { id: "1" }, was: { id: "1", "Full name": "Theirs" } }, { do: "insert", set: { more: "x" } }]);
  assert.deepEqual([out.changed, out.gone], [{ rows: 1, columns: ["Full name"] }, 1]);
  assert.deepEqual(changesOf(out.steps).others.get(id)!.get("Full name"), { before: "O'Neil", now: "Theirs" });
});
test("edits: a row without a sure key can't be named", () => {
  assert.equal(rowId(result.columns, result.rows[0]!, []), null);
  assert.equal(rowId(result.columns, result.rows[2]!, ["more"]), null);
});

const orders = { connectionId: "c", database: "shop", schema: "public", name: "orders", object: "table" as const };
test("tabs: a table opens once, what is closed gives way to the one beside it", () => {
  let tabs = openQuery(openTable(openQuery(NO_TABS), orders));
  assert.deepEqual(tabs.all.map((t) => (t.kind === "query" ? t.title : t.kind)), ["Query 1", "table", "Query 2"]);
  tabs = openTable(tabs, orders, "structure");
  assert.equal(tabs.all.length, 3);
  assert.equal(tabs.open, tabs.all[1]!.id);
  const closed = closeTabs(tabs, [tabs.open!]);
  assert.equal(closed.open, tabs.all[2]!.id);
  assert.equal(closeTabs(closed, closed.all.map((t) => t.id)).open, null);
});
test("tabs: a removed connection takes its tables, never what was written", () => {
  const tabs = withoutConnection(openQuery(openManage(openTable(NO_TABS, orders), "c"), { connectionId: "c", sql: "select 1" }), "c");
  assert.deepEqual(tabs.all.map((t) => [t.kind, t.connectionId]), [["query", null]]);
});
test("tabs: kept over a reload; a second window has its own sessions", () => {
  const storage = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
  };
  const [mine, last] = [storage(), storage()];
  const tabs = openQuery(NO_TABS, { sql: "select 1" });
  keepTabs(tabs, mine, last);
  assert.deepEqual(keptTabs(mine, last), tabs);
  const second = keptTabs(storage(), last);
  assert.notEqual(second.open, tabs.open);
  assert.equal(second.all.find((t) => t.id === second.open)?.kind, "query");
  for (const bad of [null, "", "{}", '{"all":[{"kind":"query"},3]}']) assert.deepEqual(readTabs(bad).all, []);
});

const connection = { id: "c", state: "on", problem: null, fields: { name: "Shop", kind: "postgres", stage: "dev" } } as unknown as DbConnection;
const object = (schema: string, name: string, kind: DbObject["kind"] = "table"): DbObject => ({ schema, name, kind, rows: null, bytes: null });
const objects: Loaded<Objects> = { busy: false, error: null, data: { schemas: ["public", "stock"], all: ["public", "stock", "old"], cut: false, objects: [object("public", "orders"), object("public", "customers"), object("public", "add_tax", "function"), object("stock", "items")] } };
const rows = (filter: string, open: string[]) =>
  treeRows({ connections: [connection], toggled: new Map(open.map((k) => [k, true])), filter, databasesOf: () => ({ busy: false, error: null, data: { databases: ["billing", "shop"], shown: ["shop"] } }), objectsOf: () => objects });
test("tree: loaded level by level, the usual schema and its tables open at once", () => {
  assert.deepEqual(rows("", []).map((r) => r.label), ["Dev", "Shop"]);
  assert.deepEqual(rows("", ["c:c", "d:c:shop"]).map((r) => `${r.level}${r.label}`), ["0Dev", "1Shop", "2shop", "3public", "4Tables", "5orders", "5customers", "4Functions", "3stock", "32 of 3 shown", "21 of 2 shown"]);
});
test("tree: the filter shows hits and what they are in", () => {
  assert.deepEqual(rows("item", ["c:c", "d:c:shop"]).map((r) => r.label), ["Dev", "Shop", "shop", "stock", "Tables", "items"]);
  assert.deepEqual(rows("nothing like it", ["c:c", "d:c:shop"]), []);
});
test("tree: the keyboard", () => {
  const all = rows("", ["c:c", "d:c:shop"]);
  assert.deepEqual(treeKey(all, 5, "ArrowLeft"), { to: 4 });
  assert.deepEqual(treeKey(all, 8, "ArrowRight"), { toggle: all[8]!.key });
  assert.deepEqual(treeKey(all, 0, "ArrowUp"), { to: 0 });
  assert.deepEqual([treeFind(all, 5, "c"), treeFind(all, 6, "o"), treeFind(all, 0, "x")], [6, 5, null]);
});
test("tree: production stands apart, and the tables one needs at the top", () => {
  const live = { ...connection, id: "l", fields: { ...connection.fields, name: "Live", stage: "prod" } } as DbConnection;
  const place = (name: string, connectionId = "c"): Place => ({ connectionId, database: "shop", schema: "public", name, object: "table" });
  const recent = lately(lately([], place("orders")), place("customers"));
  const all = (filter = "", pinned = [place("orders"), place("gone", "nobody")]) => treeRows({ connections: [live, connection], toggled: new Map(), filter, databasesOf: () => ({ busy: false, error: null, data: null }), objectsOf: () => objects, pinned, recent }).map((r) => `${r.level}${r.label}`);
  assert.deepEqual(all(), ["0Pinned", "1orders", "0Recent", "1customers", "0Dev", "1Shop", "0Production", "1Live"]);
  assert.deepEqual(all("live"), ["0Production", "1Live"]);
  assert.deepEqual(all("ord"), ["0Pinned", "1orders"]);
});
test("tree: a table opens to its columns", () => {
  const table = { columns: [{ name: "id", type: "int", key: true }, { name: "total", type: "numeric", key: false }] } as DbTable;
  const key = "o:c:shop:public:table:orders";
  const all = (tableOf: () => Loaded<DbTable>) => treeRows({ connections: [connection], toggled: new Map(["c:c", "d:c:shop", key].map((k) => [k, true])), filter: "", databasesOf: () => ({ busy: false, error: null, data: { databases: ["shop"], shown: ["shop"] } }), objectsOf: () => objects, tableOf });
  assert.deepEqual(all(() => ({ data: table, error: null, busy: false })).slice(5, 9).map((r) => `${r.level}${r.label}`), ["5orders", "6id", "6total", "5customers"]);
  assert.equal(all(() => ({ data: null, error: "Gone.", busy: false }))[6]!.label, "Gone.");
});

const v = (name: string, like: KubeVariable["like"]): KubeVariable => ({ name, like, from: "secret", source: "app" });
test("form: guesses take the main database, never a cache or a mail server", () => {
  const all = [v("REDIS_HOST", "host"), v("DB_HOST_REPLICA", "host"), v("DB_HOST", "host"), v("SMTP_PASSWORD", "password"), v("PGPASSWORD", "password")];
  assert.equal(guess(all, "host", "postgres"), "DB_HOST");
  assert.equal(guess(all, "password", "postgres"), "PGPASSWORD");
  assert.equal(guess([v("REDIS_HOST", "host")], "host", "postgres"), null);
  const form = guessed({ ...newForm(), values: { ...newForm().values, host: { from: "typed", value: "mine", name: "" } } }, all);
  assert.equal(form.values.host.value, "mine");
  assert.equal(form.values.password.name, "PGPASSWORD");
});
test("form: prod starts read only, unless picked otherwise", () => {
  assert.equal(withStage(newForm(), "prod").may, "read");
  assert.equal(withStage(withStage(newForm(), "prod"), "dev").may, "ask");
  assert.equal(withStage({ ...newForm(), may: "ask", mayPicked: true }, "prod").may, "ask");
});
test("form: what is missing is said; an untouched password stays", () => {
  assert.equal((fieldsOf(newForm()) as { at: string }).at, "name");
  const form = { ...newForm(), name: "Shop", hasPassword: true, values: { ...newForm().values, host: { from: "typed" as const, value: "localhost", name: "" }, user: { from: "typed" as const, value: "me", name: "" } } };
  const { fields } = fieldsOf(form) as Extract<ReturnType<typeof fieldsOf>, { fields: unknown }>;
  assert.deepEqual([fields.password, fields.port], [{ from: "typed", value: null }, { from: "typed", value: "5432" }]);
  assert.deepEqual(fieldsOf(formOf({ fields, hasPassword: true } as DbConnection)), { fields });
  assert.equal((fieldsOf({ ...form, by: "kube" }) as { at: string }).at, "context");
});
test("form: an address in one variable is enough", () => {
  const form = guessed({ ...newForm(), name: "Shop", by: "kube", context: "dev", namespace: "shop", target: { kind: "deployment", name: "api" } }, [v("REDIS_URL", "url"), v("DATABASE_URL", "url")]);
  const { fields } = fieldsOf(form) as Extract<ReturnType<typeof fieldsOf>, { fields: unknown }>;
  assert.deepEqual([fields.host, fields.port, fields.user], [{ from: "pod", name: "DATABASE_URL" }, null, null]);
});

test("form: a cluster called prod makes it prod and read only, unless the stage was picked", () => {
  assert.deepEqual([withContext(newForm(), "arn:aws:eks:eu-1:12:cluster/shop-prod")].map((f) => [f.stage, f.may, f.context.slice(-4)]), [["prod", "read", "prod"]]);
  assert.equal(withContext(newForm(), "staging-eu").stage, "qa");
  assert.equal(withContext(newForm(), "products").stage, "local");
  assert.equal(withContext({ ...newForm(), stage: "qa", stagePicked: true }, "prod-eu").stage, "qa");
});

test("form: no variable for the user leaves it empty and says so; a wrong or double one is named", () => {
  const all = [v("REWARDS_DB_PORT", "port"), v("REWARDS_DB_HOST", "host"), v("REWARDS_DB_NAME", "database"), v("REWARDS_DB_PASSWORD", "password")];
  for (const order of [all, [...all].reverse()]) {
    const form = guessed(newForm(), order);
    assert.deepEqual([form.values.user, form.values.port.name], [{ from: "typed", value: "", name: "" }, "REWARDS_DB_PORT"]);
    assert.match(doubt(form.values, "user", order)!, /^No variable of the pod looks like a user name/);
    assert.equal(doubt(form.values, "user", null), null);
  }
  const set = (user: string) => ({ ...guessed(newForm(), all).values, user: { from: "pod" as const, value: "", name: user } });
  for (const known of [all, null]) assert.equal(doubt(set("REWARDS_DB_PORT"), "user", known), "By its name, REWARDS_DB_PORT holds the port. Choose the variable with the user name.");
  assert.equal(doubt(set("REWARDS_DB_PORT"), "port", all), null);
  assert.equal(doubt(set("REWARDS_DB_USER"), "user", all), null);
  const twice = { ...set("LOGIN"), database: { from: "pod" as const, value: "", name: "LOGIN" } };
  assert.match(doubt(twice, "user", all)!, /also chosen for the name of the database/);
  assert.equal(doubt(guessed(newForm(), [v("DATABASE_URL", "url")]).values, "user", [v("DATABASE_URL", "url")]), null);
});
test("form: another app keeps the variables it has too, and lets go of the rest", () => {
  const form = guessed(newForm(), [v("DB_HOST", "host"), v("DB_USER", "user")]);
  const next = withoutMissing({ ...form, values: { ...form.values, port: { from: "pod", value: "", name: "BY_HAND" } } }, form.values, [v("DB_USER", "user")]);
  assert.deepEqual([next.values.host.name, next.values.user.name, next.values.port.name], ["", "DB_USER", "BY_HAND"]);
});

const found = (patch: Partial<DbFound>): DbFound => ({ id: "f1", kind: "postgres", host: "127.0.0.1", port: 5433, user: "me", database: "shop", file: null, encrypt: null, password: "found", from: [{ text: "ecom-be/.env, DATABASE_URL", path: "/w/ecom-be/.env", example: false }], place: "here", running: true, added: null, notes: [], ...patch });
test("found: it fills the form, and the password is only named", () => {
  const form = formFound(found({}));
  assert.deepEqual([form.name, form.stage, form.may, form.encrypt], ["shop", "local", "ask", "auto"]);
  assert.deepEqual((fieldsOf(form) as { fields: DbGiven }).fields.password, { from: "found", id: "f1" });
  const typed = { ...form, values: { ...form.values, password: { from: "typed" as const, value: "own", name: "" } } };
  assert.deepEqual((fieldsOf(typed) as { fields: DbGiven }).fields.password, { from: "typed", value: "own" });
  assert.equal((fieldsOf(formFound(found({ password: null }))) as { fields: DbGiven }).fields.password, null);
  assert.equal(formFound(found({ kind: "sqlite", file: "/w/shop.db", host: null, port: null, user: null, database: null })).name, "shop");
});
test("found: what is not here, or sounds like production, starts with read only", () => {
  const of = (patch: Partial<DbFound>) => (({ stage, may, encrypt }) => [stage, may, encrypt])(formFound(found(patch)));
  assert.deepEqual(of({ place: "away", host: "db.shop.example" }), ["prod", "read", "auto"]);
  assert.deepEqual(of({ place: "away", host: "db.staging.shop.test", encrypt: "no" }), ["qa", "read", "auto"]);
  assert.deepEqual(of({ place: "tunnel" }), ["prod", "read", "auto"]);
  assert.deepEqual(of({ from: [{ text: "shop/.env.production, DATABASE_URL", path: null, example: false }] }), ["prod", "read", "auto"]);
  assert.deepEqual(of({ database: "test_products" }), ["local", "ask", "auto"]);
  assert.match(saidOf(found({ place: "away", host: "prod.shop.test" })).map((s) => s.text).join(), /^Not on this computer: prod\.shop\.test,Looks like production/);
  assert.equal(addressOf(found({ host: "::1" })), "me at [::1]:5433");
});

test("connecting: what stands at it in the tree, and what stays of the last failure", () => {
  const c = (patch: Partial<DbConnection>): DbConnection => ({ id: "a", fields: { kind: "postgres" } as DbConnection["fields"], hasPassword: false, state: "off", problem: null, version: null, at: null, notes: [], asks: null, steps: [], failed: null, port: null, ...patch });
  const failed = c({ state: "failed", failed: { at: "1", step: "helper", message: "Ask for the right." } });
  const on = c({ id: "b", state: "on", at: "2", port: 25432 });
  assert.equal(stateLine(on), null);
  assert.deepEqual(stateLine(c({ state: "connecting", steps: [{ id: "cluster", state: "done" }, { id: "pod", state: "now" }] })), { text: "Find the pod…", bad: false });
  assert.deepEqual(stateLine(c({ state: "failed", problem: "No.", failed: failed.failed })), { text: "No.", bad: true });
  assert.deepEqual(stateLine(c({ failed: failed.failed })), { text: "Ask for the right.", bad: true });
  assert.equal(lastFailure(c({ failed: failed.failed })), "The last time it stopped at “Start the helper in the pod”. Ask for the right.");
  assert.equal(lastFailure({ ...on, failed: failed.failed }), null);
});
