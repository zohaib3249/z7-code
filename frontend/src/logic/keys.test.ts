import { test } from "node:test";
import assert from "node:assert/strict";
import { holderOf, keyProblem, keysFor, keyText, meaning, type Pressed, pressed, readKeys, SHORTCUTS, withKey, withUsual } from "./keys.ts";

const press = (key: string, code: string, ...holds: ("ctrl" | "shift" | "alt" | "meta")[]): Pressed => ({ key, code, ctrlKey: holds.includes("ctrl"), shiftKey: holds.includes("shift"), altKey: holds.includes("alt"), metaKey: holds.includes("meta") });
const by = (id: string) => SHORTCUTS.find((s) => s.id === id)!;

test("a key is known by what is on it, also with Option and Shift, and on another keyboard", () => {
  assert.equal(pressed(press("P", "KeyP", "shift", "meta")), "shift+cmd+p");
  assert.equal(pressed(press("Ω", "KeyZ", "alt")), "alt+z");
  assert.equal(pressed(press("Dead", "Backquote", "ctrl")), "ctrl+`");
  assert.equal(pressed(press("}", "BracketRight", "shift", "meta")), "shift+cmd+]");
  assert.equal(pressed(press("a", "KeyQ", "ctrl")), "ctrl+a", "French");
  assert.equal(pressed(press("з", "KeyP", "ctrl")), "ctrl+p", "Russian");
  assert.equal(pressed(press("ArrowUp", "ArrowUp", "alt")), "alt+up");
  assert.equal(pressed(press("Shift", "ShiftLeft", "shift")), "");
  assert.deepEqual([keyText("shift+cmd+p", true), keyText("ctrl+shift+p", false), keyText("alt+up", true), keyText("ctrl+f5", false), keyText("cmd+-", true)], ["⇧⌘P", "Ctrl+Shift+P", "⌥↑", "Ctrl+F5", "⌘−"]);
});

test("no two have the same usual key, each id is there once, and every key is written in the one order", () => {
  assert.equal(new Set(SHORTCUTS.map((s) => s.id)).size, SHORTCUTS.length);
  for (const mac of [true, false]) {
    const all = SHORTCUTS.flatMap((s) => (mac ? s.mac : s.other));
    assert.deepEqual(all.filter((k, i) => all.indexOf(k) !== i), [], mac ? "Mac" : "others");
    for (const k of all) {
      assert.match(k, /^(ctrl\+)?(shift\+)?(alt\+)?(cmd\+)?([a-z0-9]+|[^a-z0-9+])$/);
      assert.equal(keyProblem(k, mac), null, k);
      if (!mac) assert.ok(!k.includes("cmd"), k);
    }
  }
});

test("a new key is taken from who had it; the usual one can come back; what is unreadable is the same as nothing", () => {
  let own = withKey({}, "save.all", "cmd+p", true);
  assert.deepEqual(own, { "save.all": "cmd+p", open: null });
  assert.equal(holderOf("cmd+p", own, true)?.id, "save.all");
  assert.equal(meaning("shift+cmd+s", own, true), null, "free now");
  own = withUsual(own, "open", true);
  assert.deepEqual([keysFor(by("open"), own, true), keysFor(by("save.all"), own, true)], [["cmd+p"], []]);
  assert.deepEqual(withKey(withKey({}, "save", "cmd+u", true), "save", "cmd+s", true), {}, "as it was");
  // One of two: the other stays.
  assert.deepEqual(withKey({}, "save", "f1", true), { save: "f1", all: "shift+cmd+p" });
  assert.deepEqual([readKeys("{"), readKeys("[1]"), readKeys('{"save":"f9","nope":"f1","open":3,"list":null}')], [{}, {}, { save: "f9", list: null }]);
});

test("the editor keeps its own keys until one is changed; then the old one does nothing", () => {
  assert.equal(meaning("f2", {}, true), null, "the editor does it");
  const own = withKey({}, "editor.action.rename", "f9", true);
  assert.deepEqual([(meaning("f9", own, true) as { id: string }).id, meaning("f2", own, true)], ["editor.action.rename", "none"]);
  assert.equal((meaning("cmd+s", {}, true) as { id: string }).id, "save");
  assert.equal(meaning("q", {}, true), null);
});

test("keys for writing, copying and the computer itself are refused with a reason", () => {
  for (const k of ["a", "shift+a", "space"]) assert.match(keyProblem(k, true)!, /needed for writing/);
  assert.match(keyProblem("cmd+c", true)!, /copies/);
  assert.match(keyProblem("ctrl+v", false)!, /copies/);
  assert.match(keyProblem("cmd+q", true)!, /Mac uses/);
  assert.deepEqual([keyProblem("f7", true), keyProblem("alt+q", true), keyProblem("ctrl+c", true)], [null, null, null]);
});
