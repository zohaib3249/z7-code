import assert from "node:assert/strict";
import { test } from "node:test";
import { blocksIn, blocksOf, roomAfter, textIn } from "./output.ts";
import { toolTitle } from "./tools.ts";

const of = (tool: string, output: string, input: Record<string, unknown> = {}, failed = false) => blocksOf({ tool, input, output }, failed, "/work/shop");

test("a search for tools says which are ready, also for those kept before", () => {
  const input = { query: "select:mcp__user__code_map,mcp__docs__get_page,TaskStop" };
  const tools = [{ name: "Code map", source: null, full: "mcp__user__code_map" }, { name: "Get page", source: "docs", full: "mcp__docs__get_page" }, { name: "Task Stop", source: null, full: "TaskStop" }];
  for (const output of ["[tool_reference]\n[tool_reference]\n[tool_reference]", "mcp__user__code_map\nmcp__docs__get_page\nTaskStop"]) assert.deepEqual(of("ToolSearch", output, input), [{ kind: "tools", tools }]);
  assert.deepEqual(of("ToolSearch", "[tool_reference]", { query: "git" }), [{ kind: "plain", text: "The tools are ready." }]);
  assert.deepEqual(of("ToolSearch", "No matching tools found", { query: "git" }), [{ kind: "plain", text: "No matching tools found" }]);
  assert.equal(toolTitle("ToolSearch", input), "Get ready: code map, get page, task stop");
});

test("what searches found stands by file, code has its line numbers apart", () => {
  assert.deepEqual(of("Grep", "/work/shop/src/a.ts:3:const a = 1;\nsrc/a.ts-4-next\nsrc/b.py:9:x"), [{ kind: "file", path: "src/a.ts", lines: [{ n: 3, text: "const a = 1;" }, { n: 4, text: "next" }] }, { kind: "file", path: "src/b.py", lines: [{ n: 9, text: "x" }] }]);
  assert.deepEqual(of("Grep", "Found 2 files\nsrc/a.ts\nsrc/b.py").map((b) => ("path" in b ? b.path : b.kind)), ["plain", "src/a.ts", "src/b.py"]);
  assert.deepEqual(of("Grep", "12:one\n13-two", { path: "/work/shop/src/a.ts" }), [{ kind: "file", path: "src/a.ts", lines: [{ n: 12, text: "one" }, { n: 13, text: "two" }] }]);
  assert.deepEqual(of("Grep", "No matches found"), [{ kind: "plain", text: "No matches found" }]);
  assert.deepEqual(of("Read", "7\tdef a():\n8\t\n", { file_path: "a.py" }), [{ kind: "code", path: "a.py", lines: [{ n: 7, text: "def a():" }, { n: 8, text: "" }] }]);
  assert.deepEqual(of("mcp__user__code_map", "src/a.py:7-8 pay\n7\tdef pay():\nUsed here:\nsrc/b.py:3 Shop.sell calls it"), [
    { kind: "lines", lines: [{ path: "src/a.py", line: 7, text: "pay" }] },
    { kind: "code", path: "src/a.py", lines: [{ n: 7, text: "def pay():" }] },
    { kind: "lines", lines: [{ path: null, line: null, text: "Used here:", head: true }, { path: "src/b.py", line: 3, text: "Shop.sell calls it" }] },
  ]);
});

test("what servers and the app answer is a list of names and values; errors and other text stay as they are", () => {
  assert.deepEqual(of("mcp__docs__get", '{"issueKey":"A-1","open":true,"who":{"first_name":"Kim"},"tags":["a","b"],"none":[]}'), [{ kind: "fields", rows: [{ label: "Issue Key", value: "A-1", depth: 0 }, { label: "Open", value: "yes", depth: 0 }, { label: "Who", value: null, depth: 0 }, { label: "First name", value: "Kim", depth: 1 }, { label: "Tags", value: "a, b", depth: 0 }, { label: "None", value: "–", depth: 0 }] }]);
  assert.equal(of("mcp__user__app_look", 'Written by others.\n<quoted>\n{\n"repo": "shop"\n}\n</quoted>')[0]!.kind, "fields");
  assert.deepEqual(of("mcp__docs__get", '{"a":1}', {}, true), [{ kind: "plain", text: '{"a":1}' }]);
  assert.deepEqual(of("Bash", "[no json"), [{ kind: "plain", text: "[no json" }]);
  assert.deepEqual(of("WebSearch", 'Web search results for query: "x"\n\nLinks: [{"title":"A","url":"https://a.example"},{"title":"B","url":"javascript:1"}]\n\nMore'), [{ kind: "links", links: [{ title: "A", url: "https://a.example" }] }, { kind: "page", text: "More" }]);
  assert.deepEqual(blocksOf({ tool: "Read", input: { file_path: "/x/a.png" }, output: "[image]" }, false, null, "i1"), [{ kind: "pictures", pictures: [{ src: "/api/step-picture/i1", name: "a.png" }] }]);
  const kept = { id: "p1", name: "Picture 1", kind: "image" as const, mimeType: "image/png", sizeBytes: 1 };
  assert.deepEqual(blocksOf({ tool: "mcp__web__shot", input: {}, output: "Taken\n[image]", pictures: [kept] }, false, null), [{ kind: "pictures", pictures: [{ src: "/api/attachments/p1", name: "Picture 1" }] }, { kind: "plain", text: "Taken" }]);
  assert.deepEqual(of("mcp__web__shot", "[image]", {}), [{ kind: "plain", text: "The agent got a picture here. It was not kept." }]);
  assert.deepEqual(of("Bash", "[image]", {}), [{ kind: "plain", text: "[image]" }]);
  assert.equal(of("mcp__user__chat_notes", "Decisions:\n1. A")[0]!.kind, "page");
});

test("of a long answer only the beginning is drawn until more is wanted", () => {
  const room = { lines: 3, letters: 100 };
  assert.equal(textIn("a\nb\nc", room), "a\nb\nc");
  assert.equal(textIn("a\nb\nc\nd", room), "a\nb\nc");
  assert.equal(textIn("x".repeat(500), room).length, 100);
  const code = of("Read", "1\ta\n2\tb\n3\tc\n4\td", { file_path: "a.py" });
  const some = blocksIn(code, room);
  assert.deepEqual([some.cut, some.blocks[0]!.kind === "code" && some.blocks[0]!.lines.length], [true, 3]);
  assert.deepEqual(blocksIn(code, roomAfter(0)), { blocks: code, cut: false });
  const found = of("Glob", Array.from({ length: 5 }, (_, i) => `src/a${i}.ts`).join("\n"));
  assert.deepEqual([blocksIn(found, room).blocks.length, blocksIn(found, room).cut], [3, true]);
  assert.equal(blocksIn([{ kind: "page", text: "```\n" + "x".repeat(300) }], room).blocks.length, 1);
});
