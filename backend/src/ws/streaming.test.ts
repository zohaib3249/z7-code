// Joining a chat while Claude is writing: the text so far must arrive whole, once.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OpenThreadSnapshot, ServerMsg } from "../../../shared/protocol.ts";
import type { TextTarget } from "../chats/itemsFromProvider.ts";
import { FakeSocket } from "../test/fakeSocket.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Connection } from "./connection.ts";
import { MethodRegistry } from "./methods.ts";
import { openThreadSub } from "./threadSubscription.ts";

function setup() {
  const s = newStore();
  const thread = seedThread(s.store);
  const { run } = s.store.sendMessage({ commandId: "c", threadId: thread.id, text: "q", status: "starting" });
  const target: TextTarget = { id: `${run.id}:a`, threadId: thread.id, runId: run.id, type: "assistant_message", nativeId: "a" };
  const join = (afterSeq?: number) => {
    const socket = new FakeSocket();
    const conn = new Connection(socket, { methods: new MethodRegistry(), topics: { thread: (c, m, ended) => openThreadSub(c, m, s, ended) } });
    conn.onMessage(JSON.stringify({ t: "sub", id: "s", topic: "thread", threadId: thread.id, afterSeq }));
    return { socket, conn };
  };
  return { ...s, target, join };
}
const deltas = (sent: ServerMsg[]) => sent.filter((m) => m.t === "delta").map((m) => [m.offset, m.chunk]);

test("a snapshot mid-answer carries the unsaved text; the next chunk continues it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  s.stream.append(s.target, "Hello ");
  const { socket, conn } = s.join();
  const snap = socket.of("snapshot")[0]!.data as OpenThreadSnapshot;
  assert.deepEqual(snap.streaming, [{ id: s.target.id, text: "Hello " }]);
  s.stream.append(s.target, "world");
  t.mock.timers.tick(50);
  assert.deepEqual(deltas(socket.sent), [[6, "world"]]);
  conn.close();
});

test("a replay mid-answer resends the text from offset 0 before synced, then continues", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup();
  const before = s.store.highWater();
  s.stream.append(s.target, "Hello ");
  const { socket, conn } = s.join(before);
  assert.deepEqual(socket.sent.map((m) => m.t), ["event", "delta", "synced"]);
  assert.deepEqual(deltas(socket.sent), [[0, "Hello "]]);
  s.stream.append(s.target, "world");
  s.stream.finish(s.target, "completed");
  assert.deepEqual(socket.sent.slice(3).map((m) => m.t), ["delta", "event"], "last chunk first, then the final text");
  assert.deepEqual(deltas(socket.sent)[1], [6, "world"]);
  conn.close();
});
