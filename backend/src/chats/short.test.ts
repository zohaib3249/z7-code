// A chat is opened without the long answers of its tools; they come when a step is opened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shortStep } from "./short.ts";
import type { Item, ToolPayload } from "./types.ts";

const step = (tool: string, output: string | null, input: Record<string, unknown> = {}, status = "completed") => ({ id: "a", type: tool === "Bash" ? "command" : "tool_call", status, text: null, payload: { tool, input, output, truncated: false } }) as unknown as Item;
const long = "x".repeat(5000);

test("long answers are cut and marked, and what is kept is not changed", () => {
  const whole = step("Read", long);
  const p = shortStep(whole).payload as ToolPayload;
  assert.deepEqual([p.output!.length, p.more], [300, true]);
  assert.equal((whole.payload as ToolPayload).output!.length, 5000);
  assert.equal((shortStep(step("Bash", long, { command: "git log" })).payload as ToolPayload).more, true);
});

test("of a command that was cut, what all of it said about the tests goes along", () => {
  const p = shortStep(step("Bash", `${long}\n12 passed`, { command: "pnpm test" })).payload as ToolPayload;
  assert.deepEqual([p.output!.length, p.said], [300, "passed"]);
  assert.equal((shortStep(step("Bash", long, { command: "git log" })).payload as ToolPayload).said, null);
});

test("what was written into a file is cut too; the command, which stands there twice, goes along once", () => {
  const whole = { ...step("Write", "ok", { file_path: "/a.ts", content: long }), type: "file_change", text: "Wrote a.ts" } as Item;
  const { payload, text } = shortStep(whole);
  assert.deepEqual([(payload as ToolPayload).input, (payload as ToolPayload).more, (payload as ToolPayload).output, text], [{ file_path: "/a.ts", content: "x".repeat(300) }, true, "ok", "Wrote a.ts"]);
  const command = shortStep({ ...step("Bash", "ok", { command: "ls" }), text: "ls" } as Item);
  assert.deepEqual([command.text, (command.payload as ToolPayload).more], [null, undefined]);
});

test("what the page has to read itself stays whole: other tools, short and unfinished ones", () => {
  for (const s of [step("mcp__user__code_map", long), step("Read", "short"), step("Read", null), step("Read", long, {}, "running")]) assert.equal(shortStep(s), s);
});
