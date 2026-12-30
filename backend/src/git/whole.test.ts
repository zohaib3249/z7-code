import assert from "node:assert/strict";
import { test } from "node:test";
import { opsOf, shownLines } from "./lines.ts";
import { linesOf } from "./snapshots.ts";
import { withAllLines } from "./whole.ts";

const before = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
const PATCH = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -7,7 +7,6 @@
 line 7
 line 8
 line 9
-line 10
 line 11
 line 12
 line 13
@@ -37,6 +36,8 @@
 line 37
 line 38
 line 39
+new a
+new b
 line 40
 line 41
 line 42
`;
const after = [...before.slice(0, 9), ...before.slice(10, 39), "new a", "new b", ...before.slice(39)];

test("the lines between the changes come from the new file, with the numbers of both sides", () => {
  const whole = withAllLines(linesOf(PATCH), `${after.join("\n")}\n`);
  assert.ok(whole.state === "lines");
  assert.deepEqual(whole.lines.filter((l) => l.kind !== "add").map((l) => l.text), before);
  assert.deepEqual(whole.lines.filter((l) => l.kind !== "del").map((l) => l.text), after);
  for (const l of whole.lines) {
    if (l.old !== null) assert.equal(before[l.old - 1], l.text);
    if (l.now !== null) assert.equal(after[l.now - 1], l.text);
  }
});

test("line ends of Windows make no difference, and a last line without an end counts", () => {
  const whole = withAllLines(linesOf(PATCH.replaceAll(/(\w)\n/g, "$1\r\n").replaceAll("@@\r", "@@")), after.join("\r\n"));
  assert.ok(whole.state === "lines" && whole.lines.length === 62);
});

test("a deleted file has nothing between and nothing behind", () => {
  const patch = "diff --git a/a b/a\n--- a/a\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n";
  const whole = withAllLines(linesOf(patch), "");
  assert.ok(whole.state === "lines" && whole.lines.length === 2);
});

test("a text that does not fit, or is far too long, says so instead of showing something wrong", () => {
  assert.throws(() => withAllLines(linesOf(PATCH), before.join("\n")), /could not be put together/);
  assert.throws(() => withAllLines(linesOf(PATCH), `${after.join("\n")}\n${"x\n".repeat(20_000)}`), /20,\d+ lines, too many.*open the file in Code/);
});

test("the review shows the same lines with the same numbers for picking, only more of them", () => {
  const ops = opsOf(`@@ -1,60 +1,61 @@\n${[...before.slice(0, 9).map((l) => ` ${l}`), "-line 10", ...before.slice(10, 39).map((l) => ` ${l}`), "+new a", "+new b", ...before.slice(39).map((l) => ` ${l}`)].join("\n")}\n`)!;
  const [some, all] = [shownLines(ops), shownLines(ops, true)];
  assert.deepEqual([all.lines.length, all.more, all.blocks, some.blocks], [62, 0, 2, 2]);
  assert.deepEqual(some.lines.filter((l) => l.kind !== "gap"), all.lines.filter((l) => some.lines.some((s) => s.at === l.at)));
});
