import { test } from "node:test";
import assert from "node:assert/strict";
import type { DoStep, DoView, Item, Run } from "../../../shared/protocol.ts";
import { doTitle, endText, yesText } from "./doing.ts";
import { timeline } from "./timeline.ts";

const step = (words: string, state: DoStep["state"] = "next"): DoStep => ({ words, yes: words.split(" ")[0]!, facts: [], careful: [], state, said: null, href: null });

test("the card says what happens, and after it how far it came", () => {
  const one = [step("Commit 2 files on main")];
  assert.equal(doTitle({ state: "asked", steps: one }), "Commit 2 files on main");
  assert.equal(yesText(one), "Commit");
  const two = [step("Accept 2 files", "done"), step("Commit 2 files", "failed"), step("Push", "skipped")];
  assert.equal(doTitle({ state: "failed", steps: two }), "1 of 3 done, then it stopped");
  assert.equal(endText({ state: "failed", note: null, steps: two }), "What is done stays done. The rest was not tried.");
  assert.equal(doTitle({ state: "failed", steps: [step("A", "failed"), step("B", "skipped")] }), "Nothing was done");
  assert.equal(yesText(two), "Do all 3");
  assert.match(endText({ state: "gone", note: "Claude asked for something else after this.", steps: one })!, /Nothing was done/);
});

test("it is a row of its own in the chat, and one from the chat before has no buttons", () => {
  const run = { id: "r1", source: "user", status: "completed", mode: "auto" } as unknown as Run;
  const view = { id: "do:1", threadId: "t1", state: "asked", steps: [step("Push")] } as unknown as DoView;
  const at = (threadId: string) => ({ id: "do:1", threadId, runId: "r1", type: "notice", status: "completed", text: "Push", payload: { doing: view }, parentItemId: null, nativeId: null }) as unknown as Item;
  const rows = (threadId: string) => timeline([at(threadId)], [run]).filter((r) => r.kind === "do" || r.kind === "note");
  assert.deepEqual(rows("t1"), [{ kind: "do", key: "do:1", view, here: true }]);
  assert.equal((rows("t2")[0] as { here: boolean }).here, false);
});
