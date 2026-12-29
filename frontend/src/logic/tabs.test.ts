import assert from "node:assert/strict";
import { test } from "node:test";
import { type InChat, openTab, shownWords, sideTabs } from "./tabs.ts";

test("tabs of one word: as many as fit, the open one always", () => {
  const words = ["Checklist", "Agents", "Plan", "Changes", "Pull request"].map((text) => ({ id: text, text }));
  const at = (open: string, width: number) => shownWords(words, open, width).shown.map((t) => t.id).join();
  assert.equal(at("Plan", 500), "Checklist,Agents,Plan,Changes,Pull request");
  assert.equal(at("Checklist", 260), "Checklist,Agents,Plan");
  assert.equal(at("Pull request", 260), "Checklist,Pull request");
  assert.equal(at("Plan", 10), "Plan");
});

const NOTHING: InChat = { plain: false, parts: false, noGit: false, page: false, flows: false, filled: {}, opened: [], asked: null };
const tabs = (chat: Partial<InChat>) => sideTabs({ ...NOTHING, ...chat }).tabs.map((t) => t.id + (t.closes ? " x" : "")).join();
const more = (chat: Partial<InChat>) => sideTabs({ ...NOTHING, ...chat }).more.join();

test("beside a chat stands only what has something in it, the rest is behind the plus", () => {
  assert.equal(tabs({}), "changes,map");
  assert.equal(more({}), "checklist,agents,resources,plan,decisions,preview,pull,artifacts");
  assert.equal(tabs({ page: true, filled: { agents: true, plan: true, steps: true } }), "steps,agents,plan,changes,map,preview");
  assert.equal(tabs({ plain: true }), "");
  assert.equal(more({ plain: true }), "checklist,agents,resources,plan,decisions,artifacts");
  assert.equal(tabs({ plain: true, parts: true, filled: { agents: true, pull: true } }), "agents,changes,map,pull");
  assert.ok(!more({ noGit: true }).includes("pull"));
  assert.equal(tabs({ flows: true }), "changes,map,workflows", "as soon as the repo has some");
});

test("one that was opened by hand or by its address is there and can be closed, until it has something", () => {
  assert.equal(tabs({ opened: ["plan"], asked: "artifacts" }), "plan x,changes,map,artifacts x");
  assert.equal(tabs({ opened: ["plan"], filled: { plan: true } }), "plan,changes,map");
  assert.equal(tabs({ asked: "steps" }), "changes,map", "without steps there is nothing to open");
  assert.equal(tabs({ plain: true, asked: "pull", opened: ["changes"] }), "", "not without a repo");
});

test("what comes later does not take the place of what is looked at", () => {
  const open = (chat: Partial<InChat>, was: InChat["asked"] = null, first: NonNullable<InChat["asked"]> = "changes") => openTab({ tabs: sideTabs({ ...NOTHING, ...chat }).tabs, filled: chat.filled ?? {}, asked: chat.asked ?? null, was, first });
  assert.equal(open({ filled: { plan: true, changes: true } }, null, "plan"), "plan");
  assert.equal(open({ filled: { plan: true, changes: true } }, "changes", "plan"), "changes");
  assert.equal(open({ filled: { plan: true } }, "changes", "plan"), "plan", "an empty one gives way");
  assert.equal(open({ filled: { plan: true }, asked: "decisions" }), "decisions");
  assert.equal(open({ filled: { resources: true, artifacts: true } }), "artifacts");
  assert.deepEqual([open({}), open({ plain: true }), open({ plain: true, opened: ["agents"] })], ["changes", null, "agents"]);
});
