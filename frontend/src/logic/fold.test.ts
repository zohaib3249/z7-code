import assert from "node:assert/strict";
import { test } from "node:test";
import type { DiffLine } from "../../../shared/protocol.ts";
import { bothTexts, folded, gapAt, gapWords, sameRow } from "./fold.ts";

/** 100 lines, line 50 replaced by two. */
const whole: DiffLine[] = [];
for (let i = 1, now = 1; i <= 100; i++) {
  if (i !== 50) whole.push({ kind: "same", old: i, now: now++, text: `l${i}` });
  else whole.push({ kind: "del", old: 50, now: null, text: "old" }, { kind: "add", old: null, now: now++, text: "new 1" }, { kind: "add", old: null, now: now++, text: "new 2" });
}
const looks = (lines: readonly DiffLine[]) => lines.map((l) => (l.kind === "gap" ? "…" : l.text)).join(" ");

test("the changes with three lines around them, a gap before and behind", () => {
  const shown = folded(whole, []);
  assert.equal(looks(shown), "… l47 l48 l49 old new 1 new 2 l51 l52 l53 …");
  assert.deepEqual([gapAt(shown, 0, 101), gapAt(shown, shown.length - 1, 101), gapAt(shown, shown.length - 1, null)], [{ from: 1, to: 46 }, { from: 55, to: 101 }, null]);
  assert.equal(gapWords({ from: 1, to: 46 }), "46 lines not changed");
  assert.equal(gapWords({ from: 4, to: 4 }), "1 line not changed");
});

test("opened from both sides the gap gets smaller, then it is gone", () => {
  assert.equal(looks(folded(whole, [[1, 2], [45, 46]])).startsWith("l1 l2 … l45 l46 l47"), true);
  assert.deepEqual(gapAt(folded(whole, [[1, 2], [45, 46]]), 2, 101), { from: 3, to: 44 });
  assert.equal(folded(whole, [[1, 46]]).filter((l) => l.kind === "gap").length, 1);
  assert.deepEqual(folded(whole, [[1, 101]]), whole);
});

test("a marked line is found again after more is shown", () => {
  const [few, all] = [folded(whole, []), folded(whole, [[1, 101]])];
  assert.equal(all[sameRow(few, all, 4)]!.text, "old");
  assert.equal(sameRow(all, few, 0), -1);
  assert.equal(sameRow(few, all, 0), -1, "a gap is no line");
});

test("both texts", () => {
  const { before, after } = bothTexts(whole);
  assert.deepEqual([before.split("\n").length, after.split("\n").length, before.includes("old\n"), after.includes("old\n")], [101, 102, true, false]);
});
