import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { StreamBuffer } from "../chats/streamBuffer.ts";
import type { ServerMsg, ThreadSnapshot } from "../../../shared/protocol.ts";
import type { ChatBus } from "../chats/bus.ts";
import { ChatStore, META_PRUNED_THROUGH } from "../chats/store.ts";
import { FakeSocket } from "../test/fakeSocket.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { DeltaCoalescer, type DeltaFrame } from "./coalescer.ts";
import { Connection, MAX_BUFFERED_BYTES, TOPIC_UNAVAILABLE_MESSAGE } from "./connection.ts";
import { MethodRegistry } from "./methods.ts";
import { openThreadSub } from "./threadSubscription.ts";

function connect(store: ChatStore, bus: ChatBus, deltaWindowMs?: number) {
  const socket = new FakeSocket();
  const conn = new Connection(socket, {
    methods: new MethodRegistry(),
    topics: { thread: (c, m, ended) => openThreadSub(c, m, { store, bus, stream: new StreamBuffer(store, bus), deltaWindowMs }, ended) },
  });
  const sub = (threadId: string, afterSeq?: number, id = "s1") =>
    conn.onMessage(JSON.stringify({ t: "sub", id, topic: "thread", threadId, ...(afterSeq === undefined ? {} : { afterSeq }) }));
  const kinds = () => socket.sent.map((m) => m.t);
  return { socket, conn, sub, kinds };
}

// ---------- step 5: snapshot + live ----------

test("subscribe → snapshot then synced at the same seq; a later change → event with its seq", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  store.sendMessage({ commandId: "c1", threadId: thread.id, text: "hi", status: "starting" });
  const { socket, conn, sub, kinds } = connect(store, bus);
  sub(thread.id);

  assert.deepEqual(kinds(), ["snapshot", "synced"]);
  const snap = socket.sent[0] as Extract<ServerMsg, { t: "snapshot" }>;
  const data = snap.data as ThreadSnapshot;
  assert.equal(snap.seq, store.highWater());
  assert.equal(data.thread.id, thread.id);
  assert.equal(data.items.length, 1);
  assert.equal(data.runs.length, 1);
  assert.deepEqual(socket.sent[1], { t: "synced", sub: "s1", seq: store.highWater() });

  const renamed = store.renameThread(thread.id, "Renamed");
  const ev = socket.sent.at(-1) as Extract<ServerMsg, { t: "event" }>;
  assert.equal(ev.t, "event");
  assert.equal(ev.seq, store.highWater());
  assert.deepEqual(ev.event, { seq: ev.seq, type: "thread.upserted", threadId: thread.id, payload: renamed });
  conn.close();
});

test("events of other threads and projects are not sent", () => {
  const { store, bus } = newStore();
  const a = seedThread(store);
  const b = seedThread(store);
  const { socket, conn, sub } = connect(store, bus);
  sub(a.id);
  const n = socket.sent.length;
  store.renameThread(b.id, "other");
  store.createProject({ title: "Another", rootPath: "/r/another" });
  assert.equal(socket.sent.length, n);
  conn.close();
});

test("unknown thread → sub-end not-found with plain text, listeners removed", () => {
  const { store, bus } = newStore();
  const { socket, conn, sub } = connect(store, bus);
  const base = bus.listenerCount("event");
  sub("nope");
  assert.deepEqual(socket.sent, [{ t: "sub-end", sub: "s1", reason: "not-found", message: "This chat no longer exists. It may have been deleted in another tab. Pick another chat or start a new one." }]);
  assert.equal(bus.listenerCount("event"), base);
  assert.equal(conn.subscriptionCount, 0);
});

test("unsub and socket close remove the bus listeners", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const { conn, sub } = connect(store, bus);
  const base = bus.listenerCount("event");
  sub(thread.id, undefined, "a");
  sub(thread.id, undefined, "b");
  assert.equal(bus.listenerCount("event"), base + 2);
  conn.onMessage(JSON.stringify({ t: "unsub", id: "a" }));
  assert.equal(bus.listenerCount("event"), base + 1);
  sub(thread.id, undefined, "b"); // same id again replaces, not adds
  assert.equal(bus.listenerCount("event"), base + 1);
  conn.close();
  assert.equal(bus.listenerCount("event"), base);
  assert.equal(bus.listenerCount("delta"), 0);
});

test("a topic with no handler → sub-end error", () => {
  const { store, bus } = newStore();
  const { socket, conn } = connect(store, bus); // only "thread" is wired here
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "shell" }));
  assert.deepEqual(socket.sent, [{ t: "sub-end", sub: "s", reason: "error", message: TOPIC_UNAVAILABLE_MESSAGE }]);
  conn.close();
});

// ---------- step 6: subscribe-before-read race ----------

/** A store whose highWater() commits a change while it is being called (before or after reading). */
class RacyStore extends ChatStore {
  race: { when: "before" | "after"; threadId: string } | null = null;
  override highWater(): number {
    const r = this.race;
    this.race = null;
    if (r?.when === "before") this.renameThread(r.threadId, "raced");
    const high = super.highWater();
    if (r?.when === "after") this.renameThread(r.threadId, "raced");
    return high;
  }
}

test("race: a commit right after the high-water read arrives exactly once, after synced", () => {
  const { db, bus } = newStore();
  const store = new RacyStore(db, bus);
  const thread = seedThread(store);
  const { socket, conn, sub, kinds } = connect(store, bus);
  store.race = { when: "after", threadId: thread.id };
  sub(thread.id);
  assert.deepEqual(kinds(), ["snapshot", "synced", "event"]);
  const ev = socket.sent[2] as Extract<ServerMsg, { t: "event" }>;
  assert.equal(ev.event.type === "thread.upserted" && ev.event.payload.title, "raced");
  assert.ok(ev.seq > (socket.sent[1] as Extract<ServerMsg, { t: "synced" }>).seq);
  conn.close();
});

test("race: a commit right before the high-water read is in the catch-up only, not sent again", () => {
  const { db, bus } = newStore();
  const store = new RacyStore(db, bus);
  const thread = seedThread(store);
  const after = store.highWater();
  const { socket, conn, sub, kinds } = connect(store, bus);
  store.race = { when: "before", threadId: thread.id };
  sub(thread.id, after); // replay path
  assert.deepEqual(kinds(), ["event", "synced"]);
  const ev = socket.sent[0] as Extract<ServerMsg, { t: "event" }>;
  assert.equal(ev.event.type === "thread.upserted" && ev.event.payload.title, "raced");
  conn.close();
});

// ---------- step 7: replay path ----------

test("replay: at head → nothing; 10 missed → 10 events; 200 missed about one thing → the last of them; above head → snapshot; below prune → snapshot", () => {
  const { db, store, bus } = newStore();
  const thread = seedThread(store);
  for (let i = 0; i < 220; i++) store.renameThread(thread.id, `t${i}`);
  const high = store.highWater();
  const run = (afterSeq: number) => {
    const { socket, conn, sub } = connect(store, bus);
    sub(thread.id, afterSeq);
    conn.close();
    return socket.sent;
  };

  assert.deepEqual(run(high), [{ t: "synced", sub: "s1", seq: high }]);

  const ten = run(high - 10);
  assert.equal(ten.length, 11);
  assert.deepEqual(ten.slice(0, 10).map((m) => m.t === "event" && m.seq), Array.from({ length: 10 }, (_, i) => high - 9 + i));
  assert.equal(ten.at(-1)!.t, "synced");

  const last = run(high - 200);
  assert.deepEqual(last.map((m) => [m.t, "seq" in m && m.seq]), [["event", high], ["synced", high]]);
  assert.equal(last[0]!.t === "event" && last[0]!.event.type === "thread.upserted" && last[0]!.event.payload.title, "t219");
  assert.deepEqual(run(high + 5).map((m) => m.t), ["snapshot", "synced"]);

  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(META_PRUNED_THROUGH, String(high - 5));
  assert.deepEqual(run(high - 10).map((m) => m.t), ["snapshot", "synced"]);
});

// ---------- step 8: delta coalescer ----------

test("coalescer: 10 chunks in 20 ms → one frame with the joined chunk and the first offset", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const frames: DeltaFrame[] = [];
    const c = new DeltaCoalescer((f) => frames.push(f), 50);
    let offset = 5;
    for (let i = 0; i < 10; i++) {
      c.push({ itemId: "a", offset, text: `${i}` });
      offset += 1;
      mock.timers.tick(2);
    }
    assert.equal(frames.length, 0);
    mock.timers.tick(50);
    assert.deepEqual(frames, [{ id: "a", offset: 5, chunk: "0123456789" }]);
  } finally {
    mock.timers.reset();
  }
});

test("coalescer: two ids keep first-seen order; a non-continuing chunk flushes first; 512 pending flushes", () => {
  const frames: DeltaFrame[] = [];
  const c = new DeltaCoalescer((f) => frames.push(f), 10_000, 512);
  c.push({ itemId: "a", offset: 0, text: "A1" });
  c.push({ itemId: "b", offset: 0, text: "B1" });
  c.push({ itemId: "a", offset: 2, text: "A2" });
  c.flush();
  assert.deepEqual(frames, [
    { id: "a", offset: 0, chunk: "A1A2" },
    { id: "b", offset: 0, chunk: "B1" },
  ]);
  frames.length = 0;
  c.push({ itemId: "a", offset: 4, text: "x" });
  c.push({ itemId: "a", offset: 0, text: "full" }); // offset-0 resend: must not merge
  c.flush();
  assert.deepEqual(frames, [
    { id: "a", offset: 4, chunk: "x" },
    { id: "a", offset: 0, chunk: "full" },
  ]);
  frames.length = 0;
  for (let i = 0; i < 512; i++) c.push({ itemId: "z", offset: i, text: "." });
  assert.equal(frames.length, 1);
  assert.equal(frames[0]!.chunk.length, 512);
  c.dispose();
});

test("subscription: deltas are batched, and an event flushes pending deltas before it", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { store, bus } = newStore();
    const thread = seedThread(store);
    const { socket, conn, sub } = connect(store, bus);
    sub(thread.id);
    socket.sent.length = 0;
    bus.emit("delta", { threadId: thread.id, itemId: "i1", offset: 0, text: "Hel" });
    bus.emit("delta", { threadId: thread.id, itemId: "i1", offset: 3, text: "lo" });
    bus.emit("delta", { threadId: "other", itemId: "i9", offset: 0, text: "no" });
    assert.equal(socket.sent.length, 0, "held for the window");
    store.renameThread(thread.id, "x");
    assert.deepEqual(socket.sent.map((m) => m.t), ["delta", "event"]);
    assert.deepEqual(socket.sent[0], { t: "delta", sub: "s1", target: "item", id: "i1", offset: 0, chunk: "Hello" });
    bus.emit("delta", { threadId: thread.id, itemId: "i1", offset: 5, text: "!" });
    mock.timers.tick(50);
    assert.deepEqual(socket.sent.at(-1), { t: "delta", sub: "s1", target: "item", id: "i1", offset: 5, chunk: "!" });
    conn.close();
  } finally {
    mock.timers.reset();
  }
});

// ---------- step 9: backpressure ----------

test("backpressure: socket buffer over 8 MB → sub-end overflow, listeners removed", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const { socket, conn, sub } = connect(store, bus);
  const base = bus.listenerCount("event");
  sub(thread.id);
  assert.equal(bus.listenerCount("event"), base + 1);
  socket.bufferedAmount = MAX_BUFFERED_BYTES + 1;
  store.renameThread(thread.id, "x");
  assert.deepEqual(socket.sent.at(-1), { t: "sub-end", sub: "s1", reason: "overflow", message: "The connection fell behind. Catching up…" });
  assert.equal(bus.listenerCount("event"), base);
  assert.equal(bus.listenerCount("delta"), 0);
  assert.equal(conn.subscriptionCount, 0);
  conn.close();
});

test("backpressure on deltas also ends the subscription", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const { socket, conn, sub } = connect(store, bus);
  sub(thread.id);
  socket.bufferedAmount = MAX_BUFFERED_BYTES + 1;
  bus.emit("delta", { threadId: thread.id, itemId: "i", offset: 0, text: "x" });
  assert.equal(socket.sent.at(-1)!.t, "sub-end");
  assert.equal(bus.listenerCount("delta"), 0);
  conn.close();
});

// ---------- real server ----------

let t: Awaited<ReturnType<typeof startTestServer>>;
before(async () => {
  t = await startTestServer();
});
after(async () => {
  await t.server.close();
});

test("real socket: subscribe, live event, resubscribe from the cursor, close cleans up", async () => {
  const thread = seedThread(t.store);
  const base = t.bus.listenerCount("event");
  const c = await TestClient.open(t.url());
  c.send({ t: "sub", id: "s", topic: "thread", threadId: thread.id });
  const synced = await c.waitFor((m) => m.t === "synced");
  assert.equal(c.frames.filter((m) => m.t === "snapshot").length, 1);

  t.store.renameThread(thread.id, "live");
  const ev = await c.waitFor((m) => m.t === "event");
  assert.equal(ev.t === "event" && ev.event.type === "thread.upserted" && ev.event.payload.title, "live");

  // client "reconnects" with its cursor = last applied seq: replay of the missed change only
  c.send({ t: "unsub", id: "s" });
  t.store.renameThread(thread.id, "missed");
  const from = c.frames.length;
  c.send({ t: "sub", id: "s2", topic: "thread", threadId: thread.id, afterSeq: ev.t === "event" ? ev.seq : 0 });
  await c.waitFor((m) => m.t === "synced" && m.sub === "s2", 2000, from);
  const replay = c.frames.slice(from).filter((m) => m.t === "event" && m.sub === "s2");
  assert.equal(replay.length, 1);
  assert.ok(synced.t === "synced");

  c.close();
  await c.waitClosed();
  for (let i = 0; i < 50 && t.bus.listenerCount("event") > base; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(t.bus.listenerCount("event"), base, "socket close removed the subscription's listener");
});
