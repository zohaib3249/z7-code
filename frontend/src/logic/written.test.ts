import { test } from "node:test";
import assert from "node:assert/strict";
import { nextShown } from "./written.ts";
import { contextShare, shortenText } from "./contextView.ts";
import { shortName } from "./limits.ts";

test("a long text that comes at once is written within two seconds, and ends whole", () => {
  const text = "a".repeat(2_000);
  let n = 0;
  let steps = 0;
  for (; n < text.length; steps++) n = nextShown(n, text);
  assert.equal(n, text.length);
  assert.ok(steps > 10 && steps < 66, `${steps} steps`);
  assert.equal(nextShown(0, "ab😀cd"), 4);
});

test("context and limits in words", () => {
  assert.equal(contextShare({ used: 10, size: 1_000_000 }), 1);
  assert.equal(contextShare({ used: 10, size: null }), null);
  assert.match(shortenText({ shortensAt: 200_000 }, "Codex"), /about 200k tokens/);
  assert.match(shortenText({ shortensAt: null }, "Codex"), /^Codex decides/);
  assert.deepEqual(["5-hour limit", "Weekly limit, Gemini", "Monthly limit"].map(shortName), ["5 h", "Week, Gemini", "Month"]);
});
