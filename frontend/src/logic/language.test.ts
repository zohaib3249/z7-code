import assert from "node:assert/strict";
import { test } from "node:test";
import type { Problem } from "../../../shared/language.ts";
import { asTokens, fromTokens, guessKinds, tagKinds, together } from "./guess.ts";
import { applied, byFile, countText, marksOf } from "./language.ts";

const p = (path: string, line: number, level: Problem["level"] = "error"): Problem => ({ path, at: [line, 1, line, 2], level, from: "TypeScript", rule: null, link: null, text: "x", fixable: false });

test("changes are made by the text as it was, several at one place in their turn", () => {
  assert.equal(applied("ab\ncd\n", [{ at: [2, 1, 2, 2], text: "C" }, { at: [1, 1, 1, 1], text: "x" }]), "xab\nCd\n");
  assert.equal(applied("a", [{ at: [1, 1, 1, 1], text: "1" }, { at: [1, 1, 1, 1], text: "2" }]), "12a");
  assert.equal(applied("a\nb\nc", [{ at: [2, 1, 3, 1], text: "" }]), "a\nc");
  assert.equal(applied("a", [{ at: [9, 1, 9, 1], text: "\nb" }]), "a\nb");
});

test("an open file says itself what is wrong in it, the others come from the last check", () => {
  const all = byFile([p("src/a.ts", 3), p("src/b.ts", 1, "warning"), p("c.ts", 1, "hint")], new Map([["src/a.ts", [p("src/a.ts", 9), p("src/a.ts", 2, "hint")]], ["src/clean.ts", []]]));
  assert.deepEqual([...all].map(([path, list]) => [path, list.map((x) => x.at[0])]), [["src/a.ts", [9]], ["src/b.ts", [1]]]);
  const marks = marksOf(all);
  assert.deepEqual(marks.get("src"), { errors: 1, warnings: 1 });
  assert.equal(countText(marks.get("src")!), "1 error, 1 warning");
  assert.equal(countText({ errors: 0, warnings: 0 }), "no problems");
});

test("names get a colour by how they are written; texts, comments and words of the language keep theirs", () => {
  const lines = ["class Shop(Base):", '  def total(self, x): return self.lines.add(MAX_SIZE, "Hello call()")', "@cached"];
  const pieces = [
    [{ offset: 0, type: "keyword.python" }, { offset: 5, type: "white.python" }, { offset: 6, type: "identifier.python" }],
    [{ offset: 0, type: "white.python" }, { offset: 2, type: "keyword.python" }, { offset: 6, type: "identifier.python" }, { offset: 22, type: "keyword.python" }, { offset: 29, type: "identifier.python" }, { offset: 54, type: "string.python" }],
    [{ offset: 0, type: "tag.python" }],
  ];
  const found = guessKinds(lines, pieces).map(([n, at, length, kind]) => [lines[n]!.slice(at, at + length), kind]);
  assert.deepEqual(found, [["Shop", "class"], ["Base", "class"], ["total", "function"], ["lines", "property"], ["add", "method"], ["MAX_SIZE", "constant"]]);
  assert.deepEqual([...asTokens([[1, 4, 2, "b"], [1, 9, 1, "a"], [3, 2, 5, "b"]], ["a", "b"])], [1, 4, 2, 1, 0, 0, 5, 1, 0, 0, 2, 2, 5, 1, 0]);
});

test("tags inside of code are found, and what only looks like one is not", () => {
  const text = 'const a = b < c;\nconst l: Array<string> = [];\nreturn (\n  <button onClick={() => go({ a: ">" })} disabled className="x">\n    <Card.Body key="1" />\n  </button>);\nconst s = "<i a>";';
  const found = tagKinds(text, [[], [], [], [], [], [], [{ offset: 0, type: "keyword.ts" }, { offset: 10, type: "string.ts" }]]);
  const lines = text.split("\n");
  assert.deepEqual(found.map(([n, at, length, kind]) => [lines[n]!.slice(at, at + length), kind]), [["button", "tag"], ["onClick", "attribute.name"], ["disabled", "attribute.name"], ["className", "attribute.name"], ["key", "attribute.name"], ["button", "tag"]]);
  const both = together([[1, 2, 3, "tag"]], [[0, 1, 1, "class"], [1, 2, 9, "class"], [1, 9, 1, "class"]]);
  assert.deepEqual(both, [[0, 1, 1, "class"], [1, 2, 3, "tag"], [1, 9, 1, "class"]]);
  assert.deepEqual(fromTokens(asTokens(both, ["tag", "class"]), ["tag", "class"]), both);
});
