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

test("a change in one chat leaves the answers about others as they are", () => {
  const a = new Answers();
  const keep = (key: string, chat: string | null) => a.keep(key, key, ["files"], a.mark(["files"], chat), chat);
  const fresh = () => ["a", "b", "all"].filter((k) => a.get(k, false) !== undefined);
  keep("a", "a");
  keep("b", "b");
  keep("all", null);
  const [mark, other] = [a.mark(["files"], "a"), a.mark(["files"], "b")];
  a.changed("files", ["a"]);
  assert.deepEqual(fresh(), ["b"]);
  a.keep("a", 1, ["files"], mark, "a");
  a.keep("b", 1, ["files"], other, "b");
  assert.deepEqual(fresh(), ["b"], "asked before the change");
  keep("a", "a");
  keep("all", null);
  a.changed("files");
  assert.deepEqual(fresh(), []);
});
