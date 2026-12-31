import { test } from "node:test";
import assert from "node:assert/strict";
import { heldIn, renamed, wanted } from "./bring.ts";

const file = {} as File;
test("what the computer keeps for itself is left out", () => {
  const all = ["a.ts", "d/.DS_Store", "d/.git/config", "d/.gitignore", "Thumbs.db"].map((path) => ({ path, file }));
  assert.deepEqual(wanted(all).map((s) => s.path), ["a.ts", "d/.gitignore"]);
});
test("only the top name changes when it was taken", () => {
  const all = ["src/src/a.ts", "b.ts"].map((path) => ({ path, file }));
  assert.deepEqual(renamed(all, ["src", "b.ts"], ["src copy", "b.ts"]).map((s) => s.path), ["src copy/src/a.ts", "b.ts"]);
});
test("strange words in the clipboard are no copied file", () => {
  assert.equal(heldIn(""), null);
  assert.equal(heldIn('{"threadId":"t","paths":[1]}'), null);
  assert.deepEqual(heldIn('{"threadId":"t","paths":["a"]}'), { threadId: "t", paths: ["a"], cut: false });
});
