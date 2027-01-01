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
  const run = (id: string, source: string, ordinal: number) => ({ id, source, ordinal, status: "completed", mode: "auto" });
  const item = (id: string, runId: string, type: string, text: string | null, payload: unknown = null, position = 0) => ({ id, runId, type, status: "completed", text, payload, parentItemId: null, nativeId: null, createdAt: "", position });
  const auto = { who: "Tester", stage: "test", bad: true };
  const rows = timeline(
    [item("1", "a", "user_message", "Add it", null, 1_000_000), item("2", "a", "tool_call", null, { tool: "mcp__user__report", input: {}, output: "" }, 1_000_001), item("3", "a", "notice", "2 failed", { auto }, 1_000_002), item("4", "b", "user_message", "Go on", null, 2_000_000), item("6", "b", "user_message", "Use Codex helpers", null, 2_000_001), item("5", "b", "notice", "Done.", { auto: { ...auto, bad: false, end: { pull: 4, changed: true } } }, 2_000_002)] as never,
    [run("a", "user", 1), run("b", "auto", 2)] as never,
  );
  // The app's own "Go on" is hidden; what the user wrote while that run worked is not.
  assert.deepEqual(rows.map((r) => (r.kind === "user" ? `user ${r.item.id}` : r.kind)), ["user 1", "auto", "user 6", "auto"]);
});
