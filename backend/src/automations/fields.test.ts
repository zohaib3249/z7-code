import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ask } from "../jobs/jobs.ts";
import { fromSentence, readFields } from "./fields.ts";
import { nextTime } from "./when.ts";

const known = { agents: [{ name: "coder", description: "Writes code" }], repos: [{ host: "github.com", owner: "acme", name: "shop" }] };
const says = (raw: Record<string, unknown>) => fromSentence((async () => raw) as Ask, "x", known);

test("a sentence becomes when, what and where; what can't be done is said and nothing else", async () => {
  const monday = await says({ possible: true, said: "Every Monday at 9.", title: "Every Monday", what: "Update packages", start: "time", days: [1], agent: "coder", repo: "acme/shop", opensPull: true });
  assert.deepEqual(monday.fields, { title: "Every Monday", what: "Update packages", agent: "coder", repo: known.repos[0], stop: "push", trigger: { kind: "time", days: [1], at: "09:00" }, opensPull: true });
  const remind = await says({ possible: true, said: "", title: "Waits", what: "Ask again", start: "waiting", waitDays: 3, agent: "" });
  assert.deepEqual([remind.fields!.agent, remind.fields!.trigger], [null, { kind: "waiting", days: 3 }]);
  assert.deepEqual(await says({ possible: false, said: "It never merges." }), { fields: null, said: "It never merges." });
  const half = await says({ possible: true, said: "", title: "Label", what: "Do", start: "label", agent: "coder" });
  assert.equal(half.fields, null);
  assert.match(half.said, /which label/);
  assert.equal((await says({ possible: true, title: "a", what: "b", start: "ticket", agent: "invented", repo: "evil/repo" })).fields!.agent, "coder");
});

test("wrong fields are refused in plain words", () => {
  const ok = { title: "a", what: "b", agent: null, repo: null, stop: "push", trigger: { kind: "ticket" }, opensPull: false };
  assert.ok(readFields(ok, []));
  for (const [patch, words] of [[{ title: "" }, /name/], [{ what: " " }, /what it should do/], [{ agent: "x" }, /not there/], [{ stop: "never" }, /stop/], [{ repo: { host: "h", owner: "-x", name: "n" } }, /repo/], [{ trigger: { kind: "time", days: [], at: "09:00" } }, /day/], [{ trigger: { kind: "time", days: [1], at: "25:00" } }, /09:00/], [{ trigger: { kind: "waiting", days: 0 } }, /1 to 60/], [{ trigger: { kind: "x" } }, /start/]] as const) assert.throws(() => readFields({ ...ok, ...patch }, []), words);
});

test("the next time is after now, also over the end of a month", () => {
  const at = (days: number[], from: Date) => nextTime({ kind: "time", days, at: "09:00" }, from);
  const tue = new Date(2026, 11, 29, 9, 0);
  assert.deepEqual(at([2], tue), new Date(2027, 0, 5, 9, 0));
  assert.deepEqual(at([2, 3], tue), new Date(2026, 11, 30, 9, 0));
  assert.deepEqual(at([2], new Date(2026, 11, 29, 8, 59)), tue);
});
