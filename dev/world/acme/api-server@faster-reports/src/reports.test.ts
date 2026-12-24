import assert from "node:assert/strict";
import { test } from "node:test";
import { report } from "./reports.ts";

test("all orders of a user and their sum", async () => {
  const { rows, total } = (await report("ann")) as { rows: unknown[]; total: number };
  assert.equal(rows.length, 2);
  assert.equal(total, 60_950);
});
