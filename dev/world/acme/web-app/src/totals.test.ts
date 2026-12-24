import assert from "node:assert/strict";
import { test } from "node:test";
import { SAMPLES } from "./rows.ts";
import { money, total } from "./totals.ts";

test("adds up all rows", () => {
  assert.equal(total(SAMPLES), 198_875);
  assert.equal(total([]), 0);
});

test("writes cents as euros", () => {
  assert.equal(money(12_950), "€129.50");
});
