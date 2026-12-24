import assert from "node:assert/strict";
import { test } from "node:test";
import { streak } from "./streak.ts";

test("a week without orders doesn't end the streak", () => {
  assert.equal(streak([true, null, true, false]), 2);
  assert.equal(streak([null, null]), 0);
});
