import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, filled, filledText, holds, type Scope } from "./expr.ts";

const at = (ok: boolean, more: Scope["contexts"] = {}): Scope => ({
  contexts: { github: { ref: "refs/heads/main", event_name: "push" }, matrix: { n: 2, os: "ubuntu-latest" }, needs: { a: { result: "success" }, b: { result: "failure" } }, env: { "MY-NAME": "x" }, list: [{ n: 1 }, { n: 2 }], ...more },
  functions: { success: () => ok, failure: () => !ok, always: () => true, cancelled: () => false },
});
const v = (text: string) => evaluate(text, at(true));

test("values, names and what is behind them", () => {
  assert.deepEqual(["1", "-2.5", "'it''s'", "true", "null", "github.ref", "GITHUB.REF", "github['ref']", "env.MY-NAME", "matrix.n", "github.nothing.at.all", "list[1].n"].map(v), [1, -2.5, "it's", true, null, "refs/heads/main", "refs/heads/main", "refs/heads/main", "x", 2, null, 2]);
  assert.deepEqual(v("list.*.n"), [1, 2]);
  assert.deepEqual(v("needs.*.result"), ["success", "failure"]);
});

test("comparing follows GitHub: capitals don't count, text and numbers meet as numbers", () => {
  for (const yes of ["'A' == 'a'", "1 == '1'", "'' == 0", "null == 0", "2 > 1", "'b' > 'a'", "2 >= 2", "1 != 2", "!false", "!(1 == 2)", "true && !false", "contains(needs.*.result, 'failure')", "contains('Hello', 'ell')", "startsWith(github.ref, 'refs/heads/')", "endsWith('a.ts', '.TS')"]) assert.equal(v(yes), true, yes);
  for (const no of ["'a' == 'b'", "'x' == 0", "'x' > 0", "1 > 2"]) assert.equal(v(no), false, no);
  assert.equal(v("github.event_name == 'push' && 'yes' || 'no'"), "yes");
  assert.equal(v("github.event_name == 'x' && 'yes' || 'no'"), "no");
});

test("functions", () => {
  assert.equal(v("format('{0} and {1} {{x}}', 'a', 2)"), "a and 2 {x}");
  assert.equal(v("join(needs.*.result, ', ')"), "success, failure");
  assert.deepEqual(v("fromJSON('[1, \"b\"]')"), [1, "b"]);
  assert.equal(v("fromJSON(toJSON(matrix)).n"), 2);
});

test("in a text: whole keeps its kind, else it is put in, quotes may have brackets", () => {
  const s = at(true);
  assert.deepEqual(filled("${{ fromJSON('[1]') }}", s), [1]);
  assert.equal(filledText("v${{ matrix.n }}-${{ matrix.os }}", s), "v2-ubuntu-latest");
  assert.equal(filledText("${{ format('{0}}}', 'a') }}!", s), "a}!");
  assert.deepEqual(filled({ a: ["${{ matrix.n }}"], b: null }, s), { a: [2], b: null });
});

test("if: only while things go well, unless it asks itself", () => {
  assert.deepEqual([holds(undefined, at(true)), holds(undefined, at(false))], [true, false]);
  assert.deepEqual([holds("matrix.n == 2", at(true)), holds("matrix.n == 2", at(false)), holds("${{ matrix.n == 3 }}", at(true))], [true, false, false]);
  assert.deepEqual([holds("always()", at(false)), holds("failure() && matrix.n == 2", at(false)), holds("failure()", at(true)), holds(false, at(true))], [true, true, false, false]);
  assert.equal(holds("always() && ${{ matrix.n == 3 }}", at(true)), false);
});

test("what can't be read says so", () => {
  for (const bad of ["a ==", "(1", "nope()", "a b", "#"]) assert.throws(() => v(bad), /can’t be read|too early|no function|missing/, bad);
});
