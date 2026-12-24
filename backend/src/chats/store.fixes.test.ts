import { test } from "node:test";
import assert from "node:assert/strict";
import { StreamBuffer } from "./streamBuffer.ts";
import { AppError } from "../lib/errors.ts";
import { FakeSocket } from "../test/fakeSocket.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Connection } from "../ws/connection.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { openThreadSub } from "../ws/threadSubscription.ts";
import type { ServerMsg } from "../../../shared/protocol.ts";

test("a listener that writes during emit: every event reaches subscribers, in seq order", () => {
  const { db, bus, store } = newStore();
  const thread = seedThread(store);
  const socket = new FakeSocket();
  const conn = new Connection(socket, {
    methods: new MethodRegistry(),
    topics: { thread: (c, m, ended) => openThreadSub(c, m, { store, bus, stream: new StreamBuffer(store, bus) }, ended) },
  });
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id }));
  // Registered before the subscription would also be fine; here it runs first because prepended.
  bus.prependListener("event", (e) => {
    if (e.type === "run.upserted" && e.payload.status === "queued" && e.payload.ordinal === 1) {
      store.upsertItem({ threadId: e.threadId, runId: e.payload.id, type: "notice", status: "completed", text: "queued", payload: {} });
    }
  });
  const before = store.highWater();
  store.sendMessage({ commandId: "c", threadId: thread.id, text: "hi", status: "queued" });

  const events = socket.sent.filter((m): m is Extract<ServerMsg, { t: "event" }> => m.t === "event");
  const all = (db.prepare("SELECT seq FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq").all(thread.id, before) as { seq: number }[]).map((r) => r.seq);
  assert.equal(all.length, 4, "run, user item, thread, notice item");
  assert.deepEqual(events.map((e) => e.seq), all);
  conn.close();
});

test("bus: a once() listener fires only once", () => {
  const { bus, store } = newStore();
  let calls = 0;
  bus.once("event", () => {
    calls += 1;
  });
  seedThread(store);
  store.createProject({ title: "x", rootPath: "/r/x" });
  assert.equal(calls, 1);
});

test("upsertItem: omitted nativeId / parentItemId / text keep the old value; null clears", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const { run } = store.sendMessage({ commandId: "c", threadId: thread.id, text: "go", status: "starting" });
  const item = store.upsertItem({ threadId: thread.id, runId: run.id, type: "tool_call", status: "running", nativeId: "toolu_1", parentItemId: "p1", text: "Read a.ts", payload: { a: 1 } });
  const kept = store.upsertItem({ id: item.id, threadId: thread.id, runId: run.id, type: "tool_call", status: "completed", payload: { a: 2 } });
  assert.deepEqual([kept.nativeId, kept.parentItemId, kept.text], ["toolu_1", "p1", "Read a.ts"]);
  const cleared = store.upsertItem({ id: item.id, threadId: thread.id, runId: run.id, type: "tool_call", status: "completed", text: null, payload: { a: 2 } });
  assert.equal(cleared.text, null);
  assert.equal(cleared.nativeId, "toolu_1");
});

test("createProject: needs an absolute folder path, compares the resolved path", () => {
  const { store } = newStore();
  const isApp = (code: string) => (err: unknown) => err instanceof AppError && err.code === code;
  assert.throws(() => store.createProject({ title: "rel", rootPath: "code/shop" }), isApp("bad_request"));
  const p = store.createProject({ title: "Shop", rootPath: "/repos/shop/" });
  assert.equal(p.rootPath, "/repos/shop");
  assert.throws(() => store.createProject({ title: "Again", rootPath: "/repos/x/../shop" }), isApp("conflict"));
});
