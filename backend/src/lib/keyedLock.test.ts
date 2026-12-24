import { test } from "node:test";
import assert from "node:assert/strict";
import { KeyedLock } from "./keyedLock.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("two calls on one key run in order, never overlapping", async () => {
  const lock = new KeyedLock();
  const log: string[] = [];
  const a = lock.run("t1", async () => {
    log.push("a start");
    await sleep(30);
    log.push("a end");
    return "a";
  });
  const b = lock.run("t1", async () => {
    log.push("b start");
    await sleep(1);
    log.push("b end");
    return "b";
  });
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"]);
  assert.deepEqual(log, ["a start", "a end", "b start", "b end"]);
});

test("different keys run in parallel", async () => {
  const lock = new KeyedLock();
  const log: string[] = [];
  const job = (name: string, ms: number) => async () => {
    log.push(`${name} start`);
    await sleep(ms);
    log.push(`${name} end`);
  };
  await Promise.all([lock.run("t1", job("a", 30)), lock.run("t2", job("b", 5))]);
  assert.deepEqual(log, ["a start", "b start", "b end", "a end"]);
});

test("a failing call rejects its caller but the next call on the key still runs", async () => {
  const lock = new KeyedLock();
  const first = lock.run("t1", async () => {
    throw new Error("boom");
  });
  const second = lock.run("t1", () => "ok");
  await assert.rejects(first, /boom/);
  assert.equal(await second, "ok");
});

test("sync functions work, and idle keys are dropped", async () => {
  const lock = new KeyedLock();
  const p = lock.run("t1", () => 42);
  assert.equal(lock.isBusy("t1"), true);
  assert.equal(await p, 42);
  await sleep(0);
  assert.equal(lock.isBusy("t1"), false);
  assert.equal(lock.size, 0);
});

test("isBusy is false right after awaiting the last call (no extra tick needed)", async () => {
  const lock = new KeyedLock();
  await lock.run("t1", async () => {
    await sleep(1);
  });
  assert.equal(lock.isBusy("t1"), false);
  assert.equal(lock.size, 0);
  await assert.rejects(lock.run("t2", () => Promise.reject(new Error("x"))));
  assert.equal(lock.isBusy("t2"), false);
});
