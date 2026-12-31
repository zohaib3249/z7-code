import { test } from "node:test";
import assert from "node:assert/strict";
import type { ArtifactRow } from "../../../shared/protocol.ts";
import { artifactHref, endingOf, fileNameOf, filtered, firstPart, grown, lastPart, lineIn, madeBy, numberIn, readCsv, readInside, svgAddress, tableRows, turned, withFiles } from "./artifacts.ts";

const id = "0b2f7c1e-1111-4222-8333-444455556666";

test("the card knows which artifact a call made; what stands in the text can't point to another one", () => {
  assert.deepEqual(madeBy("mcp__Artifacts__create", { title: "Sales", text: "9".repeat(8) }, `Made. Its id is ${id}, this is version 1.`, "completed"), { id, title: "Sales" });
  assert.deepEqual(madeBy("mcp__Artifacts__update", { id: ` ${id} ` }, null, "running"), { id, title: "" });
  assert.deepEqual(madeBy("mcp__Artifacts__create", { title: "Sales" }, null, "running"), { id: null, title: "Sales" });
  assert.equal(madeBy("mcp__Artifacts__create", {}, "Give it a name.", "failed"), null);
  assert.equal(madeBy("mcp__Artifacts__read", { id }, "", "completed"), null);
  assert.equal(madeBy("mcp__MyArtifacts__create", { id }, "", "completed"), null);
});

test("names and endings of saved files, and addresses", () => {
  assert.equal(fileNameOf({ title: "Verkäufe / März: 2026!", kind: "page", language: null }), "verkaufe-marz-2026.html");
  assert.equal(fileNameOf({ title: "???", kind: "table", language: null }), "artifact.csv");
  assert.deepEqual(["Python", "go", "Weird language", null].map((language) => endingOf({ kind: "code", language })), ["py", "go", "txt", "txt"]);
  assert.equal(artifactHref(id, { full: true, version: 2 }), `/artifacts/${id}?version=2&full=1`);
});

test("CSV: quotes, line ends in cells, other separators, a cut-off end", () => {
  assert.deepEqual(readCsv('﻿name,note\r\n"Ann, B","said ""hi""\nagain"\n\nBob,\n'), [["name", "note"], ["Ann, B", 'said "hi"\nagain'], ["Bob", ""]]);
  assert.deepEqual(readCsv("a;b\n1,5;2"), [["a", "b"], ["1,5", "2"]]);
  assert.deepEqual(readCsv('a,b\n1,"not clos'), [["a", "b"], ["1", "not clos"]]);
  assert.deepEqual(readCsv(""), []);
});

test("sorting knows numbers with signs, keeps empty cells last, and searching wants every word", () => {
  assert.deepEqual(["1,234.50", "$12", "12 %", "-3", "1.2.3", ""].map(numberIn), [1234.5, 12, 12, -3, null, null]);
  const rows = [["b", "10"], ["a", "9"], ["c", ""], ["d", "1,000"]];
  assert.deepEqual(tableRows(rows, "", { column: 1, down: false }), [1, 0, 3, 2]);
  assert.deepEqual(tableRows(rows, "", { column: 1, down: true }), [3, 0, 1, 2]);
  assert.deepEqual(tableRows([["Item 10"], ["item 2"]], "", { column: 0, down: false }), [1, 0]);
  assert.deepEqual(tableRows(rows, "A 9", null), [1]);
});

test("files of a page are put into it, others stay", () => {
  const files = [{ name: "my logo.png", type: "image/png", size: 3, data: "AAA=" }];
  assert.equal(withFiles(`<img src="files/my logo.png"><img src='./files/my%20logo.png'><i style="background:url(files/my logo.png)">files/other.png my logo.png`, files), `<img src="data:image/png;base64,AAA="><img src='data:image/png;base64,AAA='><i style="background:url(data:image/png;base64,AAA=)">files/other.png my logo.png`);
});

test("the line of a mistake counts from the start of the page, when there is one script", () => {
  assert.equal(lineIn("<h1>\n<script src='/lib/chart.js'></script>\n<script>\na\nb</script>", 3), 5);
  assert.equal(lineIn("<script>a</script><script>b</script>", 1), null);
  assert.equal(lineIn("<p>", 1), null);
});

test("what comes out of the frame is only taken when it is what we know", () => {
  assert.equal(readInside("hello"), null);
  assert.equal(readInside({ what: "say", text: "  " }), null);
  assert.deepEqual(readInside({ what: "keep", kept: { a: "1", b: 2 } }), { what: "keep", kept: { a: "1" } });
  assert.equal(readInside({ what: "link", url: "javascript:alert(1)" }), null);
  assert.deepEqual(readInside({ what: "link", url: "https://example.com/a b" }), { what: "link", url: "https://example.com/a%20b" });
  assert.deepEqual(readInside({ what: "error", kind: "odd", text: { a: 1 }, line: "7" }), { what: "error", kind: "script", text: "", line: null });
  assert.equal((readInside({ what: "picture", id: 1, data: 'data:image/png;base64,AA" onerror="x' }) as { data: null }).data, null);
  assert.equal((readInside({ what: "spot", name: "x".repeat(9999), text: "" }) as { name: string }).name.length, 150);
});

test("a long document is cut where a part ends, never inside a block of code", () => {
  assert.equal(firstPart("one\n\ntwo\n\nthree", 9), "one\n\ntwo");
  assert.equal(firstPart(`intro\n\n\`\`\`js\n${"x\n\n".repeat(20)}\`\`\``, 40), "intro\n\n");
  assert.match(decodeURIComponent(svgAddress("<svg viewBox='0 0 1 1'/>")), /<svg xmlns="http/);
});

test("searching all of them", () => {
  const a = (more: Partial<ArtifactRow>) => ({ title: "", repo: null, chat: null, kind: "page", start: "", threadId: null, ...more }) as ArtifactRow;
  const all = [a({ title: "Sales", repo: "web-app", threadId: "1" }), a({ title: "Flow", kind: "diagram", repo: "api" }), a({ title: "Old", start: "sales of may" })];
  const none = { search: "", repo: null, chat: null, kind: null };
  assert.equal(filtered(all, none).length, 3);
  assert.deepEqual(filtered(all, { ...none, search: "sales" }).map((x) => x.title), ["Sales", "Old"]);
  assert.deepEqual(filtered(all, { ...none, repo: "web-app", chat: "1" }).map((x) => x.title), ["Sales"]);
  assert.deepEqual(filtered(all, { ...none, kind: "diagram" }).map((x) => x.title), ["Flow"]);
});
test("only a flow from left to right can be turned", () => {
  assert.equal(turned("flowchart LR\n  A-->B"), "flowchart TB\n  A-->B");
  assert.equal(turned("%% orders\ngraph RL\n A-->B"), "%% orders\ngraph TB\n A-->B");
  assert.equal(turned("flowchart TD\n  A[LR]-->B"), null);
  assert.equal(turned("sequenceDiagram\n  A->>B: flowchart LR"), null);
});

test("while it is written: what is new goes behind, and only the end of a long one is shown", () => {
  assert.deepEqual(grown({ turn: 1, text: "One " }, { turn: 1, from: 4, text: "two" }), { turn: 1, text: "One two" });
  assert.deepEqual(grown({ turn: 1, text: "sk-1" }, { turn: 2, from: 0, text: "[taken out]" }), { turn: 2, text: "[taken out]" });
  assert.equal(lastPart("short", 10), "short");
  assert.equal(lastPart("# One\n\nold words\n\nnew", 12), "new");
  assert.equal(lastPart("```js\na\n\nbbbbb", 8), "```\nbbbbb");
});
