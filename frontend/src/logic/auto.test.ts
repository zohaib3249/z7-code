import { test } from "node:test";
import assert from "node:assert/strict";
import type { AutoRound } from "../../../shared/auto.ts";
import { filesText, nowText, roundTitle, stepTime, tookText } from "./auto.ts";
import { timeline } from "./timeline.ts";

const round = (patch: Partial<AutoRound> = {}): AutoRound => ({ id: "r", state: "running", why: null, waitsUntil: null, helpers: [], pull: null, ask: null, planReady: false, steps: (["plan", "code", "test", "review", "pull", "checks"] as const).map((stage, i) => ({ stage, state: i < 2 ? "done" : i === 2 ? "now" : "next", words: null, command: null, ms: i < 2 ? 40_000 : 0, since: null })), ...patch });

test("times, the step now and how it stands", () => {
  assert.deepEqual([400, 40_000, 125_000, 3_900_000].map(tookText), ["1 s", "40 s", "2 min", "1 h 5 min"]);
  const r = round();
  assert.deepEqual(r.steps.map((s) => stepTime(s, r)), ["40 s", "40 s", "Now", "", "", ""]);
  assert.equal(nowText(r), "Test and fix, step 3 of 6");
  assert.equal(nowText(round({ state: "paused" })), "Paused: Test and fix, step 3 of 6");
  assert.match(roundTitle(round({ waitsUntil: new Date().toISOString() })).about!, /A limit is reached\. It is over/);
  assert.deepEqual([filesText([]), filesText(["a/b.ts"]), filesText(["a/b.ts", "c.ts", "d.ts"])], ["", "b.ts", "b.ts and 2 more"]);
});

test("in the chat: a line for each step; our own messages and the reports are not shown", () => {
  const run = (id: string, source: string) => ({ id, source, status: "completed", mode: "auto" });
  const item = (id: string, runId: string, type: string, text: string | null, payload: unknown = null) => ({ id, runId, type, status: "completed", text, payload, parentItemId: null, nativeId: null, createdAt: "", position: 0 });
  const auto = { who: "Tester", stage: "test", bad: true };
  const rows = timeline(
    [item("1", "a", "user_message", "Add it"), item("2", "a", "tool_call", null, { tool: "mcp__user__report", input: {}, output: "" }), item("3", "a", "notice", "2 failed", { auto }), item("4", "b", "user_message", "Go on"), item("5", "b", "notice", "Done.", { auto: { ...auto, bad: false, end: { pull: 4, changed: true } } })] as never,
    [run("a", "user"), run("b", "auto")] as never,
  );
  assert.deepEqual(rows.map((r) => r.kind), ["user", "auto", "auto"]);
});
