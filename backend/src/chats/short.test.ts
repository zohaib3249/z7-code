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

test("what the page has to read itself stays whole: tests, other tools, short and unfinished ones", () => {
  for (const s of [step("Bash", long, { command: "pnpm test" }), step("Bash", long, { command: "npx tsc --noEmit" }), step("mcp__user__code_map", long), step("Read", "short"), step("Read", null), step("Read", long, {}, "running")]) assert.equal(shortStep(s), s);
});
