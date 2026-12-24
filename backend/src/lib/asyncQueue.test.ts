import { test } from "node:test";
import assert from "node:assert/strict";
import { AsyncQueue } from "./asyncQueue.ts";

test("async queue: items pushed before and after the reader arrives come out in order; end() ends the reader", async () => {
  const q = new AsyncQueue<number>();
  q.push(1);
  q.push(2);
  const got: number[] = [];
  const reader = (async () => {
    for await (const n of q) got.push(n);
  })();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got, [1, 2]);
  q.push(3);
  q.end();
  await reader;
  assert.deepEqual(got, [1, 2, 3]);
  assert.throws(() => q.push(4), /ended/);
});

test("async queue: end(true) throws away what nobody read", async () => {
  const q = new AsyncQueue<number>();
  q.push(1);
  q.end(true);
  for await (const n of q) assert.fail(`got ${n}`);
});
