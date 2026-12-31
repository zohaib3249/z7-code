import assert from "node:assert/strict";
import { test } from "node:test";
import { once, readOnce } from "./once.ts";

test("inside of readOnce something is made once, outside each time", () => {
  let made = 0;
  const ask = () => once("a", () => ++made);
  assert.deepEqual([ask(), ask()], [1, 2]);
  assert.deepEqual(readOnce(() => [ask(), readOnce(ask), ask()]), [3, 3, 3]);
  assert.equal(ask(), 4);
});

test("a failure is not kept, and nothing is kept after one", () => {
  let tries = 0;
  const ask = () => once("b", () => { if (++tries === 1) throw new Error("no"); return tries; });
  assert.deepEqual(readOnce(() => { assert.throws(ask); return [ask(), ask()]; }), [2, 2]);
  assert.throws(() => readOnce(() => { ask(); throw new Error("over"); }));
  assert.equal(ask(), 4);
});
