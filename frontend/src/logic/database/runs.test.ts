import assert from "node:assert/strict";
import { test } from "node:test";
import type { DbRun } from "../../../../shared/database.ts";
import { RequestError } from "../../rpc/socket.ts";
import { Catalog } from "./catalog.ts";
import { Runs, type Asked } from "./runs.ts";

const ended = (sql: string): DbRun => ({ state: "ended", parts: [{ kind: "done", sql, ms: 1, changed: 1, notice: null }], stopped: false, open: false });
/** Answers in order; what was asked is noted. */
function standIn(answers: Record<string, unknown[]>) {
  const asked: [string, any][] = [];
  const request = async (method: string, params: unknown) => {
    asked.push([method, params]);
    const next = answers[method]?.shift();
    if (next instanceof Error) throw next;
    return next ?? {};
  };
  return { asked, client: { request } as never };
}
const asked: Asked = { id: "c", database: "shop", tab: "t", sql: "update a set b = 1", limit: 500, at: 7 };

test("a change is asked first, then runs with exactly the token for it", async () => {
  const { client, asked: calls } = standIn({ "db.run": [{ runId: "1", state: "asks", checks: [], token: "yes!" }, { runId: "2", ...ended("x") }] });
  const runs = new Runs(client);
  await runs.run(asked);
  assert.equal(runs.of("t")!.phase, "asks");
  runs.yes("t");
  await new Promise((r) => setTimeout(r));
  assert.equal(runs.of("t")!.phase, "ended");
  assert.deepEqual(calls.map(([, p]) => p.yes), [null, "yes!"]);
  runs.yes("t"); // twice does nothing
  assert.equal(calls.length, 2);
});
test("on prod the typed name goes along with the yes, elsewhere nothing does", async () => {
  const { client, asked: calls } = standIn({ "db.run": [{ runId: "1", state: "asks", checks: [], token: "yes!" }, { runId: "2", ...ended("x") }] });
  const runs = new Runs(client);
  await runs.run(asked);
  runs.yes("t", "Shop live");
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(calls.map(([, p]) => ["typed" in p, p.typed]), [[false, undefined], [true, "Shop live"]]);
});
test("no runs nothing", async () => {
  const { client, asked: calls } = standIn({ "db.run": [{ runId: "1", state: "asks", checks: [], token: "yes!" }] });
  const runs = new Runs(client);
  await runs.run(asked);
  runs.no("t");
  assert.equal(runs.of("t"), undefined);
  assert.equal(calls.length, 1);
});
test("a long one is waited for, also over a lost connection", async () => {
  const lost = new RequestError({ code: "disconnected", message: "" });
  const { client } = standIn({ "db.run": [{ runId: "1", state: "running" }], "db.wait": [{ state: "running" }, lost, ended("x")] });
  const runs = new Runs(client);
  await runs.run(asked);
  assert.equal(runs.of("t")!.phase, "ended");
});
test("Stop before the server gave it a number still stops it", async () => {
  const { client, asked: calls } = standIn({ "db.run": [{ runId: "9", state: "running" }], "db.wait": [{ ...ended("x"), stopped: true }] });
  const runs = new Runs(client);
  const run = runs.run(asked);
  runs.stop("t");
  await run;
  assert.deepEqual(calls.find(([m]) => m === "db.stop")![1], { runId: "9" });
  assert.equal(runs.of("t")!.stopped, true);
});
test("the lists: asked once, again after a change, the old ones stay meanwhile", async () => {
  const names = (n: string) => ({ schemas: [n], all: [n], objects: [], cut: false });
  const { client, asked: calls } = standIn({ "db.objects": [names("a"), names("b"), new RequestError({ code: "internal", message: "Gone." })] });
  const catalog = new Catalog(client);
  await Promise.all([catalog.loadObjects("c", null), catalog.loadObjects("c", null)]);
  await catalog.loadObjects("c", null);
  assert.equal(calls.length, 1);
  catalog.changed("c", null);
  assert.deepEqual([catalog.objectsOf("c", null).data!.schemas, catalog.objectsOf("c", null).busy], [["a"], true]);
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(catalog.objectsOf("c", null).data!.schemas, ["b"]);
  await catalog.loadObjects("c", null, true);
  assert.deepEqual([catalog.objectsOf("c", null).error, catalog.objectsOf("c", null).data!.schemas], ["Gone.", ["b"]]);
});
