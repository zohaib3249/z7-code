import assert from "node:assert/strict";
import { test } from "node:test";
import { checklistHref, markText, moveTo } from "./checklist.ts";
import { PLAIN_TABS, readChatView } from "./route.ts";

test("a point moves by one place", () => {
  const all = ["a", "b", "c"].map((id) => ({ id }));
  assert.deepEqual([moveTo(all, 1, -1), moveTo(all, 0, 1), moveTo(all, 1, 1)], ["a", "c", null]);
});
test("the count in the left bar leads to the list, also where only one of both fits and without a repo", () => {
  const at = (width: number) => readChatView(checklistHref("t", width).split("?")[1] ?? "");
  assert.deepEqual([at(1400).tab, at(1400).view, at(390).view], ["checklist", "both", "side"]);
  assert.ok(PLAIN_TABS.includes("checklist"));
});
test("only what the user did says whether Claude saw it", () => {
  assert.deepEqual([markText({ mark: "new" }, false), markText({ mark: "seen" }, true), markText({ mark: null }, true)], ["Claude has not seen this yet", "Seen by Claude", null]);
  assert.equal(markText({ mark: "seen" }, true, "OpenCode"), "Seen by OpenCode");
});
