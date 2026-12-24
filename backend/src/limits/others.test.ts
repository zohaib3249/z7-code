import { test } from "node:test";
import assert from "node:assert/strict";
import { antigravityUsage, codexUsage, cursorUsage, grokUsage, openCodeUsage } from "../providers/others/usage.ts";
import { OtherLimits } from "./others.ts";

test("asked at most every two minutes, unless the user wants it now; an old number stays when it fails", async () => {
  let asked = 0;
  let now = 1_000_000;
  let fails = false;
  let told = 0;
  const limits = new OtherLimits(async () => {
    asked += 1;
    if (fails) throw new Error("no");
    return { windows: [{ id: "a", name: "Weekly limit", percent: asked, resetsAt: null }], problem: null };
  }, { tell: () => void told++ }, () => now);
  const settled = () => new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(limits.of("codex", "main"), { windows: [], problem: null, asking: true });
  await settled();
  assert.equal(limits.of("codex", "main").windows[0]!.percent, 1);
  assert.deepEqual([asked, told], [1, 1]);
  limits.of("codex", "main", true);
  await settled();
  now += 121_000;
  fails = true;
  const error = console.error;
  console.error = () => {};
  limits.of("codex", "main");
  await settled();
  console.error = error;
  const last = limits.of("codex", "main");
  assert.deepEqual([asked, last.windows[0]!.percent], [3, 2]);
  assert.match(last.problem!, /Press Refresh/);
});

test("Codex: a free plan counts by the month, a team limit is shown, an API key has none", () => {
  assert.deepEqual(codexUsage({ rateLimits: { planType: "free", primary: { usedPercent: 3 } } }).windows.map((w) => w.name), ["Monthly limit"]);
  assert.deepEqual(codexUsage({ rateLimitsByLimitId: { codex: { primary: { usedPercent: 3, windowDurationMins: 300 }, individualLimit: { remainingPercent: 75 } } }, rateLimits: { primary: { usedPercent: 99 } } }).windows.map((w) => [w.name, w.percent]), [["5-hour limit", 3], ["Monthly limit of your team", 25]]);
  assert.match(codexUsage({ rateLimits: null }).problem!, /API key/);
});

test("Antigravity: what is left becomes what is used; one that has not begun has no end", () => {
  const bucket = { id: "gemini-5h", window: "5h", remaining_fraction: 0.75, reset_time: "1970-01-01T00:00:00Z" };
  const said = antigravityUsage(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [bucket, { id: "w", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-30T10:00:00Z" }] }] } } }));
  assert.deepEqual(said!.windows, [
    { id: "gemini-5h", name: "5-hour limit, Gemini", percent: 25, resetsAt: null },
    { id: "w", name: "Weekly limit, Gemini", percent: 100, resetsAt: "2026-12-30T10:00:00.000Z" },
  ]);
  assert.equal(antigravityUsage("Please sign in"), null);
});

test("Grok: the percent of the plan and when it starts anew", () => {
  const said = grokUsage(JSON.stringify({ status: "ok", plan: "Pro+", period: "monthly", usedPercent: 83.35, resetsAt: "2026-12-26T08:29:00Z", payAsYouGo: { mode: "disabled" } }));
  assert.deepEqual(said!.windows, [{ id: "plan", name: "Monthly limit", percent: 83.35, resetsAt: "2026-12-26T08:29:00.000Z" }]);
  assert.equal(grokUsage("Error: not signed in"), null);
});

test("OpenCode: the Go plan and budgets in percent; without them it says why", () => {
  const meter = (percent: number) => ({ percent, limited: false, resetsAt: Date.parse("2026-12-30T10:00:00Z") });
  const said = openCodeUsage(JSON.stringify({ data: { workspace: { id: "o" }, go: { rolling: meter(5), weekly: meter(20), monthly: meter(40) }, budgets: [{ id: "b", limit: 50, spent: 10, resetsAt: 0 }] } }));
  assert.deepEqual(said!.windows.map((w) => [w.name, w.percent]), [["5-hour limit", 5], ["Weekly limit", 20], ["Monthly limit", 40], ["Budget of your workspace", 20]]);
  assert.match(openCodeUsage(JSON.stringify({ data: { budgets: [] } }))!.problem!, /no Go plan/);
  assert.match(openCodeUsage(JSON.stringify({ data: null }))!.problem!, /not signed in/);
  assert.equal(openCodeUsage("Server error"), null);
});

test("Cursor: read from its screen, also over the new year", () => {
  const screen = [" Usage • Pro+          Resets Jan 3", " Category        Current             Usage", " Included        83% used            ███", "   Auto          82% used            ███", "   API           100% used           ███", " On-Demand       Disabled            ———", " Esc to close"].join("\n");
  const said = cursorUsage(screen, Date.parse("2026-12-24T10:00:00Z"))!;
  assert.deepEqual(said.windows.map((w) => [w.name, w.percent]), [["Monthly limit", 83], ["Monthly limit, Auto", 82], ["Monthly limit, picked models", 100]]);
  assert.equal(said.windows[0]!.resetsAt, "2027-01-03T00:00:00.000Z");
  assert.match(cursorUsage("Usage details are not available for this plan in the CLI.")!.problem!, /no percent/);
  assert.equal(cursorUsage("Loading"), null);
});
