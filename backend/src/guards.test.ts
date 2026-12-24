// Tests that pin behaviour an earlier test let slip (Phase 0 review #4). Each one was checked to
// fail with the matching bug put back in by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { StreamBuffer } from "./chats/streamBuffer.ts";
import type { ServerMsg, ThreadSnapshot } from "../../shared/protocol.ts";
import type { ChatBus } from "./chats/bus.ts";
import { decideThreadResume } from "./chats/history.ts";
import { ChatStore } from "./chats/store.ts";
import { AppError } from "./lib/errors.ts";
import { FakeSocket } from "./test/fakeSocket.ts";
import { newStore, seedThread } from "./test/fixtures.ts";
import { Connection } from "./ws/connection.ts";
import { MethodRegistry } from "./ws/methods.ts";
import { openShellSub } from "./ws/shellSubscription.ts";
import { openThreadSub } from "./ws/threadSubscription.ts";

function connect(store: ChatStore, bus: ChatBus) {
  const socket = new FakeSocket();
  const conn = new Connection(socket, {
    methods: new MethodRegistry(),
    topics: {
      thread: (c, m, ended) => openThreadSub(c, m, { store, bus, stream: new StreamBuffer(store, bus) }, ended),
      shell: (c, m, ended) => openShellSub(c, m, { store, bus }, ended),
    },
  });
  return { socket, conn };
}

const events = (sent: ServerMsg[]) => sent.filter((m): m is Extract<ServerMsg, { t: "event" }> => m.t === "event");

/** Commits a rename inside highWater(): before or after it reads the head. */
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

test("replay of exactly 128 missed events sends all 128, not a snapshot", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  const after = store.highWater();
  for (let i = 0; i < 128; i++) store.renameThread(thread.id, `t${i}`);
  const { socket, conn } = connect(store, bus);
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id, afterSeq: after }));
  const evs = events(socket.sent);
  assert.equal(evs.length, 128);
  assert.deepEqual(evs.map((e) => e.seq), Array.from({ length: 128 }, (_, i) => after + 1 + i));
  assert.equal(socket.sent.at(-1)!.t, "synced");
  conn.close();
});

for (const status of ["running", "waiting", "starting"] as const) {
  test(`a second active run is refused while one is ${status}`, () => {
    const { db, store } = newStore();
    const thread = seedThread(store);
    const { run } = store.sendMessage({ commandId: "a", threadId: thread.id, text: "one", status: "starting" });
    db.prepare("UPDATE runs SET status = ? WHERE id = ?").run(status, run.id);
    assert.throws(
      () => store.sendMessage({ commandId: "b", threadId: thread.id, text: "two", status: "starting" }),
      (e) => e instanceof AppError && e.code === "busy",
    );
  });
}

test("sidebar: a commit right after the high-water read arrives once, after synced (listens before reading)", () => {
  const { db, bus } = newStore();
  const store = new RacyStore(db, bus);
  const thread = seedThread(store);
  const { socket, conn } = connect(store, bus);
  store.race = { when: "after", threadId: thread.id };
  conn.onMessage(JSON.stringify({ t: "sub", id: "sh", topic: "shell" }));
  assert.deepEqual(socket.sent.map((m) => m.t), ["snapshot", "synced", "event"]);
  conn.close();
});

test("sidebar: a commit right before the high-water read is sent once (already-seen check)", () => {
  const { db, bus } = newStore();
  const store = new RacyStore(db, bus);
  const thread = seedThread(store);
  const after = store.highWater();
  const { socket, conn } = connect(store, bus);
  store.race = { when: "before", threadId: thread.id };
  conn.onMessage(JSON.stringify({ t: "sub", id: "sh", topic: "shell", afterSeq: after }));
  assert.deepEqual(socket.sent.map((m) => m.t), ["event", "synced"]);
  conn.close();
});

test("thread replay is capped at the high-water mark: a commit after the read is sent once, after synced", () => {
  const { db, bus } = newStore();
  const store = new RacyStore(db, bus);
  const thread = seedThread(store);
  store.renameThread(thread.id, "missed");
  const after = store.highWater() - 1;
  const { socket, conn } = connect(store, bus);
  store.race = { when: "after", threadId: thread.id };
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id, afterSeq: after }));
  assert.deepEqual(socket.sent.map((m) => m.t), ["event", "synced", "event"]);
  const seqs = events(socket.sent).map((e) => e.seq);
  assert.equal(new Set(seqs).size, seqs.length, "no event sent twice");
  conn.close();
});

test("the thread socket sends the full chat, not the 10-turn window", () => {
  const { store, bus } = newStore();
  const thread = seedThread(store);
  for (let i = 1; i <= 12; i++) store.sendMessage({ commandId: `c${i}`, threadId: thread.id, text: `q${i}`, status: "queued" });
  const { socket, conn } = connect(store, bus);
  conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id }));
  const snap = (socket.sent[0] as Extract<ServerMsg, { t: "snapshot" }>).data as ThreadSnapshot;
  assert.equal(snap.items.length, 12);
  assert.equal(snap.hasMoreHistory, false);
  conn.close();
});

test("highWater keeps the last seq after event rows are deleted", () => {
  const { db, store } = newStore();
  const thread = seedThread(store);
  store.renameThread(thread.id, "a");
  store.renameThread(thread.id, "b");
  const high = store.highWater();
  db.prepare("DELETE FROM events WHERE seq > ?").run(high - 2);
  assert.equal(store.highWater(), high);
});

test("prune boundary: a cursor exactly at prunedThrough can still replay", () => {
  const stats = { count: 3, bytes: 300, prunedThrough: 10, hasCreate: false };
  assert.equal(decideThreadResume({ afterSeq: 10, high: 13, stats }).mode, "replay");
  assert.equal(decideThreadResume({ afterSeq: 9, high: 13, stats }).mode, "snapshot");
});

test("two items can't share a position in one thread (unique index)", () => {
  const { db, store } = newStore();
  const thread = seedThread(store);
  const { run, userItem } = store.sendMessage({ commandId: "c", threadId: thread.id, text: "hi", status: "queued" });
  const now = new Date().toISOString();
  assert.throws(
    () =>
      db
        .prepare("INSERT INTO items (id, thread_id, run_id, position, type, status, payload_json, created_at, updated_at) VALUES ('dup', ?, ?, ?, 'notice', 'completed', '{}', ?, ?)")
        .run(thread.id, run.id, userItem.position, now, now),
    /UNIQUE constraint failed: items\.thread_id, items\.position/,
  );
});
