import { test } from "node:test";
import assert from "node:assert/strict";
import type { TextSearch } from "../../../shared/protocol.ts";
import { foundLines, marked, placeOf, toReplace } from "./found.ts";

const match = (line: number) => ({ line, column: 1, length: 1, before: "", match: "x", after: "" });
const found: TextSearch = { files: [{ path: "a", version: "1", matches: [match(1), match(2)] }, { path: "b", version: "2", matches: [match(1)] }, { path: "c", version: null, matches: [match(5)] }], count: 4, more: false, big: 0 };

test("the results as lines: folded files, and what was taken out is gone and not replaced", () => {
  const show = (folded: string[], left: string[]) => foundLines(found, new Set(folded), new Set(left)).map((l) => (l.kind === "file" ? `${l.key}(${l.count})` : `:${l.match.line}`));
  assert.deepEqual(show([], []), ["a(2)", ":1", ":2", "b(1)", ":1", "c(1)", ":5"]);
  assert.deepEqual(show(["a"], ["b", placeOf("a", 0)]), ["a(1)", "c(1)", ":5"]);
  assert.deepEqual(show([], [placeOf("b", 0)]).includes("b(1)"), false);
  assert.deepEqual(toReplace(found, new Set([placeOf("a", 0), "b"]), null), [{ path: "a", version: "1", skip: [0] }]);
  assert.deepEqual(toReplace(found, new Set(), placeOf("a", 1)), [{ path: "a", version: "1", skip: [0] }]);
  assert.deepEqual(toReplace(found, new Set(), "b"), [{ path: "b", version: "2", skip: [] }]);
});

test("the words that were looked for are marked in a line, as they are written there", () => {
  assert.deepEqual(marked("The Login of a log", "login log"), [{ text: "The ", hit: false }, { text: "Login", hit: true }, { text: " of a ", hit: false }, { text: "log", hit: true }]);
  assert.deepEqual(marked("a+b (c", "a+b (c"), [{ text: "a+b", hit: true }, { text: " ", hit: false }, { text: "(c", hit: true }]);
  assert.deepEqual(marked("abc", " "), [{ text: "abc", hit: false }]);
});
