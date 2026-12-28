import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { ClientMsg, ServerMsg } from "../../../shared/protocol.ts";
import { RequestError, WsClient, type SocketLike, type SubHandler } from "./socket.ts";

class FakeSocket implements SocketLike {
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closed = false;
  readonly sent: ClientMsg[] = [];
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as ClientMsg);
  }
  close() {
    this.closed = true;
  }
  get(msg: ServerMsg) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  hello() {
    this.get({ t: "hello", protocol: 1, bootId: "b", serverTime: "" });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
  of<T extends ClientMsg["t"]>(t: T) {
    return this.sent.filter((m): m is Extract<ClientMsg, { t: T }> => m.t === t);
  }
}

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sockets: FakeSocket[] = [];
  let wake = () => {};
  const client = new WsClient({
    url: "ws://x/ws",
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    onWake: (w) => {
      wake = w;
      return () => (wake = () => {});
    },
    random: () => 0.5,
  });
  t.after(() => client.close());
  /** In small steps: a timer set by another one counts from when that one fired. */
  const tick = (ms: number) => {
    for (let left = ms; left > 0; left -= 50) t.mock.timers.tick(Math.min(left, 50));
  };
  return { client, sockets, last: () => sockets.at(-1)!, wake: () => wake(), tick };
}
const handler = (cursor?: number) => {
  const got: string[] = [];
  const h: SubHandler & { got: string[]; at: number | undefined } = { got, at: cursor, cursor: () => h.at, onStart: () => got.push("start"), onFrame: (f) => got.push(f.t) };
  return h;
};
const failsWith = (code: string, words: RegExp) => (e: unknown) => e instanceof RequestError && e.code === code && words.test(e.message);

test("opens with the version; requests made before that wait, then get their own reply", async (t) => {
  const { client, last } = setup(t);
  assert.equal(last().url, "ws://x/ws?v=1");
  assert.equal(client.status, "connecting");
  const a = client.request("debug.echo", { text: "a" });
  const b = client.request("debug.echo", { text: "b" });
  assert.equal(last().sent.length, 0);
  last().hello();
  assert.equal(client.status, "open");
  const [ra, rb] = last().of("req");
  last().get({ t: "res", id: rb!.id, ok: true, result: { text: "b" } });
  last().get({ t: "res", id: ra!.id, ok: false, error: { code: "conflict", message: "Plain." } });
  assert.deepEqual(await b, { text: "b" });
  await assert.rejects(a, failsWith("conflict", /^Plain\.$/));
});

test("retries fast, then slower up to 30 s; a stable connection starts over", (t) => {
  const { client, sockets, last, tick } = setup(t);
  last().hello();
  for (const wait of [250, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
    const n = sockets.length;
    last().drop();
    assert.equal(client.status, "reconnecting");
    tick(wait - 1);
    assert.equal(sockets.length, n, `not before ${wait}`);
    tick(1);
    assert.equal(sockets.length, n + 1, `after ${wait}`);
  }
  last().hello();
  for (let i = 0; i < 10; i++) {
    tick(3_000);
    last().get({ t: "hb" });
  }
  const n = sockets.length;
  last().drop();
  tick(250);
  assert.equal(sockets.length, n + 1);
});

test("a server that drops us right after hello is not hammered", (t) => {
  const { sockets, last, tick } = setup(t);
  last().hello();
  last().drop();
  tick(250);
  last().hello();
  last().drop();
  tick(999);
  assert.equal(sockets.length, 2);
  tick(1);
  assert.equal(sockets.length, 3);
});

test("silent connection: ping after 5 s, given up 15 s later; any frame keeps it", (t) => {
  const { client, sockets, last, tick } = setup(t);
  last().hello();
  tick(4_999);
  assert.equal(last().of("ping").length, 0);
  tick(1);
  assert.equal(last().of("ping").length, 1);
  tick(14_999);
  last().get({ t: "pong", at: 0 });
  tick(4_999);
  assert.equal(client.status, "open");
  tick(1);
  tick(15_000);
  assert.equal(client.status, "reconnecting");
  assert.equal(sockets[0]!.closed, true);
  sockets[0]!.hello(); // a late word from the old one
  assert.equal(client.status, "reconnecting");
});

test("a connection that never opens is given up too", (t) => {
  const { sockets, tick } = setup(t);
  tick(15_000 + 250);
  assert.equal(sockets.length, 2);
  assert.equal(sockets[0]!.closed, true);
});

test("coming back to the tab: a dead connection is found in 5 s, a waiting retry happens now", (t) => {
  const { client, sockets, last, wake, tick } = setup(t);
  last().hello();
  wake();
  assert.equal(last().of("ping").length, 1);
  tick(5_000);
  assert.equal(client.status, "reconnecting");
  tick(250);
  last().drop();
  const n = sockets.length;
  wake();
  assert.equal(sockets.length, n + 1);
  wake(); // already connecting
  assert.equal(sockets.length, n + 1);
  tick(1_000);
  assert.equal(sockets.length, n + 1, "the old retry is off");
});

test("dropped before the reply: a request with a commandId is sent again, another one fails", async (t) => {
  const { client, last, tick } = setup(t);
  last().hello();
  const send = client.request("thread.send", { commandId: "k", threadId: "t", text: "hi" });
  const echo = client.request("debug.echo", { text: "x" });
  const first = last().of("req");
  assert.equal(first.length, 2);
  last().drop();
  await assert.rejects(echo, failsWith("disconnected", /Check whether it worked/));
  const later = client.request("debug.echo", { text: "later" }); // made while offline: waits
  tick(250);
  last().hello();
  const again = last().of("req");
  assert.deepEqual(again.map((m) => m.method), ["thread.send", "debug.echo"]);
  assert.deepEqual(again[0]!.params, first[0]!.params);
  last().get({ t: "res", id: again[0]!.id, ok: true, result: { kind: "replayed", runId: "r" } });
  last().get({ t: "res", id: again[1]!.id, ok: true, result: { text: "later" } });
  assert.deepEqual([await send, await later], [{ kind: "replayed", runId: "r" }, { text: "later" }]);
});

test("subscriptions come back with their cursor; frames of an old attempt are dropped", (t) => {
  const { client, last, tick } = setup(t);
  const h = handler();
  const sub = client.subscribe({ topic: "thread", threadId: "t" }, h);
  last().hello();
  const first = last().of("sub")[0]!;
  assert.deepEqual({ ...first, id: "" }, { t: "sub", id: "", topic: "thread", threadId: "t" });
  last().get({ t: "synced", sub: first.id, seq: 7 });
  h.at = 7;
  last().drop();
  tick(250);
  last().hello();
  const second = last().of("sub")[0]!;
  assert.equal(second.afterSeq, 7);
  assert.notEqual(second.id, first.id);
  last().get({ t: "synced", sub: first.id, seq: 1 });
  assert.deepEqual(h.got, ["start", "synced", "start"]);

  sub.restart();
  assert.deepEqual(last().of("unsub"), [{ t: "unsub", id: second.id }]);
  last().get({ t: "synced", sub: second.id, seq: 1 });
  const third = last().of("sub")[1]!;
  last().get({ t: "synced", sub: third.id, seq: 8 });
  assert.deepEqual(h.got.slice(3), ["start", "synced"]);

  sub.close();
  assert.deepEqual(last().of("unsub").at(-1), { t: "unsub", id: third.id });
  last().drop();
  tick(1_000);
  last().hello();
  assert.equal(last().of("sub").length, 0);
});

test("another version of the server: no more tries, and the user is told to reload", async (t) => {
  const { client, sockets, last, tick } = setup(t);
  const waiting = client.request("thread.send", { commandId: "k", threadId: "t", text: "hi" });
  last().drop(4426);
  await assert.rejects(waiting, failsWith("disconnected", /Reload/));
  await assert.rejects(client.request("debug.echo", { text: "x" }), failsWith("disconnected", /Reload/));
  assert.equal(client.status, "outdated");
  tick(60_000);
  assert.equal(sockets.length, 1);
});

test("one bad update does not end the connection", (t) => {
  t.mock.method(console, "error", () => {});
  const { client, last } = setup(t);
  client.subscribe({ topic: "shell" }, { ...handler(), onFrame: () => assert.fail("bug") });
  last().hello();
  last().get({ t: "synced", sub: last().of("sub")[0]!.id, seq: 1 });
  last().onmessage?.({ data: "{" });
  assert.equal(client.status, "open");
});

test("close stops everything", async (t) => {
  const { client, sockets, last, wake, tick } = setup(t);
  last().hello();
  const r = client.request("thread.send", { commandId: "k", threadId: "t", text: "hi" });
  client.close();
  await assert.rejects(r, failsWith("disconnected", /./));
  wake();
  tick(60_000);
  assert.deepEqual([sockets.length, last().closed], [1, true]);
});

test("a short break is not away, a longer one is; the page is told both times", (t) => {
  const { client, last, tick } = setup(t);
  const told: boolean[] = [];
  client.onStatus(() => told.push(client.away));
  last().hello();
  tick(10_000);
  assert.equal(client.away, false);
  last().drop();
  tick(5_000);
  assert.equal(client.away, false);
  tick(1_500);
  assert.deepEqual([client.away, told.at(-1)], [true, true]);
  last().hello();
  assert.deepEqual([client.away, told.at(-1)], [false, false]);
});

test("never connected since the page was opened is away after the same time", (t) => {
  const { client, last, tick } = setup(t);
  last().drop();
  tick(5_900);
  assert.equal(client.away, false);
  tick(200);
  assert.equal(client.away, true);
});

test("coming back: a try that hangs is given up for a new one, a fresh one is not", (t) => {
  const { last, wake, sockets, tick } = setup(t);
  wake();
  assert.equal(sockets.length, 1);
  tick(2_500);
  const old = last();
  wake();
  assert.deepEqual([sockets.length, old.closed], [2, true]);
});

test("each side of a subscription hears which start of the server it is", (t) => {
  const { client, last } = setup(t);
  const boots: string[] = [];
  client.subscribe({ topic: "shell" }, { cursor: (boot) => (boot === "b" ? 4 : undefined), onStart: (boot) => boots.push(boot), onFrame: () => {} });
  last().hello();
  assert.deepEqual([boots, last().of("sub")[0]?.afterSeq], [["b"], 4]);
});
