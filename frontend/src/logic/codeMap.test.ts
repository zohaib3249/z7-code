import assert from "node:assert/strict";
import { test } from "node:test";
import { codeMapText } from "./codeMap.ts";

test("the line of a repo says what is there, or what happens", () => {
  const f = { path: "/r", title: "r", files: 1283, symbols: 1, at: new Date().toISOString(), reading: null, there: true };
  assert.match(codeMapText(f), /^1,283 files, 1 function, class or other part\. Last change today, /);
  assert.equal(codeMapText({ ...f, reading: { done: 40, total: 1200 } }), "Being read: 40 of 1,200 files");
  assert.match(codeMapText({ ...f, at: null }), /^Not read yet/);
  assert.equal(codeMapText({ ...f, files: 0 }), "No code in these languages.");
  assert.match(codeMapText({ ...f, there: false }), /not there right now/);
});
