import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { MethodName } from "../../../shared/protocol.ts";
import { AppError } from "../lib/errors.ts";
import { FakeSocket } from "../test/fakeSocket.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { Connection } from "./connection.ts";
import { INTERNAL_ERROR_MESSAGE, MethodRegistry, registerDebugMethods, UNKNOWN_METHOD_MESSAGE } from "./methods.ts";

function setup() {
  const methods = new MethodRegistry();
  registerDebugMethods(methods);
  // Test-only methods, registered under names outside the shared map.
  methods.register("test.boom" as MethodName, () => {
    throw new Error("db exploded at /secret/path");
  });
  methods.register("test.conflict" as MethodName, async () => {
    throw new AppError("conflict", "Another chat already uses this folder.");
  });
  const socket = new FakeSocket();
  const conn = new Connection(socket, { methods });
  return { socket, conn };
}

test("runRequest: debug.echo → ok result with the same id", async () => {
  const { socket, conn } = setup();
  await conn.runRequest({ t: "req", id: "r1", method: "debug.echo", params: { text: "hi" } });
  assert.deepEqual(socket.sent, [{ t: "res", id: "r1", ok: true, result: { text: "hi" } }]);
  conn.close();
});

test("runRequest: unknown method → bad_request with plain text", async () => {
  const { socket, conn } = setup();
  await conn.runRequest({ t: "req", id: "r2", method: "nope.nothing" as MethodName, params: {} });
  assert.deepEqual(socket.sent, [{ t: "res", id: "r2", ok: false, error: { code: "bad_request", message: UNKNOWN_METHOD_MESSAGE } }]);
  conn.close();
});

test("runRequest: bad params → bad_request from the handler", async () => {
  const { socket, conn } = setup();
  await conn.runRequest({ t: "req", id: "r3", method: "debug.echo", params: { text: 5 } });
  const res = socket.of("res")[0]!;
  assert.equal(res.ok, false);
  assert.equal(!res.ok && res.error.code, "bad_request");
  conn.close();
});

test("runRequest: thrown bug → internal with a plain message; stack only in the server log", async () => {
  const { socket, conn } = setup();
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => logged.push(a);
  try {
    await conn.runRequest({ t: "req", id: "r4", method: "test.boom" as MethodName, params: null });
  } finally {
    console.error = orig;
  }
  assert.deepEqual(socket.sent, [{ t: "res", id: "r4", ok: false, error: { code: "internal", message: INTERNAL_ERROR_MESSAGE } }]);
  assert.doesNotMatch(JSON.stringify(socket.sent), /secret|exploded|at /);
  assert.equal(logged.length, 1);
  assert.match(String((logged[0]![1] as Error).stack), /db exploded/);
  conn.close();
});

test("runRequest: AppError keeps its code and message", async () => {
  const { socket, conn } = setup();
  await conn.runRequest({ t: "req", id: "r5", method: "test.conflict" as MethodName, params: null });
  assert.deepEqual(socket.sent, [{ t: "res", id: "r5", ok: false, error: { code: "conflict", message: "Another chat already uses this folder." } }]);
  conn.close();
});

test("runRequest: no reply after the socket closed", async () => {
  const { socket, conn } = setup();
  conn.close();
  await conn.runRequest({ t: "req", id: "r6", method: "debug.echo", params: { text: "late" } });
  assert.equal(socket.sent.length, 0);
});

test("registering a method twice is a bug", () => {
  const methods = new MethodRegistry();
  registerDebugMethods(methods);
  assert.throws(() => registerDebugMethods(methods), /registered twice/);
});

let t: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  t = await startTestServer();
});
after(async () => {
  await t.server.close();
});

test("real socket: req debug.echo → res", async () => {
  const c = await TestClient.open(t.url());
  c.send({ t: "req", id: "a", method: "debug.echo", params: { text: "över" } });
  assert.deepEqual(await c.waitFor((m) => m.t === "res"), { t: "res", id: "a", ok: true, result: { text: "över" } });
  c.close();
});
