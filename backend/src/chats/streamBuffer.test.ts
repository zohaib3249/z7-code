import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { newStore, seedThread } from "../test/fixtures.ts";
import type { TextTarget } from "./itemsFromProvider.ts";
import { StreamBuffer } from "./streamBuffer.ts";
import type { ItemDelta } from "./types.ts";

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = newStore();
  const thread = seedThread(s.store);
  const { run } = s.store.sendMessage({ commandId: "c", threadId: thread.id, text: "q", status: "starting" });
  const deltas: ItemDelta[] = [];
  s.bus.on("delta", (d) => deltas.push(d));
  const target: TextTarget = { id: `${run.id}:a`, threadId: thread.id, runId: run.id, type: "assistant_message", nativeId: "a" };
  s.seen.length = 0;
  return { ...s, thread, run, deltas, target, stream: new StreamBuffer(s.store, s.bus) };
}
const itemWrites = (seen: { type: string }[]) => seen.filter((e) => e.type === "item.upserted").length;

test("100 chunks in 5 s → at most 4 writes, 100 deltas, the final text is whole", (t) => {
  const s = setup(t);
  let full = "";
  for (let i = 0; i < 100; i++) {
    s.stream.append(s.target, `w${i} `);
    full += `w${i} `;
    t.mock.timers.tick(50);
  }
  s.stream.finish(s.target, "completed");
  assert.ok(itemWrites(s.seen) <= 4, `${itemWrites(s.seen)} writes`);
  assert.equal(s.deltas.length, 100);
  let shown = "";
  for (const d of s.deltas) {
    assert.equal(d.offset, shown.length);
    shown += d.text;
  }
  assert.equal(shown, full);
  const item = s.store.getItem(s.target.id)!;
  assert.deepEqual([item.text, item.status], [full, "completed"]);
});

test("the item exists before its first delta, and is saved every 2 s while text arrives", (t) => {
  const s = setup(t);
  let known = false;
  s.bus.on("delta", () => (known = s.store.getItem(s.target.id) !== null));
  s.stream.append(s.target, "one");
  assert.equal(known, true);
  assert.equal(s.store.getItem(s.target.id)!.text, "");
  t.mock.timers.tick(1999);
  assert.equal(s.store.getItem(s.target.id)!.text, "");
  t.mock.timers.tick(1);
  assert.deepEqual([s.store.getItem(s.target.id)!.text, s.store.getItem(s.target.id)!.status], ["one", "running"]);
  const writes = itemWrites(s.seen);
  t.mock.timers.tick(60_000);
  assert.equal(itemWrites(s.seen), writes, "nothing new, nothing written");
});

test("streaming(threadId): unsaved text included, only this chat's, gone once finished", (t) => {
  const s = setup(t);
  s.stream.append(s.target, "hel");
  s.stream.append(s.target, "lo");
  assert.deepEqual(s.stream.streaming(s.thread.id), [{ id: s.target.id, text: "hello" }]);
  assert.deepEqual(s.stream.streaming("other"), []);
  s.stream.finish(s.target, "completed", "hello!");
  assert.deepEqual(s.stream.streaming(s.thread.id), []);
  assert.equal(s.store.getItem(s.target.id)!.text, "hello!");
  t.mock.timers.tick(10_000);
  assert.equal(s.store.getItem(s.target.id)!.status, "completed", "no late save after the end");
});

test("finish without any delta saves the item in one go", (t) => {
  const s = setup(t);
  s.stream.finish(s.target, "completed", "whole");
  assert.equal(itemWrites(s.seen), 1);
  assert.equal(s.store.getItem(s.target.id)!.text, "whole");
});

test("a failed save keeps the text and tries again; finish throws so its caller can retry", (t) => {
  const s = setup(t);
  s.stream.append(s.target, "kept");
  const real = s.store.upsertItem.bind(s.store);
  s.store.upsertItem = () => {
    throw new Error("disk full");
  };
  t.mock.method(console, "error", () => {});
  t.mock.timers.tick(2000); // must not throw out of the timer
  assert.throws(() => s.stream.finish(s.target, "completed"), /disk full/);
  s.store.upsertItem = real;
  s.stream.finish(s.target, "completed");
  assert.equal(s.store.getItem(s.target.id)!.text, "kept");
});
