import assert from "node:assert/strict";
import { test } from "node:test";
import { allowed } from "./limits.ts";

test("the 61st request in a minute is refused, a minute later it works again", () => {
  for (let i = 0; i < 60; i += 1) assert.equal(allowed("ann", 1_000 + i), true);
  assert.equal(allowed("ann", 1_100), false);
  assert.equal(allowed("ann", 70_000), true);
});
