import { test } from "node:test";
import assert from "node:assert/strict";
import { historySummary, withHistory } from "./historySummary.ts";
import type { Item } from "./types.ts";

const item = (type: Item["type"], text: string | null) => ({ type, text }) as Item;

test("historySummary: only what was said, in order", () => {
  assert.equal(historySummary([item("user_message", "hi"), item("reasoning", "hm"), item("assistant_message", " hello "), item("command", "ls"), item("assistant_message", ""), item("user_message", "more")]), "User: hi\n\nYou: hello\n\nUser: more");
});

test("historySummary: null when Claude never answered", () => {
  assert.equal(historySummary([]), null);
  assert.equal(historySummary([item("user_message", "hi")]), null);
});

test("historySummary: long messages are cut and the newest are kept", () => {
  const many = Array.from({ length: 40 }, (_, i) => item(i % 2 ? "assistant_message" : "user_message", `#${i} ${"x".repeat(5_000)}`));
  const s = historySummary(many)!;
  assert.ok(s.length < 13_000 && s.length > 8_000, String(s.length));
  assert.match(s, /You: #39 x/);
  assert.doesNotMatch(s, /#0 /);
  assert.ok(s.indexOf("#38") < s.indexOf("#39"));
  assert.match(s, /\[…\]/);
});

test("withHistory: the user's own message comes last, unchanged", () => {
  assert.ok(withHistory("S", "do  it").endsWith("</earlier_conversation>\n\ndo  it"));
});
