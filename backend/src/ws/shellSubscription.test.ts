import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ServerMsg, ShellSnapshot } from "../../../shared/protocol.ts";
import type { ChatBus } from "../chats/bus.ts";
import type { ChatStore } from "../chats/store.ts";
import { FakeSocket } from "../test/fakeSocket.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { Connection, MAX_BUFFERED_BYTES } from "./connection.ts";
import { MethodRegistry } from "./methods.ts";
import { openShellSub } from "./shellSubscription.ts";

function connect(store: ChatStore, bus: ChatBus) {
  const socket = new FakeSocket();
  const conn = new Connection(socket, {
    methods: new MethodRegistry(),
    topics: { shell: (c, m, ended) => openShellSub(c, m, { store, bus }, ended) },
  });
  const sub = (afterSeq?: number) => conn.onMessage(JSON.stringify({ t: "sub", id: "sh", topic: "shell", ...(afterSeq === undefined ? {} : { afterSeq }) }));
  return { socket, conn, sub };
}

test("snapshot = live projects + live threads (archived included), then synced", () => {
  const { store, bus } = newStore();
  const a = seedThread(store, { title: "A" });
  const b = seedThread(store, { title: "B" });
  store.setThreadArchived(b.id, true);
  const { socket, conn, sub } = connect(store, bus);
  sub();
  assert.deepEqual(socket.sent.map((m) => m.t), ["snapshot", "synced"]);
  const data = (socket.sent[0] as Extract<ServerMsg, { t: "snapshot" }>).data as ShellSnapshot;
  assert.equal(data.projects.length, 2);
  assert.deepEqual(data.threads.map((t) => t.id).sort(), [a.id, b.id].sort());
  assert.equal((socket.sent[0] as Extract<ServerMsg, { t: "snapshot" }>).seq, store.highWater());
  conn.close();
});

test("live: project and thread changes are sent; run and item changes are not", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const { socket, conn, sub } = connect(store, bus);
  sub();
  socket.sent.length = 0;
  store.createProject({ title: "New", rootPath: "/r/new" });
  store.sendMessage({ commandId: "c", threadId: thread.id, text: "hi", status: "starting" }); // run + item + thread
  assert.deepEqual(socket.sent.map((m) => m.t === "event" && m.event.type), ["project.upserted", "thread.upserted"]);
  const threadEv = socket.sent[1] as Extract<ServerMsg, { t: "event" }>;
  assert.equal(threadEv.event.type === "thread.upserted" && threadEv.event.payload.runState, "running");
  conn.close();
});

test("replay from a cursor sends only the missed sidebar events; far behind → snapshot", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const cursor = store.highWater();
  store.renameThread(thread.id, "x");
  store.sendMessage({ commandId: "c", threadId: thread.id, text: "hi", status: "queued" });
  const { socket, conn, sub } = connect(store, bus);
  sub(cursor);
  assert.deepEqual(socket.sent.map((m) => (m.t === "event" ? m.event.type : m.t)), ["thread.upserted", "thread.upserted", "synced"]);
  conn.close();

  for (let i = 0; i < 130; i++) store.renameThread(thread.id, `t${i}`);
  const far = connect(store, bus);
  far.sub(cursor);
  assert.deepEqual(far.socket.sent.map((m) => m.t), ["snapshot", "synced"]);
  far.conn.close();
});

test("backpressure ends the shell subscription", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const { socket, conn, sub } = connect(store, bus);
  const base = bus.listenerCount("event");
  sub();
  socket.bufferedAmount = MAX_BUFFERED_BYTES + 1;
  store.renameThread(thread.id, "x");
  assert.equal(socket.sent.at(-1)!.t, "sub-end");
  assert.equal(bus.listenerCount("event"), base);
  conn.close();
});

let t: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  t = await startTestServer();
});
after(async () => {
  await t.server.close();
});

test("real server: a thread created while tab B watches the sidebar appears in tab B without reload", async () => {
  const project = t.store.createProject({ title: "Shop", rootPath: "/repos/shop-e2e" });
  const tabA = await TestClient.open(t.url());
  const tabB = await TestClient.open(t.url());
  tabA.send({ t: "sub", id: "shell", topic: "shell" });
  tabB.send({ t: "sub", id: "shell", topic: "shell" });
  await tabA.waitFor((m) => m.t === "synced");
  const synced = await tabB.waitFor((m) => m.t === "synced");

  const created = t.store.createThread({ projectId: project.id, title: "Fix checkout", model: "claude-sonnet-4-5", runtimeMode: "full-access", workspaceKind: "new" });
  const ev = await tabB.waitFor((m) => m.t === "event" && m.event.type === "thread.upserted");
  assert.ok(ev.t === "event" && ev.seq > (synced.t === "synced" ? synced.seq : 0));
  assert.deepEqual(ev.t === "event" && ev.event.payload, created);
  await tabA.waitFor((m) => m.t === "event" && m.event.type === "thread.upserted");
  tabA.close();
  tabB.close();
});
