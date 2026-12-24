import { test } from "node:test";
import assert from "node:assert/strict";
import { numberOf, shownNames, spread, ticks } from "./scale.ts";

test("the numbers beside a chart are round and hold all of it", () => {
  assert.deepEqual(ticks(0, 97), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(ticks(-3, 7), [-4, -2, 0, 2, 4, 6, 8]);
  assert.deepEqual(ticks(0, 0.3), [0, 0.1, 0.2, 0.3]);
  assert.deepEqual(ticks(0, 0), [0, 0.2, 0.4, 0.6, 0.8, 1]);
  assert.ok(ticks(5, 5).at(-1)! >= 5);
  assert.deepEqual(ticks(Number.NaN, 1), [0, 1]);
});
test("names under a chart: only as many as fit; what is no number is a gap", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].filter(shownNames(6, 3)), [0, 2, 4]);
  assert.deepEqual([1, "2.5", "", "x", null, Infinity].map(numberOf), [1, 2.5, null, null, null, null]);
});
test("names at the ends of lines never stand on each other", () => {
  assert.deepEqual(spread([10, 12, 50], 15, 0, 100), [10, 25, 50]);
  assert.deepEqual(spread([99, 98], 15, 0, 100), [100, 85]);
});
