import { after, before, test, mock } from "node:test";
import assert from "node:assert/strict";
import { FakeSocket } from "../test/fakeSocket.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { CLOSE_BAD_FRAME, Connection, HEARTBEAT_MS } from "./connection.ts";
import { MethodRegistry } from "./methods.ts";
import { parseClientMsg } from "./parse.ts";

const methods = new MethodRegistry();

test("ping → pong with the same `at`", () => {
  const s = new FakeSocket();
  const c = new Connection(s, { methods });
  c.onMessage(JSON.stringify({ t: "ping", at: 123 }));
  assert.deepEqual(s.sent, [{ t: "pong", at: 123 }]);
  c.close();
});

test("server sends hb after 20 s without writes, and any write pushes it back", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const s = new FakeSocket();
    const c = new Connection(s, { methods });
    mock.timers.tick(HEARTBEAT_MS - 1);
    assert.equal(s.of("hb").length, 0);
    c.onMessage(JSON.stringify({ t: "ping", at: 1 })); // a write re-arms the timer
    mock.timers.tick(HEARTBEAT_MS - 1);
    assert.equal(s.of("hb").length, 0);
    mock.timers.tick(1);
    assert.equal(s.of("hb").length, 1);
    mock.timers.tick(HEARTBEAT_MS);
    assert.equal(s.of("hb").length, 2, "keeps beating while idle");
    c.close();
    mock.timers.tick(HEARTBEAT_MS * 3);
    assert.equal(s.of("hb").length, 2, "stops after close");
  } finally {
    mock.timers.reset();
  }
});

test("garbage frames close the socket with 1003 and a plain reason", () => {
  for (const bad of ["garbage", "[]", "null", '{"t":"nope"}', '{"t":"ping"}', '{"t":"sub","id":"s","topic":"thread"}', new ArrayBuffer(4)]) {
    const s = new FakeSocket();
    const c = new Connection(s, { methods });
    c.onMessage(bad);
    assert.equal(s.closedWith?.code, CLOSE_BAD_FRAME, `for ${String(bad)}`);
    assert.match(s.closedWith?.reason ?? "", /Reload the page/);
  }
});

test("parseClientMsg accepts each valid frame kind", () => {
  assert.deepEqual(parseClientMsg('{"t":"req","id":"1","method":"debug.echo","params":{"text":"x"}}'), { t: "req", id: "1", method: "debug.echo", params: { text: "x" } });
  assert.deepEqual(parseClientMsg('{"t":"sub","id":"s","topic":"thread","threadId":"th","afterSeq":4}'), { t: "sub", id: "s", topic: "thread", threadId: "th", afterSeq: 4 });
  assert.deepEqual(parseClientMsg('{"t":"sub","id":"s","topic":"shell"}'), { t: "sub", id: "s", topic: "shell" });
  assert.deepEqual(parseClientMsg('{"t":"unsub","id":"s"}'), { t: "unsub", id: "s" });
  assert.equal(parseClientMsg('{"t":"sub","id":"s","topic":"shell","afterSeq":-1}'), null);
  assert.equal(parseClientMsg('{"t":"sub","id":"s","topic":"shell","afterSeq":1.5}'), null);
});

let t: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  t = await startTestServer({ heartbeatMs: 150 });
});
after(async () => {
  await t.server.close();
});

test("real socket: ping → pong; idle → hb", async () => {
  const c = await TestClient.open(t.url());
  c.send({ t: "ping", at: 42 });
  assert.deepEqual(await c.waitFor((m) => m.t === "pong"), { t: "pong", at: 42 });
  await c.waitFor((m) => m.t === "hb", 1000);
  c.close();
});

test("real socket: garbage → closed 1003, server still up for the next client", async () => {
  const bad = await TestClient.open(t.url());
  bad.send("garbage");
  const closed = await bad.waitClosed();
  assert.equal(closed.code, CLOSE_BAD_FRAME);

  const good = await TestClient.open(t.url());
  good.send({ t: "ping", at: 7 });
  assert.deepEqual(await good.waitFor((m) => m.t === "pong"), { t: "pong", at: 7 });
  good.close();
});
