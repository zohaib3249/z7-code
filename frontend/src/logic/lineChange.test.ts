import assert from "node:assert/strict";
import { test } from "node:test";
import { changeAt, changeFrom, type LineChange, type Put, undoOf } from "./lineChange.ts";

function put(now: string, { from, to, text }: Put): string {
  const at = ([line, column]: [number, number]) => now.split("\n").slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
  return now.slice(0, at(from)) + text + now.slice(at(to));
}
const undone = (now: string, c: Pick<LineChange, "kind" | "from" | "to">, old: string[]) => put(now, undoOf(c, old, now.split("\n")));

test("undo puts back exactly what stood there", () => {
  assert.equal(undone("a\nX\nY\nd\n", { kind: "changed", from: 2, to: 3 }, ["b", "c"]), "a\nb\nc\nd\n");
  assert.equal(undone("a\nnew\nb\n", { kind: "new", from: 2, to: 2 }, []), "a\nb\n");
  assert.equal(undone("a\nb\nnew", { kind: "new", from: 3, to: 3 }, []), "a\nb");
  assert.equal(undone("only", { kind: "new", from: 1, to: 1 }, []), "");
  assert.equal(undone("a\nd\n", { kind: "deleted", from: 1, to: 1 }, ["b", "c"]), "a\nb\nc\nd\n");
  assert.equal(undone("b\n", { kind: "deleted", from: 0, to: 0 }, ["a"]), "a\nb\n");
  assert.equal(undone("a", { kind: "deleted", from: 1, to: 1 }, ["b"]), "a\nb");
});

test("the change of a line, and the way to the next and the one before, around the ends", () => {
  const c = (from: number, to: number): LineChange => ({ kind: "changed", from, to, oldFrom: from, oldTo: to });
  const all = [c(3, 4), c(10, 10), c(20, 25)];
  assert.deepEqual([changeAt(all, 4), changeAt(all, 5), changeAt(all, 22)], [0, -1, 2]);
  assert.deepEqual([changeFrom(all, 1, 1), changeFrom(all, 3, 1), changeFrom(all, 25, 1), changeFrom(all, 3, -1), changeFrom(all, 10, -1), changeFrom([], 1, 1)], [0, 1, 0, 2, 0, -1]);
});
