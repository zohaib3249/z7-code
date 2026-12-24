import { test } from "node:test";
import assert from "node:assert/strict";
import type { Later } from "../../../shared/later.ts";
import { formOf, saysWhen, soonChoices, startForm, whenOf } from "./later.ts";
import { timeline } from "./timeline.ts";

const now = new Date(2026, 11, 23, 15, 0);

test("the usual choices are ready to be planned, with an end", () => {
  assert.deepEqual(whenOf(startForm(true, now)), { repeat: { kind: "every", n: 30, unit: "minutes" }, until: { kind: "times", n: 10 } });
  assert.equal(saysWhen(whenOf(startForm(true, now))!, now), "Every 30 minutes, 10 times. First at 15:30.");
  assert.equal(saysWhen(whenOf(startForm(false, now))!, now), "Goes to this chat at 16:00.");
  assert.equal(saysWhen({ at: soonChoices(now)[2]!.at }, now), "Goes to this chat tomorrow at 09:00.");
  assert.equal(whenOf({ ...startForm(true, now), n: NaN }), null);
  assert.equal(whenOf({ ...startForm(true, now), unit: "weekdays", days: [] }), null);
});

test("what is planned comes back into the form as it was", () => {
  const row = { repeat: { kind: "weekdays", days: [1, 3], at: "08:15" }, until: { kind: "day", day: "2026-12-30" }, nextAt: null, state: "waiting" } as unknown as Later;
  const when = whenOf(formOf(row, now))!;
  assert.deepEqual(when, { repeat: row.repeat, until: row.until });
  assert.equal(saysWhen(when, now), "Every Monday and Wednesday at 08:15, until Wednesday 30 December.");
});

test("woken again and again with nothing new: one line; what was new stays in sight", () => {
  const answers = ["The deploy is at step 3.", "Nothing new.", "Nothing new: still step 3.", "nothing new", "It is through."];
  const at = "2026-12-23T14:00:00Z";
  const runs = answers.map((_, i) => ({ id: `r${i}`, status: "completed", source: "schedule", mode: "auto", requestedAt: at, completedAt: at }));
  const later = { id: "l1", by: "agent", repeat: { kind: "every", n: 5, unit: "minutes" }, of: 5, why: "the deploy" };
  const items = answers.flatMap((text, i) => [
    { id: `u${i}`, runId: `r${i}`, type: "user_message", status: "completed", text: "Look", payload: { later: { ...later, n: i + 1 } }, parentItemId: null, createdAt: at },
    { id: `a${i}`, runId: `r${i}`, type: "assistant_message", status: "completed", text, payload: null, parentItemId: null, createdAt: at },
  ]);
  const rows = timeline(items as never, runs as never);
  assert.deepEqual(rows.map((r) => r.kind), ["woken", "text", "used", "quiet", "woken", "text", "used"]);
  const [, , , quiet] = rows;
  assert.ok(quiet?.kind === "quiet" && quiet.count === 3 && quiet.rows.length === 9);
});
