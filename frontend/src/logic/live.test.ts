import { test } from "node:test";
import assert from "node:assert/strict";
import type { Item } from "../../../shared/protocol.ts";
import { liveOf, ranText, thinkingWord } from "./live.ts";

let n = 0;
const item = (type: Item["type"], payload: object | null, more: Partial<Item> = {}): Item => ({ id: `i${++n}`, threadId: "t", runId: "r", position: n, type, status: "running", nativeId: null, parentItemId: null, text: null, payload, createdAt: "2026-01-01T10:00:00.000Z", updatedAt: "2026-01-01T10:00:00.000Z", ...more }) as Item;
const tool = (name: string, input: object, more: Partial<Item> = {}) => item(name === "Bash" ? "command" : /Edit|Write/.test(name) ? "file_change" : "tool_call", { tool: name, input, output: null }, more);
const agent = (who: string, more: Partial<Item> = {}) => item("subagent", { name: "coder", title: "Coder", who, task: "The export", lastAction: "Read a.ts", actions: 1 }, more);
const run = { id: "r", startedAt: "2026-01-01T10:00:00.000Z", requestedAt: "2026-01-01T09:59:00.000Z" };
const words = (...items: Item[]) => { const l = liveOf(items, run, undefined, "/w"); return [l.words, l.detail]; };

test("says in plain words what is done right now", () => {
  assert.deepEqual(words(), ["Thinking", null]);
  assert.deepEqual(words(tool("Edit", { file_path: "/w/src/orders.py" })), ["Changing orders.py", null]);
  assert.deepEqual(words(tool("Bash", { command: "pnpm  test\n --all", description: "Run the tests" })), ["Run the tests", "pnpm test --all"]);
  assert.deepEqual(words(tool("Bash", { command: "ls" })), ["Running a command", "ls"]);
  assert.deepEqual(words(tool("Grep", { pattern: "limit" })), ["Searching the code", "limit"]);
  assert.equal(words(tool("mcp__user__code_map", { do: "find", words: "tax" }))[0], "Asking Code map");
  assert.deepEqual(words(item("assistant_message", null)), ["Writing the answer", null]);
  assert.deepEqual(words(tool("Read", { file_path: "/w/a.ts" }, { status: "completed" })), ["Thinking", null], "that one is over");
  assert.deepEqual(words(tool("Read", { file_path: "/w/a.ts" }, { parentItemId: "h" })), ["Thinking", null], "another agent did that");
});

test("while it waits it says for what; a command beside it is not what it does", () => {
  const two = liveOf([agent("Maya"), agent("Noor", { status: "completed" }), agent("Omar"), agent("Lena", { parentItemId: "x" }), tool("Read", { file_path: "/w/a" }, { status: "completed" })], run, ["Coder: Maya", "Coder: Omar"], "/w");
  assert.deepEqual([two.words, two.waits, two.steps, two.since], ["Waiting for 2 agents", true, 1, run.startedAt]);
  const tests = tool("Bash", { command: "pnpm test", description: "Run the tests", run_in_background: true });
  const on = liveOf([tests], run, undefined, "/w");
  assert.deepEqual([on.words, on.thinks, on.beside], ["Thinking", true, ["Run the tests"]]);
  assert.equal(liveOf([tests], run, ["Run the tests"], "/w").words, "Waiting for: Run the tests");
  assert.equal(liveOf([tests, { ...tests, id: "b" }], run, ["a", "b"], "/w").words, "Waiting for 2 commands");
  assert.deepEqual(liveOf([{ ...tests, status: "completed" }], run, undefined, "/w").beside, []);
});

test("the clock", () => assert.deepEqual([0, 7_900, 760_000, 3_729_000].map(ranText), ["0:00", "0:07", "12:40", "1:02:09"]));

test("while it thinks the words change, and none comes twice before all had their turn", () => {
  assert.equal(liveOf([], run, undefined, "/w").thinks, true);
  assert.equal(liveOf([tool("Bash", { command: "ls" })], run, undefined, "/w").thinks, false);
  assert.equal(liveOf([], run, ["a"], "/w").thinks, false);
  const said = Array.from({ length: 24 }, (_, i) => thinkingWord("r", i * 6_000));
  assert.equal(new Set(said).size, 24);
  assert.equal(thinkingWord("r", 5_999), said[0]);
  assert.equal(thinkingWord("r", -50), said[0], "clocks may differ a little");
  assert.ok(new Set(["a", "b", "c", "d"].map((id) => thinkingWord(id, 0))).size > 1);
});
