import { test } from "node:test";
import assert from "node:assert/strict";
import { inTreeOrder, treeRows } from "./fileTree.ts";

const files = ["README.md", "src/page.css", "src/reports/parts/Average.tsx", "src/rows.ts", "docs/a10.md", "docs/a9.md"].map((path) => ({ path }));
const drawn = (folded: string[] = [], root = "", of = files) => treeRows(of, (f) => folded.includes(f), root).map((r) => `${"  ".repeat(r.depth)}${r.name}${r.kind === "folder" ? `/ ${r.files}${r.open ? "" : " folded"}` : ""}`);

test("folders first, and folders with only a folder in them in one line", () => {
  assert.deepEqual(drawn(), ["docs/ 2", "  a9.md", "  a10.md", "src/ 3", "  reports/parts/ 1", "    Average.tsx", "  page.css", "  rows.ts", "README.md"]);
});

test("a folded folder keeps its number", () => {
  assert.deepEqual(drawn(["src"]), ["docs/ 2", "  a9.md", "  a10.md", "src/ 3 folded", "README.md"]);
  assert.deepEqual(drawn(["docs", "src/reports/parts"]), ["docs/ 2 folded", "src/ 3", "  reports/parts/ 1 folded", "  page.css", "  rows.ts", "README.md"]);
});

test("a repo inside is not named again, and its folders keep their whole path", () => {
  const inner = ["libs/ui/src/a.ts", "libs/ui/b.ts"].map((path) => ({ path }));
  assert.deepEqual(drawn([], "libs/ui", inner), ["src/ 1", "  a.ts", "b.ts"]);
  assert.deepEqual(drawn(["libs/ui/src"], "libs/ui", inner), ["src/ 1 folded", "b.ts"]);
});

test("beside the tree the files have the same order", () => {
  assert.deepEqual(inTreeOrder(files).map((f) => f.path), ["docs/a9.md", "docs/a10.md", "src/reports/parts/Average.tsx", "src/page.css", "src/rows.ts", "README.md"]);
});
