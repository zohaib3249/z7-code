import { test } from "node:test";
import assert from "node:assert/strict";
import { jobText, loopOf, loopProblem } from "../../../shared/commands.ts";

test("/loop reads its time in the usual ways, and a task that only begins with a number is none", () => {
  assert.deepEqual(loopOf("/loop 10m check the deploy"), { minutes: 10, task: "check the deploy" });
  assert.deepEqual(loopOf(" /loop every 2 hours look\nand tell me"), { minutes: 120, task: "look\nand tell me" });
  assert.deepEqual(loopOf("/loop fix the tests"), { minutes: null, task: "fix the tests" });
  assert.deepEqual(loopOf("/loop 3 modules need tests"), { minutes: null, task: "3 modules need tests" });
  for (const text of ["loop 10m x", "/looping", "see /loop 10m x"]) assert.equal(loopOf(text), null, text);
});

test("what can't be repeated is said before it is sent", () => {
  assert.match(loopProblem(loopOf("/loop"))!, /Write after/);
  assert.match(loopProblem(loopOf("/loop 10m"))!, /Write after/);
  assert.match(loopProblem(loopOf("/loop 30s x"))!, /every 5 minutes/);
  assert.match(loopProblem(loopOf("/loop 48h x"))!, /24 hours/);
  assert.equal(loopProblem(loopOf("/loop 5m x")), null);
  assert.equal(loopProblem(null), null);
});

test("the agent hears what a command means; a skill of that name comes first, and a path is none", () => {
  assert.match(jobText("/review the login", {}), /^The user picked \/review\..*Change nothing/);
  assert.match(jobText("/loop 10m x", {}), /every 10 minutes/);
  assert.match(jobText("/loop until it is green", {}), /in rounds/);
  assert.equal(jobText("/review", { review: "open it" }), "");
  for (const text of ["/test/run.sh fails", "please /review", "/unknown", "hello"]) assert.equal(jobText(text, {}), "", text);
});
