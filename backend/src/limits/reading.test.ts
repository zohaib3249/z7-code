import { test } from "node:test";
import assert from "node:assert/strict";
import { readEvent, readUsage } from "./reading.ts";

test("an answer counts from 0 to 1 and in seconds, the question for the usage from 0 to 100 and as text: both become the same", () => {
  const at = Date.parse("2026-12-23T15:10:00Z");
  const [a] = readEvent({ status: "allowed", rateLimitType: "five_hour", utilization: 0.46, resetsAt: at / 1000 });
  const b = readUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 46, resets_at: "2026-12-23T15:10:00+00:00" }, seven_day: null } });
  assert.deepEqual(a, { id: "five_hour", name: "5-hour limit", percent: 46, resetsAt: "2026-12-23T15:10:00.000Z" });
  assert.deepEqual(b, { plan: true, windows: [a] });
});

test("refused is full, all windows in one message are read, and what is unknown is left out", () => {
  assert.equal(readEvent({ status: "rejected", rateLimitType: "seven_day", resetsAt: 1 })[0]!.percent, 100);
  assert.deepEqual(readEvent({ status: "rejected", resetsAt: 1 }), []);
  assert.deepEqual(readEvent({ status: "allowed", rateLimitType: "overage", utilization: 0.2 }), []);
  const all = readEvent({ status: "allowed", unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 100 }, seven_day: { utilization: 0.925, resetsAt: 200 }, other: { utilization: 1 } } } as never);
  assert.deepEqual(all.map((w) => [w.id, w.percent]), [["five_hour", 10], ["seven_day", 92.5]]);
});

test("limits of single models, an API key, and an answer of another shape", () => {
  const r = readUsage({ rate_limits_available: true, rate_limits: { seven_day_opus: { utilization: 3, resets_at: null }, model_scoped: [{ display_name: "Fable", utilization: 0, resets_at: "no date" }, null, { utilization: 4 }] } });
  assert.deepEqual(r, { plan: true, windows: [{ id: "seven_day_opus", name: "Weekly limit for Opus", percent: 3, resetsAt: null }, { id: "model:fable", name: "Weekly limit for Fable", percent: 0, resetsAt: null }] });
  assert.deepEqual(readUsage({ rate_limits_available: false, rate_limits: null }), { plan: false });
  for (const bad of [null, "x", {}, [], { rate_limits_available: true, rate_limits: null }, { rate_limits_available: true, rate_limits: { five_hour: { utilization: "46" } } }]) assert.equal(readUsage(bad), null, JSON.stringify(bad));
});
