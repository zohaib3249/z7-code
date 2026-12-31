import { test } from "node:test";
import assert from "node:assert/strict";
import { Changes, JOIN_MS } from "./changes.ts";

test("agents: told at once, then what comes close after it once more; the last change is always told", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const changes = new Changes();
  const told: string[] = [];
  changes.listen((what) => told.push(what));
  changes.tell("helpers");
  assert.deepEqual(told, ["helpers"]);
  for (let i = 0; i < 5; i++) changes.tell("helpers");
  changes.tell("files");
  changes.tell("files");
  assert.deepEqual(told, ["helpers", "files", "files"], "all else as it comes");
  t.mock.timers.tick(JOIN_MS);
  assert.equal(told.length, 4);
  changes.tell("helpers");
  assert.equal(told.length, 4, "the second one is followed by a pause too");
  t.mock.timers.tick(JOIN_MS);
  assert.equal(told.length, 5);
  t.mock.timers.tick(JOIN_MS);
  assert.equal(told.length, 5, "nothing new, nothing told");
  changes.tell("helpers");
  assert.equal(told.length, 6, "after a pause at once again");
});
