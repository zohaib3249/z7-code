import { test } from "node:test";
import assert from "node:assert/strict";
import { fromDecision } from "./memory.ts";

test("a decision becomes a fact that is clear without its chat, and is never too long to save", () => {
  assert.deepEqual(fromDecision("Which separator?", "Semicolon"), { topic: "Which separator", text: "Which separator? Semicolon" });
  const long = fromDecision(`${"q".repeat(200)}?`, "a".repeat(500));
  assert.deepEqual([long.topic.length, long.text.length], [80, 400]);
});
