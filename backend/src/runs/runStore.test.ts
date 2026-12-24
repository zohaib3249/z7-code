import { test } from "node:test";
import assert from "node:assert/strict";
import { newStore, seedThread } from "../test/fixtures.ts";
import { RunStore } from "./runStore.ts";

test("runStore: active, next in the queue, count, receipts; per chat", () => {
  const { db, store } = newStore();
  const runs = new RunStore(db);
  const a = seedThread(store).id;
  const b = seedThread(store).id;
  const send = (threadId: string, commandId: string, status: "queued" | "starting") => store.sendMessage({ commandId, threadId, text: commandId, status }).run.id;
  assert.equal(runs.hasActiveRun(a), false);
  assert.equal(runs.nextQueued(a), null);
  const first = send(a, "a1", "starting");
  const second = send(a, "a2", "queued");
  const third = send(a, "a3", "queued");
  for (const status of ["starting", "running", "waiting"] as const) {
    store.setRunStatus(first, status);
    assert.equal(runs.hasActiveRun(a), true, status);
  }
  assert.equal(runs.hasActiveRun(b), false);
  assert.equal(runs.nextQueued(a), second);
  assert.equal(runs.queuedCount(a), 2);
  assert.equal(runs.queuedCount(b), 0);
  db.prepare("UPDATE runs SET queue_position = 0 WHERE id = ?").run(third);
  assert.equal(runs.nextQueued(a), third, "queue position decides, not age");
  db.prepare("UPDATE runs SET queue_held = 1 WHERE id = ?").run(third);
  assert.equal(runs.nextQueued(a), second);
  store.setRunStatus(first, "completed");
  assert.equal(runs.hasActiveRun(a), false);
  assert.deepEqual([runs.hasReceipt("a1"), runs.hasReceipt("zz")], [true, false]);
});

test("setRunStatus: times, queue position and the chat's state change together", () => {
  const { store, seen } = newStore();
  const threadId = seedThread(store).id;
  const id = store.sendMessage({ commandId: "c", threadId, text: "q", status: "queued" }).run.id;
  assert.equal(store.setRunStatus(id, "starting").queuePosition, null);
  assert.equal(store.getThread(threadId)!.runState, "running");
  const running = store.setRunStatus(id, "running", { claudeSessionId: "s" });
  assert.ok(running.startedAt && !running.completedAt);
  store.setRunStatus(id, "waiting");
  assert.equal(store.getThread(threadId)!.runState, "waiting");
  assert.equal(store.setRunStatus(id, "running").startedAt, running.startedAt, "start time is kept");
  seen.length = 0;
  const ended = store.setRunStatus(id, "failed", { errorClass: "usage_limit", errorText: "m", usageLimitResetAt: "t" });
  assert.deepEqual([ended.status, ended.errorClass, ended.errorText, ended.usageLimitResetAt, ended.claudeSessionId], ["failed", "usage_limit", "m", "t", "s"]);
  assert.ok(ended.completedAt);
  assert.equal(store.getThread(threadId)!.runState, "limited");
  assert.deepEqual(seen.map((e) => e.type), ["run.upserted", "thread.upserted"]);
  seen.length = 0;
  assert.deepEqual(store.setRunStatus(id, "completed"), ended, "an ended run keeps its ending");
  assert.equal(seen.length, 0);
});
