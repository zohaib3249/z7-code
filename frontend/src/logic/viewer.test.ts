import assert from "node:assert/strict";
import { test } from "node:test";
import { besidePath, columnName, columnWidths, firstShown, hasText, isArchive, keepShown, notebookCells, rawHref, unpackedName, viewerOf, atPlace, fitWidth, ONE_LINE, rowHeights, startsOf } from "./viewer.ts";

test("a file is shown by its ending", () => {
  const all = { "a/Plan.XLSX": "sheet", "x.csv": "sheet", "x.pdf": "pdf", "README.md": "markdown", "a.docx": "word", "a.pptx": "slides", "a.rar": "archive", "a.7z": "archive", "a.tar.gz": "archive", "a.tar.xz": "archive", "a.mp4": "video", "a.mp3": "audio", "n.ipynb": "notebook", "a.ts": null, Makefile: null, "a.doc": null, "a.xz": null };
  for (const [path, viewer] of Object.entries(all)) assert.equal(viewerOf(path), viewer, path);
  assert.ok(isArchive("b.zip") && !isArchive("zip"));
  assert.ok(hasText("sheet") && hasText("html") && !hasText("pdf"));
});

test("an archive's own folder has its name without the endings", () => {
  assert.deepEqual(["a/photos.tar.gz", "photos.v2.zip", ".zip"].map(unpackedName), ["photos", "photos.v2", "Unpacked"]);
});

test("the last pick is kept for each kind of file", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  assert.deepEqual([firstShown("markdown", storage), firstShown("html", storage)], ["view", "text"]);
  keepShown("markdown", "text", storage);
  assert.deepEqual([firstShown("markdown", storage), firstShown("sheet", storage)], ["text", "view"]);
});

test("links of a document lead to the files beside it, never out of the repo", () => {
  assert.equal(besidePath("docs/guide/start.md", "../shots/a%20b.png?raw=1#x"), "docs/shots/a b.png");
  assert.equal(besidePath("docs/a.md", "/README.md"), "README.md");
  assert.equal(besidePath("a.md", "./b.md"), "b.md");
  for (const link of ["https://example.com/a.png", "//example.com/a", "javascript:alert(1)", "data:text/html,x", "#part", "../../x"]) assert.equal(besidePath("a.md", link), null, link);
});

test("columns have letters and a width that fits", () => {
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ["A", "Z", "AA", "ZZ", "AAA"]);
  const [short, long] = columnWidths([["a", "x".repeat(500)], ["b"]]);
  assert.ok(short === 64 && long! < 400);
});

test("a file's address holds its place, version and what is meant inside", () => {
  const at = new URLSearchParams(rawHref("t1", "a b/c&d.zip", "v1", "in/ä.txt").split("?")[1]);
  assert.deepEqual(Object.fromEntries(at), { chat: "t1", path: "a b/c&d.zip", v: "v1", entry: "in/ä.txt" });
});

test("a notebook is read with what its cells gave", () => {
  const book = notebookCells(JSON.stringify({ metadata: { language_info: { name: "python" } }, cells: [{ cell_type: "markdown", source: ["# Hi\n", "you"] }, { cell_type: "code", source: "1/0", outputs: [{ output_type: "stream", text: ["a\n"] }, { data: { "image/png": "aGk=\n", "text/plain": "<Figure>" } }, { output_type: "error", traceback: ["\u001b[31mbad\u001b[0m"] }] }] }))!;
  assert.equal(book.cells[0]!.text, "# Hi\nyou");
  assert.deepEqual(book.cells[1]!.outputs, [{ kind: "text", text: "a\n", bad: false }, { kind: "picture", src: "data:image/png;base64,aGk=" }, { kind: "text", text: "bad", bad: true }]);
  assert.equal(notebookCells("{}"), null);
  assert.equal(notebookCells("no"), null);
});

test("a row is as high as its longest text needs, and no higher than the screen can use", () => {
  const long = "word ".repeat(40).trim();
  const [one, two, breaks, huge] = rowHeights([["short", "1"], [long, "1"], ["a\nb\nc", ""], ["x".repeat(100_000), ""]], [200, 80]);
  assert.equal(one, ONE_LINE);
  assert.ok(two! >= ONE_LINE + 7 * 20, "199 letters in lines of 24");
  assert.equal(breaks, ONE_LINE + 40);
  assert.equal(huge, 24 * 20 + 5);
});

test("which row or column lies at a place", () => {
  const starts = startsOf([25, 65, 25]);
  assert.deepEqual(starts, [0, 25, 90, 115]);
  assert.deepEqual([0, 24, 25, 89, 90, 5000].map((y) => atPlace(starts, y)), [0, 0, 1, 1, 2, 2]);
  assert.equal(atPlace(startsOf([]), 10), 0);
});

test("a column fits its longest line", () => {
  assert.ok(fitWidth([["x".repeat(50)], ["y"]], 0) > 50 * 7);
  assert.equal(fitWidth([["x".repeat(5000)]], 0), 900);
  assert.ok(fitWidth([], 0) > 40);
});
