import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiffLine } from "../../../shared/protocol.ts";
import { coloured, differs, gapText, hang } from "./diffColours.ts";
import { openBefore } from "./highlight.ts";

/** "+a", "-b", " c" or "~" for a gap. */
const diff = (...rows: string[]): DiffLine[] => {
  let [old, now] = [1, 1];
  return rows.map((r) => {
    const text = r.slice(1);
    if (r === "~") return (([old, now] = [old + 10, now + 10]), { kind: "gap", old: null, now: null, text: "" });
    if (r[0] === "+") return { kind: "add", old: null, now: now++, text };
    if (r[0] === "-") return { kind: "del", old: old++, now: null, text };
    return { kind: "same", old: old++, now: now++, text };
  });
};
const kinds = (lines: DiffLine[], path: string) => coloured(lines, path).map((ps) => ps.map((p) => `${p.kind}${p.changed ? "!" : ""}:${p.text}`).join("|"));

test("each side keeps its own colours", () => {
  const rows = kinds(diff("-/* old", "- still old */", "+const a = 1;", " return a;"), "a.ts");
  assert.equal(rows[1], "comment: still old */");
  assert.ok(rows[2]!.startsWith("keyword:const"));
  assert.ok(rows[3]!.startsWith("keyword:return"));
});

test("every line keeps all of its text", () => {
  const lines = diff(" a", "-  total: 130_500, // was", "+  total: 131_000, // is", "~", '+"""x', "-y");
  for (const path of ["a.ts", "a.py", "nothing.xyz"]) assert.deepEqual(coloured(lines, path).map((ps) => ps.map((p) => p.text).join("")), lines.map((l) => l.text));
});

test("a piece that begins inside a long comment or text is seen by its end", () => {
  assert.deepEqual(openBefore([" * One thing.", " */", "const a = 1;"], "ts"), { close: "*/", kind: "comment" });
  assert.deepEqual(openBefore([" * One thing.", " * More."], "ts"), { close: "*/", kind: "comment" });
  assert.equal(openBefore(["/* a */", "b"], "ts"), null);
  assert.equal(openBefore(['const files = "src/**/*.ts";'], "ts"), null);
  assert.deepEqual(openBefore(["    Args: x", '    """', "    return x"], "py"), { close: '"""', kind: "string" });
  assert.deepEqual(openBefore(['the end."""', "x = 1"], "py"), { close: '"""', kind: "string" });
  assert.equal(openBefore(['    """Says hello.', "    Twice."], "py"), null);
  assert.equal(openBefore(['q = f"""', "select 1"], "py"), null);
  assert.equal(openBefore(['    """One line."""'], "py"), null);
  assert.equal(openBefore(["a"], null), null);
});

test("only the words that changed are marked", () => {
  assert.deepEqual(kinds(diff("-total: 130_500 }", "+total: 131_000 }"), "a.xyz"), ["plain:total: |plain!:130_500|plain: }", "plain:total: |plain!:131_000|plain: }"]);
  assert.equal(differs("import { a } from 'x';", "return 5;"), null, "another line, not a changed one");
  assert.equal(differs("same", "same"), null);
  // Something put in: on the other side nothing is marked.
  assert.deepEqual(kinds(diff("-sum(a)", "+sum(a, b)"), "a.xyz"), ["plain:sum(a|plain:)", "plain:sum(a|plain!:, b|plain:)"]);
  // More came in than went out: nobody knows which is which.
  assert.ok(kinds(diff("-a b c", "+a b d", "+x"), "a.xyz").every((r) => !r.includes("!")));
});

test("what is left out is counted", () => {
  const lines = diff("~", "+a", " b", "~", " c", "~");
  assert.deepEqual([0, 3, 5].map((i) => gapText(lines, i)), ["10 lines not changed", "10 lines not changed", "⋯"]);
});

test("a long line goes on a little further in", () => {
  assert.deepEqual(["a", "    a", "\ta", ""].map(hang), [2, 6, 6, 2]);
});
