import { test } from "node:test";
import assert from "node:assert/strict";
import { fitsWords } from "./long.ts";

test("a row is found when every word is somewhere in it", () => {
  assert.ok(fitsWords("Export separator Exports use a semicolon.", "semi EXPORT"));
  assert.ok(fitsWords("Export separator", ""));
  assert.ok(!fitsWords("Export separator Exports use a semicolon.", "export comma"));
});
