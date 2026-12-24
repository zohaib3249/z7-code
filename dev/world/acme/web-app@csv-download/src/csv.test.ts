import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "./csv.ts";

test("a name with a comma stays one cell", () => {
  const text = toCsv([{ customer: "Harbour, Boats & Co", date: "2026-12-18", total: 100 }]);
  assert.equal(text.split("\n")[1], '"Harbour, Boats & Co",2026-12-18,1.00');
});

test("a name with a quote stays one cell", () => {
  const text = toCsv([{ customer: 'The "Old" Mill', date: "2026-12-18", total: 100 }]);
  assert.equal(text.split("\n")[1], '"The ""Old"" Mill",2026-12-18,1.00');
});
