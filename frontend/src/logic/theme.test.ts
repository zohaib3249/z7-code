import assert from "node:assert/strict";
import { test } from "node:test";
import { letters } from "./sidebar.ts";
import { readTheme } from "./theme.ts";

test("only light and dark are a choice, everything else follows the computer", () => {
  assert.equal(readTheme("light"), "light");
  assert.equal(readTheme("dark"), "dark");
  for (const other of [null, "", "auto", "blue"]) assert.equal(readTheme(other), "auto");
});

test("two letters stand for a name", () => {
  assert.equal(letters("demo-rewards"), "DR");
  assert.equal(letters("luxenio"), "LU");
  assert.equal(letters("Ärzte_app"), "ÄA");
  assert.equal(letters("--"), "?");
});
