import { test } from "node:test";
import assert from "node:assert/strict";
import { Answers } from "./answers.ts";

test("an answer is as good as new until something it is about changes", () => {
  const a = new Answers();
  a.keep("rules", 1, ["rules", "settings"], a.mark(["rules", "settings"]));
  a.changed("files");
  assert.equal(a.get("rules", false), 1);
  a.changed("settings");
  assert.deepEqual([a.get("rules", false), a.get("rules", true)], [undefined, 1]);
});

test("what changed while the answer was on its way, a lost connection, and one that is about nothing", () => {
  const a = new Answers();
  const mark = a.mark(["rules"]);
  a.changed("rules");
  a.keep("rules", 1, ["rules"], mark);
  assert.equal(a.get("rules", false), undefined);
  a.keep("rules", 2, ["rules"], a.mark(["rules"]));
  assert.equal(a.get("rules", false), 2);
  a.changed(null);
  assert.equal(a.get("rules", false), undefined);
  a.keep("file", 3, [], a.mark([]));
  assert.deepEqual([a.get("file", false), a.get("file", true)], [undefined, 3]);
});

test("only so many, the oldest goes first", () => {
  const a = new Answers(2);
  for (const k of ["a", "b", "c"]) a.keep(k, k, ["files"], a.mark(["files"]));
  assert.deepEqual([a.has("a"), a.has("b"), a.has("c")], [false, true, true]);
});
