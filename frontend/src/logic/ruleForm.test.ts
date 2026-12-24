import { test } from "node:test";
import assert from "node:assert/strict";
import { ruleDifferences, sameRule, triedText, whenText } from "./ruleForm.ts";

const f = { when: "always", files: [], about: null, text: "a\n" } as const;
test("what counts as a change of a rule file", () => {
  assert.equal(sameRule({ ...f, files: [] }, { ...f, files: ["x"], about: "y", text: "a" }), true, "what the picked moment doesn't use is no change");
  assert.deepEqual(ruleDifferences({ ...f, when: "files", files: ["a/**", " "] }, { ...f, files: [], text: "b" }), [
    { what: "When agents read it", mine: "When a/** changes", theirs: "Always read" },
    { what: "Rules", mine: "a", theirs: "b" },
  ]);
  assert.equal(whenText({ when: "needed", files: [], about: "reports" }), "When needed: reports");
});
test("what was tried is said as it was", () => {
  const b = { change: "x", line: "y" };
  assert.equal(triedText({ changes: 10, of: "ui", broken: [b, b] }), "I tried it on your last 10 UI changes. 2 of them break the rule:");
  assert.equal(triedText({ changes: 3, of: null, broken: [] }), "I tried it on your last 3 changes. All of them keep to the rule already.");
  assert.equal(triedText({ changes: 1, of: "tests", broken: [b] }), "I tried it on your last test change. It breaks the rule:");
});
