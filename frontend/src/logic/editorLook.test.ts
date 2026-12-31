import { test } from "node:test";
import assert from "node:assert/strict";
import { readEditorLook, SIZES, USUAL } from "./editorLook.ts";
import { fileKind } from "./fileKind.ts";

test("what was picked for the editor comes back, and nonsense counts as nothing picked", () => {
  assert.deepEqual(readEditorLook(null), USUAL);
  assert.deepEqual(readEditorLook("{oops"), USUAL);
  assert.deepEqual(readEditorLook('"text"'), USUAL);
  assert.deepEqual(readEditorLook('{"size":15,"minimap":false,"wrap":true,"heads":false}'), { size: 15, minimap: false, wrap: true, heads: false, icons: "colour", saveFix: false, saveFormat: false });
  assert.equal(readEditorLook('{"icons":"plain"}').icons, "plain");
  assert.equal(readEditorLook('{"saveFormat":true,"saveFix":"yes"}').saveFormat, true);
  assert.equal(readEditorLook('{"saveFormat":true,"saveFix":"yes"}').saveFix, false);
  assert.equal(readEditorLook('{"size":900}').size, SIZES.max);
  assert.equal(readEditorLook('{"wrap":"yes"}').wrap, null);
});

test("the kind of a file is told by its name, its ending, or not at all", () => {
  assert.deepEqual(fileKind("src/a.test.ts"), { sign: "TS" });
  assert.deepEqual(fileKind("a/Dockerfile"), { icon: "gear" });
  assert.deepEqual(fileKind("package-lock.json"), { icon: "lock" });
  assert.deepEqual(fileKind(".gitignore"), { icon: "gear" });
  assert.deepEqual(fileKind("LICENSE"), { icon: "file" });
});
