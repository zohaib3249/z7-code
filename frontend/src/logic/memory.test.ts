import { test } from "node:test";
import assert from "node:assert/strict";
import { factFits, fromDecision } from "./memory.ts";

test("a fact is found by any of its words", () => {
  const f = { topic: "Export separator", text: "Exports use a semicolon." };
  assert.ok(factFits(f, "semi EXPORT"));
  assert.ok(factFits(f, ""));
  assert.ok(!factFits(f, "export comma"));
});

test("a decision becomes a fact that is clear without its chat, and is never too long to save", () => {
  assert.deepEqual(fromDecision("Which separator?", "Semicolon"), { topic: "Which separator", text: "Which separator? Semicolon" });
  const long = fromDecision(`${"q".repeat(200)}?`, "a".repeat(500));
  assert.deepEqual([long.topic.length, long.text.length], [80, 400]);
});
