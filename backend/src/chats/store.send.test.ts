import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../lib/errors.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { POSITION_STRIDE } from "./store.ts";

const isApp = (code: string) => (err: unknown) => err instanceof AppError && err.code === code;

test("same commandId twice → one run, same ids, nothing written the second time", () => {
  const { db, store, seen } = newStore();
  const thread = seedThread(store);
  const first = store.sendMessage({ commandId: "c1", threadId: thread.id, text: "hello", status: "starting" });
  const eventsAfterFirst = seen.length;
  const again = store.sendMessage({ commandId: "c1", threadId: thread.id, text: "hello", status: "starting" });

  assert.equal(first.duplicate, false);
  assert.equal(again.duplicate, true);
  assert.equal(again.run.id, first.run.id);
  assert.equal(again.userItem.id, first.userItem.id);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n, 1);
  assert.equal(seen.length, eventsAfterFirst, "a repeat emits nothing");

  const receipt = { ...(db.prepare("SELECT * FROM command_receipts WHERE command_id = 'c1'").get() as object) } as Record<string, unknown>;
  assert.equal(receipt.type, "thread.send");
  assert.equal(receipt.status, "accepted");
  assert.deepEqual(JSON.parse(String(receipt.result_json)), { runId: first.run.id, userItemId: first.userItem.id });
});

test("send writes run, user item, thread change and receipt in one txn, events tagged with the commandId", () => {
  const { db, store, seen } = newStore();
  const thread = seedThread(store);
  const before = seen.length;
  const { run, userItem } = store.sendMessage({ commandId: "c1", threadId: thread.id, text: "fix the login", status: "starting" });

  assert.deepEqual(seen.slice(before).map((e) => e.type), ["run.upserted", "item.upserted", "thread.upserted"]);
  assert.equal(run.ordinal, 1);
  assert.equal(run.status, "starting");
  assert.equal(run.model, thread.model);
  assert.equal(run.source, "user");
  assert.equal(run.queuePosition, null);
  assert.equal(run.userItemId, userItem.id);
  assert.equal(userItem.type, "user_message");
  assert.equal(userItem.position, POSITION_STRIDE);
  assert.deepEqual(userItem.payload, { text: "fix the login", attachments: [] });
  const t = store.getThread(thread.id)!;
  assert.equal(t.runState, "running");
  const cmdIds = db.prepare("SELECT DISTINCT command_id FROM events WHERE seq > ?").all(seen[before - 1]!.seq).map((r) => r.command_id);
  assert.deepEqual(cmdIds, ["c1"]);
});

test("two queued messages → positions 1_000_000 and 2_000_000 and queue positions 1, 2", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  const a = store.sendMessage({ commandId: "a", threadId: thread.id, text: "one", status: "queued" });
  const b = store.sendMessage({ commandId: "b", threadId: thread.id, text: "two", status: "queued" });
  assert.equal(a.userItem.position, 1_000_000);
  assert.equal(b.userItem.position, 2_000_000);
  assert.deepEqual([a.run.queuePosition, b.run.queuePosition], [1, 2]);
  assert.deepEqual([a.run.ordinal, b.run.ordinal], [1, 2]);
  assert.equal(store.getThread(thread.id)!.runState, "queued");
  store.setRunStatus(a.run.id, "cancelled");
  assert.equal(store.getThread(thread.id)!.runState, "queued");
  store.setRunStatus(b.run.id, "cancelled");
  assert.equal(store.getThread(thread.id)!.runState, "idle");
});

test("items added to run 1 after run 2 was queued still sort before 2_000_000", () => {
  const { db, store } = newStore();
  const thread = seedThread(store);
  const r1 = store.sendMessage({ commandId: "a", threadId: thread.id, text: "one", status: "starting" });
  const r2 = store.sendMessage({ commandId: "b", threadId: thread.id, text: "two", status: "queued" });
  const reply = store.upsertItem({ threadId: thread.id, runId: r1.run.id, type: "assistant_message", status: "running", text: "Sure", payload: { text: "Sure" } });
  const tool = store.upsertItem({ threadId: thread.id, runId: r1.run.id, type: "tool_call", status: "running", nativeId: "toolu_1", payload: { name: "Read" } });
  assert.equal(reply.position, 1_000_001);
  assert.equal(tool.position, 1_000_002);
  const order = (db.prepare("SELECT id FROM items WHERE thread_id = ? ORDER BY position").all(thread.id) as { id: string }[]).map((r) => r.id);
  assert.deepEqual(order, [r1.userItem.id, reply.id, tool.id, r2.userItem.id]);
});

test("upsertItem updates in place, keeps position, and skips a no-op", () => {
  const { store, seen } = newStore();
  const thread = seedThread(store);
  const { run } = store.sendMessage({ commandId: "a", threadId: thread.id, text: "go", status: "starting" });
  const item = store.upsertItem({ threadId: thread.id, runId: run.id, type: "assistant_message", status: "running", text: "Hel", payload: { text: "Hel" } });
  const n = seen.length;
  const same = store.upsertItem({ id: item.id, threadId: thread.id, runId: run.id, type: "assistant_message", status: "running", text: "Hel", payload: { text: "Hel" } });
  assert.equal(seen.length, n, "no-op writes no event");
  assert.deepEqual(same, item);
  const done = store.upsertItem({ id: item.id, threadId: thread.id, runId: run.id, type: "assistant_message", status: "completed", text: "Hello", payload: { text: "Hello" } });
  assert.equal(done.position, item.position);
  assert.equal(done.status, "completed");
  assert.equal(seen.length, n + 1);
  const last = seen.at(-1)!;
  assert.equal(last.type === "item.upserted" && last.payload.text, "Hello");
});

test("a second active run in a thread is refused with `busy`; the queue is fine", () => {
  const { store } = newStore();
  const thread = seedThread(store);
  store.sendMessage({ commandId: "a", threadId: thread.id, text: "one", status: "starting" });
  assert.throws(() => store.sendMessage({ commandId: "b", threadId: thread.id, text: "two", status: "starting" }), isApp("busy"));
  // the failed send left nothing behind: no receipt, so the same id can be queued
  const queued = store.sendMessage({ commandId: "b", threadId: thread.id, text: "two", status: "queued" });
  assert.equal(queued.run.ordinal, 2);
});

test("plain errors: empty text, unknown thread, commandId reused on another thread, item on a foreign run", () => {
  const { store } = newStore();
  const t1 = seedThread(store);
  const t2 = seedThread(store);
  assert.throws(() => store.sendMessage({ commandId: "x", threadId: t1.id, text: "  ", status: "queued" }), isApp("bad_request"));
  assert.throws(() => store.sendMessage({ commandId: "x", threadId: "nope", text: "hi", status: "queued" }), isApp("not_found"));
  const { run } = store.sendMessage({ commandId: "x", threadId: t1.id, text: "hi", status: "queued" });
  assert.throws(() => store.sendMessage({ commandId: "x", threadId: t2.id, text: "hi", status: "queued" }), isApp("conflict"));
  assert.throws(() => store.upsertItem({ threadId: t2.id, runId: run.id, type: "notice", status: "completed", payload: {} }), isApp("not_found"));
});
