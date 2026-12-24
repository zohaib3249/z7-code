import { test } from "node:test";
import assert from "node:assert/strict";
import { StreamBuffer } from "../chats/streamBuffer.ts";
import type { MethodName } from "../../../shared/protocol.ts";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import { FakeSocket } from "../test/fakeSocket.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Connection, MAX_BUFFERED_BYTES } from "./connection.ts";
import { INTERNAL_ERROR_MESSAGE, MethodRegistry } from "./methods.ts";
import { openShellSub, SHELL_LOAD_FAILED_MESSAGE } from "./shellSubscription.ts";
import { openThreadSub, THREAD_LOAD_FAILED_MESSAGE } from "./threadSubscription.ts";

function connect(store: ChatStore, bus: ChatBus, methods = new MethodRegistry()) {
  const socket = new FakeSocket();
  const conn = new Connection(socket, {
    methods,
    topics: {
      thread: (c, m, ended) => openThreadSub(c, m, { store, bus, stream: new StreamBuffer(store, bus) }, ended),
      shell: (c, m, ended) => openShellSub(c, m, { store, bus }, ended),
    },
  });
  return { socket, conn };
}

function quietly<T>(fn: () => T): T {
  const orig = console.error;
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.error = orig;
  }
}

test("thread: a read that throws (corrupt row) → sub-end error with plain text, no leaked listener", () => {
  const { db, bus, store } = newStore();
  const thread = seedThread(store);
  const { run } = store.sendMessage({ commandId: "c", threadId: thread.id, text: "hi", status: "starting" });
  db.prepare("UPDATE items SET payload_json = 'not json' WHERE run_id = ?").run(run.id);
  const base = bus.listenerCount("event");
  const { socket, conn } = connect(store, bus);
  quietly(() => conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id })));
  assert.deepEqual(socket.sent, [{ t: "sub-end", sub: "s", reason: "error", message: THREAD_LOAD_FAILED_MESSAGE }]);
  assert.equal(bus.listenerCount("event"), base);
  assert.equal(bus.listenerCount("delta"), 0);
  assert.equal(conn.subscriptionCount, 0);
  conn.close();
});

test("thread replay: a corrupt event row → sub-end error, no leak", () => {
  const { db, bus, store } = newStore();
  const thread = seedThread(store);
  const after = store.highWater();
  store.renameThread(thread.id, "x");
  db.prepare("UPDATE events SET payload_json = '{' WHERE seq > ?").run(after);
  const base = bus.listenerCount("event");
  const { socket, conn } = connect(store, bus);
  quietly(() => conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id, afterSeq: after })));
  assert.equal(socket.sent.at(-1)!.t, "sub-end");
  assert.equal(bus.listenerCount("event"), base);
  conn.close();
});

test("shell: a read that throws → sub-end error with sidebar wording, no leak", () => {
  const { db, bus, store } = newStore();
  const thread = seedThread(store);
  db.prepare("UPDATE threads SET agent_snapshot_json = 'nope' WHERE id = ?").run(thread.id);
  const base = bus.listenerCount("event");
  const { socket, conn } = connect(store, bus);
  quietly(() => conn.onMessage(JSON.stringify({ t: "sub", id: "sh", topic: "shell" })));
  assert.deepEqual(socket.sent, [{ t: "sub-end", sub: "sh", reason: "error", message: SHELL_LOAD_FAILED_MESSAGE }]);
  assert.equal(bus.listenerCount("event"), base);
  conn.close();
});

test("a big snapshot does not count towards overflow; a client that keeps not reading still does", () => {
  const { bus, store } = newStore();
  const thread = seedThread(store);
  const { socket, conn } = connect(store, bus);
  // The snapshot itself leaves 9 MB queued in the socket.
  socket.onSend = (m) => {
    if (m.t === "snapshot") socket.bufferedAmount = 9 * 1024 * 1024;
  };
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id }));
  store.renameThread(thread.id, "first live change");
  assert.equal(socket.sent.at(-1)!.t, "event", "first live change is delivered");

  socket.bufferedAmount = 9 * 1024 * 1024 + MAX_BUFFERED_BYTES + 1; // stalled: grew 8 MB more
  store.renameThread(thread.id, "second");
  assert.equal(socket.sent.at(-1)!.t, "sub-end");
  conn.close();
});

test("after the buffer drains, the normal 8 MB limit applies again", () => {
  const { bus, store } = newStore();
  const thread = seedThread(store);
  const { socket, conn } = connect(store, bus);
  socket.onSend = (m) => {
    if (m.t === "snapshot") socket.bufferedAmount = 9 * 1024 * 1024;
  };
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id }));
  socket.bufferedAmount = 0;
  store.renameThread(thread.id, "drained");
  assert.equal(socket.sent.at(-1)!.t, "event");
  socket.bufferedAmount = MAX_BUFFERED_BYTES + 1;
  store.renameThread(thread.id, "stalled");
  assert.equal(socket.sent.at(-1)!.t, "sub-end");
  conn.close();
});

test("a method result that can't become JSON → internal error reply, no unhandled rejection", async () => {
  const { bus, store } = newStore();
  const methods = new MethodRegistry();
  methods.register("test.bigint" as MethodName, () => ({ n: 1n }) as never);
  const { socket, conn } = connect(store, bus, methods);
  const logged: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => logged.push(a);
  try {
    await conn.runRequest({ t: "req", id: "r", method: "test.bigint" as MethodName, params: null });
  } finally {
    console.error = orig;
  }
  assert.deepEqual(socket.sent, [{ t: "res", id: "r", ok: false, error: { code: "internal", message: INTERNAL_ERROR_MESSAGE } }]);
  assert.equal(logged.length, 1);
  conn.close();
});
