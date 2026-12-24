import { test } from "node:test";
import assert from "node:assert/strict";
import { costText, fromMemory, modelName, short, usedText } from "./tokens.ts";

test("tokens, money and models in short words", () => {
  assert.deepEqual([0, 950, 1000, 12_440, 100_000, 999_499, 999_900, 1_234_000].map(short), ["0", "950", "1k", "12.4k", "100k", "999k", "1M", "1.2M"]);
  assert.deepEqual([0, 0.004, 1.5].map(costText), ["$0", "under $0.01", "$1.50"]);
  assert.deepEqual(["claude-opus-5-5", "claude-haiku-5-5-20260101", "claude-sonnet-5", "other"].map(modelName), ["Opus 5.5", "Haiku 5.5", "Sonnet 5", "other"]);
  assert.deepEqual([fromMemory({ tokens: 0, cacheRead: 0 }), fromMemory({ tokens: 200, cacheRead: 150 })], [0, 75]);
});

test("one answer in a line: tokens, money, time; what is not known is left out", () => {
  const usage = { used: [{ model: "a", input: 1000, output: 500, cacheWritten: 500, cacheRead: 45_000, dollars: 0.2 }, { model: "b", input: 900, output: 100, cacheWritten: 0, cacheRead: 0, dollars: 0.01 }], reported: [] };
  const at = { startedAt: "2026-12-23T10:00:00.000Z", completedAt: "2026-12-23T10:01:12.000Z" };
  assert.equal(usedText({ usage, costUsd: 0.21, ...at }), "48k tokens, about $0.21, 1 min 12 s");
  assert.equal(usedText({ usage, costUsd: 0.001, startedAt: null, completedAt: null }), "48k tokens, under $0.01");
  assert.equal(usedText({ usage: null, costUsd: 0.3, ...at }), "");
});
