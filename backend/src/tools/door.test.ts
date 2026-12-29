import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { Door } from "./door.ts";
import type { OwnTool } from "./ownServer.ts";

const echo: OwnTool = { name: "echo", about: "Says it again", takes: { text: "What" }, run: async ({ text }) => text! };
const JSON_TYPE = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const list = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const call = (id: number, name: string, args = {}, _meta?: object) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args, _meta } });
const last = async (res: Response) => JSON.parse((await res.text()).trim().split("\ndata: ").at(-1)!);

/** `fetch` doesn't let anybody set the host. */
const status = (url: string, { method = "POST", headers = {}, body = list }: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<number>((ok, no) => request(url, { method, headers: { ...JSON_TYPE, ...headers } }, (res) => (res.resume(), ok(res.statusCode!))).on("error", no).end(body));

test("one address opens only the tools it was made for, and only until it is closed", async (t) => {
  const door = new Door();
  const one = await door.open("z7", [echo]);
  const two = await door.open("z7", [{ ...echo, name: "other" }]);
  t.after(two.close);
  const names = async (url: string) => ((await (await fetch(url, { method: "POST", headers: JSON_TYPE, body: list })).json()) as { result: { tools: { name: string }[] } }).result.tools.map((x) => x.name);
  assert.equal(await one.took("listed", 10), false);
  assert.deepEqual([await names(one.url), await names(two.url)], [["echo"], ["other"]]);
  assert.equal(await one.took("listed", 10), true);
  assert.equal((await last(await fetch(one.url, { method: "POST", headers: JSON_TYPE, body: call(2, "echo", { text: "hi" }) }))).result.content[0].text, "hi");

  assert.equal(await one.took("connected", 10), false);
  assert.equal(await status(one.url, { body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), 202);
  assert.equal(await one.took("connected", 10), true);

  const { origin } = new URL(one.url);
  for (const path of ["", "/", `/${"0".repeat(64)}`, `${new URL(one.url).pathname}/x`, "/ws", "/api"]) assert.equal(await status(origin + path), 404, path);
  assert.equal(await status(one.url, { headers: { host: "evil.test" } }), 403);
  assert.equal(await status(one.url, { headers: { origin: "http://127.0.0.1:4310" } }), 403);
  assert.equal(await status(one.url, { headers: { "content-type": "text/plain" } }), 415);
  assert.equal(await status(one.url, { method: "GET", body: "" }), 405);
  assert.equal(await status(one.url, { body: "[]" }), 400);
  one.close();
  assert.equal(await status(one.url), 404);
  assert.equal(await status(two.url), 200);
});

test("while the user thinks it says that it is still there; hanging up or taking it back stops the tool", async (t) => {
  const stopped: string[] = [];
  let began = () => {};
  const slow: OwnTool = { name: "slow", about: "", takes: {}, mayTake: { n: "", wait: "" }, run: async ({ n, wait }, _id, signal) => (began(), new Promise((ok, no) => (setTimeout(() => ok(`done ${n}`), Number(wait)), signal!.addEventListener("abort", () => (stopped.push(n!), no(new Error("stopped"))))))) };
  t.mock.method(console, "error", () => {});
  const way = await new Door({ aliveMs: 20 }).open("z7", [slow]);
  t.after(way.close);
  const send = (body: string, signal?: AbortSignal) => fetch(way.url, { method: "POST", headers: JSON_TYPE, body, ...(signal && { signal }) });
  const text = await (await send(call(1, "slow", { n: "a", wait: "100" }, { progressToken: 7 }))).text();
  assert.match(text, /"notifications\/progress","params":\{"progressToken":7,"progress":2\}/);
  assert.match(text, /done a/);
  assert.match(await (await send(call(2, "slow", { n: "b", wait: "100" }))).text(), /: still here/);

  const hangUp = new AbortController();
  let running = new Promise<void>((r) => (began = r));
  const gone = send(call(3, "slow", { n: "c", wait: "5000" }), hangUp.signal).then((r) => r.text()).catch(() => {});
  await running;
  hangUp.abort();
  await gone;
  running = new Promise<void>((r) => (began = r));
  const taken = send(call(4, "slow", { n: "d", wait: "5000" }));
  await running;
  await send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 4 } }));
  assert.equal((await last(await taken)).result.isError, true);
  assert.deepEqual(stopped, ["c", "d"]);
});
