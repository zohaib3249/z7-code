import { test } from "node:test";
import assert from "node:assert/strict";
import type { Checkpoint, Item, Run } from "../../../shared/protocol.ts";
import { planOnly } from "../../../shared/plan.ts";
import { draftOf, planOfDraft, readDraft } from "./planDraft.ts";
import { timeline } from "./timeline.ts";

const run = (id: string, mode: Run["mode"]) => ({ id, mode, status: "completed", source: "user" }) as Run;
const item = (id: string, runId: string, type: Item["type"], payload: unknown = {}) => ({ id, runId, type, payload, nativeId: null, parentItemId: null, status: "completed", text: id }) as Item;
const plan = (version: number, state: string, by = "claude") => ({ version, state, by, title: `v${version}`, summary: "", steps: [{ title: "a", details: "", files: [] }], risk: null });

test("a plan is one line in the chat; once coding goes on, it is folded with what came of it", () => {
  const items = [item("Add CSV", "1", "user_message"), item("p1", "1", "proposed_plan", plan(1, "replaced")), item("p2", "1", "proposed_plan", plan(2, "open", "you"))];
  assert.deepEqual(
    timeline(items, [run("1", "plan")]).map((r) => (r.kind === "plan" ? `${r.plan.by} ${r.plan.version}` : r.kind)),
    ["user", "claude 1", "you 2"],
  );
  const after = (state: string) => timeline([...items.slice(0, 2), item("p2", "1", "proposed_plan", plan(2, state)), item("Start", "2", "user_message")], [run("1", "plan"), run("2", "auto")]).map((r) => (r.kind === "part" ? `${r.mode}: ${r.about}` : r.kind));
  assert.deepEqual([after("started"), after("refused")], [["user", "plan: Approved, 1 step", "user"], ["user", "plan: Not used, 1 step", "user"]]);
});

test("a plan goes through the form and back without a change; what was kept from an old form opens", () => {
  const plan = planOnly({
    title: "CSV",
    summary: "Why",
    where: "In the report page",
    decided: ["Semicolon"],
    repos: [{ repo: "web", uses: "GET /report", state: "works", why: "the answer stays" }],
    before: [{ text: "The page asks for rows", at: "src/report.ts:12" }],
    after: [{ text: "The page asks for rows (all of them)", at: null }, { text: "It is saved", at: "src/csv.ts" }],
    steps: [{ title: "Write it", repo: "web", who: "coder", follows: "add-export", context: "Like toJson in src/json.ts:3", details: "First this", done: "npm test passes", files: [{ path: "src/csv.ts", how: "new", changes: [{ part: "toCsv(rows: Row[])", what: "makes the text: one line each", code: "if (a) {\n    b();\n}" }, { part: "", what: "takes out the old import", code: "" }] }] }],
    tests: [{ title: "Quotes", kind: "edge", setup: "A name with ;", action: "toCsv", expect: "\"a;b\"", file: "src/csv.test.ts" }],
    command: "npm test",
    risks: ["Big files"],
  });
  assert.deepEqual(planOfDraft(draftOf({ ...plan, itemId: "i" })), plan);
  const old = readDraft(JSON.stringify({ itemId: "i", title: "T", summary: "S", risk: "R", steps: [{ id: "1", title: "a", details: "d", files: "x.ts\ny.ts, new" }] }))!;
  assert.deepEqual([old.itemId, old.risks, planOfDraft(old).steps[0]!.files.map((f) => `${f.path} ${f.how}`)], ["i", "R", ["x.ts changed", "y.ts new"]]);
  assert.equal(readDraft(null), null);
});
