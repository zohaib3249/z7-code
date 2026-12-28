import { test } from "node:test";
import assert from "node:assert/strict";
import { type Box, linesOf, pathOf } from "./lines.ts";

const box = (id: string, x: number, y: number): Box => ({ id, x, y, w: 150, h: 60 });
// Three rows: a b c, d e f, g h i
const BOXES = ["abc", "def", "ghi"].flatMap((row, r) => [...row].map((id, c) => box(id, c * 200, r * 110)));
const inside = ([x, y]: [number, number], b: Box) => x > b.x + 0.5 && x < b.x + b.w - 0.5 && y > b.y + 0.5 && y < b.y + b.h - 0.5;

test("no line goes through a box, wherever it leads", () => {
  const links = [..."abcdefghi"].flatMap((from) => [..."abcdefghi"].filter((to) => to !== from).map((to) => ({ from, to })));
  const lines = linesOf(BOXES, links, 620, 560);
  assert.equal(lines.length, links.length);
  for (const { n, points, mark } of lines) {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      assert.ok(Math.abs(a[0] - b[0]) < 0.01 || Math.abs(a[1] - b[1]) < 0.01, "only straight down or across");
      for (let k = 0; k <= 60; k++) for (const x of BOXES) assert.ok(!inside([a[0] + ((b[0] - a[0]) * k) / 60, a[1] + ((b[1] - a[1]) * k) / 60], x), `${links[n]!.from} to ${links[n]!.to} through ${x.id}`);
    }
    for (const x of BOXES) assert.ok(!inside(mark, x));
  }
});

test("a line begins and ends at its boxes; numbers of a usual drawing don't lie on each other; what is not there has no line", () => {
  const lines = linesOf(BOXES, [{ from: "a", to: "d" }, { from: "a", to: "e" }, { from: "b", to: "e" }, { from: "e", to: "f" }, { from: "a", to: "h" }, { from: "a", to: "nobody" }, { from: "a", to: "a" }], 620, 560);
  assert.deepEqual(lines.map((l) => l.n), [0, 1, 2, 3, 4]);
  assert.equal(lines[0]!.points[0]![1], 60);
  assert.equal(lines[0]!.points.at(-1)![1], 110);
  assert.deepEqual(lines[3]!.points, [[350, 134], [400, 134]]);
  for (const a of lines) for (const b of lines) if (a !== b) assert.ok(Math.hypot(a.mark[0] - b.mark[0], a.mark[1] - b.mark[1]) >= 18, `${a.n} and ${b.n}`);
});

test("corners are round, also very short ones", () => {
  assert.equal(pathOf([[0, 0], [0, 20], [40, 20]]), "M0 0L0 12Q0 20 8 20L40 20");
  assert.doesNotMatch(pathOf([[0, 0], [0, 0], [4, 0]]), /NaN/);
});
