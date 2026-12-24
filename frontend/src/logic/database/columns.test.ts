import assert from "node:assert/strict";
import { test } from "node:test";
import type { DbCell } from "../../../../shared/database.ts";
import { arrange, AS_IS, hide, keysOf, move, pin, project, sorted } from "./columns.ts";
import { alsoMark, boxesOf, copied, hits, sumsOf, type Marked } from "./grid.ts";

const names = ["id", "name", "at", "id"].map((name) => ({ name, type: "text", numeric: false }));
const keys = keysOf(names);
const seen = (l: typeof AS_IS, of = keys) => arrange(of, l).cols.map((c) => of[c]);

test("columns: moved, pinned and hidden, and a new one finds its place", () => {
  assert.deepEqual(keys, ["id", "name", "at", "id\n2"]);
  const moved = move(keys, AS_IS, 2, 0);
  assert.deepEqual(seen(moved), ["at", "id", "name", "id\n2"]);
  assert.deepEqual(arrange(keys, pin(moved, "name")), { cols: [1, 2, 0, 3], pinned: 1 });
  assert.deepEqual(seen(hide(keys, moved, "id")!), ["at", "name", "id\n2"]);
  assert.deepEqual(seen(moved, ["id", "more", "name", "at"]), ["at", "id", "more", "name"]);
  // Out of the pinned ones, and in between them.
  const pinned = pin(pin(AS_IS, "id"), "name");
  assert.deepEqual([move(keys, pinned, 0, 3).pinned, move(keys, pinned, 2, 0).pinned], [["name"], ["id", "name", "at"]]);
  assert.equal(hide(["a"], AS_IS, "a"), null);
  assert.deepEqual(project({ columns: names, rows: [["1", "a", null, "2"]] }, [3, 1]).rows, [["2", "a"]]);
});
test("rows that were read: numbers as numbers, NULL last, only some", () => {
  const result = { columns: [{ name: "n", type: "int", numeric: true }], rows: [["10"], [null], ["9"], ["-1"], ["9"]] as DbCell[][] };
  assert.deepEqual(sorted(result, { col: 0, down: false }, []), [3, 2, 4, 0, 1]);
  assert.deepEqual(sorted(result, { col: 0, down: true }, []), [0, 2, 4, 3, 1]);
  assert.deepEqual(sorted(result, null, [{ col: 0, value: "9", not: false }]), [2, 4]);
  assert.deepEqual(sorted(result, null, [{ col: 0, value: null, not: true }]), [0, 2, 3, 4]);
});

const result = { columns: [{ name: "id", type: "int", numeric: true }, { name: "a|b", type: "text", numeric: false }], rows: [["1", "x"], ["2", "y\nz"], ["3", null], ["3", "it's"]] as DbCell[][] };
const pg = { kind: "postgres" as const, table: "t" };
test("several places can be marked, and pressed again they are let go", () => {
  let m: Marked = { from: { row: 0, col: 0 }, to: { row: 0, col: 1 } };
  m = alsoMark(m, { row: 2, col: 0 }, { row: 2, col: 1 });
  assert.equal(copied(result, boxesOf(m), "tab", pg).text, "1\tx\n3\t");
  assert.equal(sumsOf(result, boxesOf(m))!.sum, 4);
  m = alsoMark(m, { row: 2, col: 0 }, { row: 2, col: 1 });
  assert.deepEqual(boxesOf(m), [{ top: 0, bottom: 0, left: 0, right: 1 }]);
  // What lies between marked cells is not copied.
  const corner = alsoMark({ from: { row: 0, col: 0 }, to: { row: 0, col: 0 } }, { row: 1, col: 1 }, { row: 1, col: 1 });
  assert.equal(copied(result, boxesOf(corner), "tab", pg).text, '1\t\n\t"y\nz"');
  assert.deepEqual(JSON.parse(copied(result, boxesOf(corner), "json", pg).text), [{ id: 1 }, { "a|b": "y\nz" }]);
});
test("a cell in two marked places counts once", () => {
  const all = { top: 0, bottom: 3, left: 0, right: 0 };
  assert.deepEqual(sumsOf(result, [all, { ...all, right: 1, bottom: 1 }]), { cells: 6, numbers: 4, sum: 9, least: 1, most: 3 });
});
test("copy: with names, as Markdown and as a list for IN", () => {
  const all = { top: 0, bottom: 3, left: 0, right: 1 };
  assert.equal(copied(result, { ...all, bottom: 0 }, "head", pg).text, "id\ta|b\n1\tx");
  assert.equal(copied(result, { ...all, bottom: 1 }, "markdown", pg).text, "| id | a\\|b |\n| ---: | --- |\n| 1 | x |\n| 2 | y<br>z |");
  assert.equal(copied(result, { ...all, right: 0 }, "in", pg).text, "(1, 2, 3)");
  assert.equal(copied(result, { ...all, left: 1 }, "in", pg).text, "('x', 'y\nz', 'it''s')");
});
test("search in the rows", () => {
  assert.deepEqual(hits(result, "X"), [{ row: 0, col: 1 }]);
  assert.deepEqual(hits(result, "null"), [{ row: 2, col: 1 }]);
  assert.deepEqual(hits(result, " "), []);
});
