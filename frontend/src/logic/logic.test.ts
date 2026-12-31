import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import type { Checkpoint, DiffLine, Item, Project, Run, Thread } from "../../../shared/protocol.ts";
import { RequestError } from "../rpc/socket.ts";
import { Action } from "./action.ts";
import { Highlighted } from "./highlight.ts";
import { placeComments } from "./lineComments.ts";
import { markdownOptions, safeLink } from "./markdown.ts";
import { pathInText, picturePath } from "./paths.ts";
import { insertMention, mention, mentionAt } from "./mention.ts";
import { notHere } from "../../../shared/notHere.ts";
import { messageHref, chatHref, chatViewHref, HREF, newChatHref, diffText, firstTab, readChatView, readDiff, readRoute } from "./route.ts";
import { timeline, wentBy, workSummary } from "./timeline.ts";
import { inputParts, toolTitle, visible } from "./tools.ts";
import { outcomeOf, sourcesOf, stepTitle, usedWords } from "./used.ts";

test("links: only web and mail addresses", () => {
  for (const good of ["https://a.b/c?d#e", "HTTP://a.b", "mailto:x@y.z"]) assert.equal(safeLink(good), good);
  for (const bad of ["javascript:alert(1)", " JaVaScript:alert(1)", "java\nscript:alert(1)", "data:text/html,x", "file:///etc/passwd", "vscode://x", "//evil.test", "/api/health", "#x", ""]) assert.equal(safeLink(bad), null, bad);
});

test("Claude's text: HTML stays text, links open safely, pictures do not load", () => {
  const html = (text: string) => renderToStaticMarkup(createElement(Markdown, markdownOptions, text));
  assert.doesNotMatch(html("<img src=x onerror=alert(1)>\n\n<script>alert(1)</script> a <b>c</b>"), /<(img|script|b)\b/);
  assert.match(html("a <b>c</b>"), /&lt;b&gt;/);
  assert.match(html("[x](https://a.b)"), /<a href="https:\/\/a\.b" title="https:\/\/a\.b" target="_blank" rel="noopener noreferrer">x<\/a>/);
  assert.match(html("https://a.b"), /rel="noopener noreferrer"/);
  assert.equal(html("[x](javascript:alert(1))"), "<p><span>x</span></p>");
  assert.doesNotMatch(html("![x](https://a.b/p.png)"), /<img/);
  assert.match(html("|a|\n|-|\n|1|"), /<table\b/);
});

test("every page has an address that is read back; anything else is unknown", () => {
  assert.deepEqual(readRoute(chatHref("a/b c")), { page: "chat", threadId: "a/b c" });
  assert.deepEqual(readRoute(newChatHref("p1")), { page: "new", projectId: "p1" });
  assert.deepEqual([readRoute("/"), readRoute(HREF.setup)], [{ page: "home" }, { page: "setup" }]);
  assert.deepEqual(readRoute(newChatHref(notHere({ host: "github.com", owner: "a", name: "b.c" }))), { page: "new", projectId: "github:github.com/a/b.c" });
  for (const page of ["inbox", "artifacts", "agents", "rules", "guardrails", "settings"] as const) {
    assert.deepEqual(readRoute(HREF[page]), { page, rest: [] });
    assert.deepEqual(readRoute(`${HREF[page]}/x%20y/z/`), { page, rest: ["x y", "z"] });
  }
  assert.deepEqual(readRoute("/skills"), { page: "settings", rest: ["plugins"] });
  for (const other of ["/chat", "/chat/a/b", "/new/a/b", "/new/a/b/c/d", "/x/a", "/skills/x", "/chat/%"]) assert.deepEqual(readRoute(other), { page: "unknown" }, other);
});

test("what stands beside a chat is in its address", () => {
  const back = (href: string) => readChatView(href.split("?")[1] ?? "");
  for (const view of [
    { page: "agent", open: null, at: null, list: "files", diff: null, term: null, view: "both", tab: null, before: false, phone: false, url: null, plan: null, artifact: null, version: null, agent: null, part: null },
    { page: "code", open: "a b/ü&#?.ts", at: 3, list: "search", diff: "now|a b", term: 2, view: "side", tab: "artifacts", before: true, phone: true, url: "/a?b=1&c#d", plan: 3, artifact: "x-1", version: 2, agent: "t2~toolu_1", part: "t2" },
    { page: "agent", open: "y", at: null, list: "changes", diff: null, term: null, view: "chat", tab: "changes", before: false, phone: false, url: null, plan: null, artifact: null, version: null, agent: null, part: null },
  ] as const)
    assert.deepEqual(back(chatViewHref("t", view)), view);
  assert.equal(chatViewHref("t", { page: "agent", open: null, at: null, list: "files", diff: null, term: null, view: null, tab: null, before: false, phone: false, url: null, plan: null, artifact: null, version: null, agent: null, part: null }), "/chat/t");
  assert.deepEqual(readChatView("?view=x&tab=y&line=-3&at=0&page=z"), { page: "agent", open: null, at: null, list: "files", diff: null, term: null, view: null, tab: null, before: false, phone: false, url: null, plan: null, artifact: null, version: null, agent: null, part: null });
  const old = readChatView("?tab=files&file=src/a.ts&line=7");
  assert.deepEqual([old.page, old.open, old.at, old.tab], ["code", "src/a.ts", 7, null], "a link from when files stood beside the chat");
  assert.deepEqual([readChatView("?tab=files").page, readChatView("?page=code&open=b&at=2&tab=files&file=a&line=1").open], ["code", "b"]);
  assert.deepEqual([firstTab("auto"), firstTab("auto", true), firstTab("plan", true), firstTab("investigate"), firstTab(null)], ["changes", "steps", "plan", "agents", "changes"]);
  assert.equal(readChatView(messageHref("t", "i 1").split("?")[1]!).msg, "i 1");
  assert.equal(chatViewHref("t", { ...readChatView("msg=x"), msg: null }), "/chat/t", "once there, it is out of the address");
  const sha = "a".repeat(40);
  for (const d of [{ of: "now", path: "a:b c", from: null }, { of: { commit: sha }, path: "b", from: "a" }] as const) assert.deepEqual(readDiff(diffText(d)), d);
  assert.deepEqual([readDiff("x|a"), readDiff("now|")], [null, null]);
  assert.equal(newChatHref("p", "a/b"), "/new/p?branch=a%2Fb");
});

const item = (id: string, runId: string, type: Item["type"], patch: Partial<Item> = {}) => ({ id, runId, type, nativeId: null, parentItemId: null, status: "completed", payload: {}, text: id, ...patch }) as Item;
const run = (id: string, status: Run["status"], patch: Partial<Run> = {}) => ({ id, status, source: "user", errorText: null, errorClass: null, usageLimitResetAt: null, stopRequestedAt: null, ...patch }) as Run;
const show = (items: Item[], runs: Run[], checkpoints: Checkpoint[] = []) =>
  timeline(items, runs, checkpoints).map((r) => {
    if (r.kind === "note") return `(${r.tone}) ${r.text}`;
    if (r.kind === "work") return `work ${r.steps.map((s) => s.item.id + (s.asked ? ` ${s.asked}` : "")).join(", ")}`;
    if (r.kind === "helper") return `helper ${r.item.id}: ${r.steps.map((s) => s.item.id + (s.asked ? ` ${s.asked}` : "")).join(", ")}`;
    if (r.kind === "skill" || r.kind === "page") return `${r.kind} ${r.name}`;
    if (r.kind === "changes") return `changes ${r.files.length}`;
    return `${r.kind} ${"item" in r ? r.item.id : r.key}`;
  });
const tool = (id: string, name: string, patch: Partial<Item> = {}, input: object = {}) => item(id, "1", "tool_call", { payload: { tool: name, input, output: "", truncated: false }, ...patch });

test("timeline: work between two texts is one row; a refused tool is known, a waiting one is its card; only the newest steps show", () => {
  assert.deepEqual(
    show(
      [
        item("u1", "1", "user_message"),
        item("s1", "1", "todo_list", { payload: { todos: [{ text: "a", status: "pending" }] } }),
        tool("read", "Read"),
        item("c", "1", "command", { nativeId: "x" }),
        item("q", "1", "approval_request", { nativeId: "x", status: "resolved", payload: { allowed: false } }),
        item("a1", "1", "assistant_message"),
        item("w", "1", "command", { nativeId: "y" }),
        item("q2", "1", "approval_request", { nativeId: "y", status: "pending", payload: { allowed: null } }),
        item("s2", "1", "todo_list", { payload: { todos: [{ text: "a", status: "completed" }] } }),
        item("u2", "2", "user_message"),
        item("u3", "3", "user_message"),
      ],
      [run("1", "completed"), run("2", "failed", { errorText: "Sign in." }), run("3", "queued")],
      [{ runId: "1", kind: "after", files: [{ path: "a", additions: 1, deletions: 0 }] } as unknown as Checkpoint],
    ),
    ["user u1", "work read, c refused", "text a1", "ask q2", "steps s2", "changes 1", "used 1:used", "user u2", "(bad) Sign in."],
    "a message that waits is not in it",
  );
  assert.deepEqual(show([item("u", "1", "user_message")], [run("1", "interrupted", { stopRequestedAt: "2026-01-01T00:00:00.000Z" as Run["stopRequestedAt"] })]), ["user u", "(quiet) You stopped this answer."]);
  assert.match(show([item("u", "1", "user_message"), item("n", "1", "notice", { text: "Got the code of api from GitHub.", payload: { progress: true } })], [run("1", "interrupted", { stopRequestedAt: "2026-01-01T00:00:00.000Z" as Run["stopRequestedAt"] })]).at(-1)!, /You stopped this answer/, "how far a repo is says nothing about the end");
  assert.deepEqual(show([item("u", "1", "user_message"), item("n", "1", "notice")], [run("1", "interrupted")]), ["user u", "(quiet) n"], "the notice already says why");
  assert.match(show([item("u", "1", "user_message")], [run("1", "failed")])[1]!, /Send your message again/);
  assert.deepEqual(show([item("u", "1", "user_message")], [run("1", "failed", { errorClass: "money_limit", errorText: "Stopped." })]).length, 2, "it says why");
  assert.deepEqual(show([item("u", "1", "user_message", { status: "cancelled" })], [run("1", "completed")]), [], "taken back before it was sent");
});

test("timeline: what an answer said can be copied when it ended: every text in order, no steps, nothing of other answers", () => {
  const items = [item("u", "1", "user_message"), item("a", "1", "assistant_message"), tool("t", "Read"), item("b", "1", "assistant_message"), item("u2", "2", "user_message"), item("c", "2", "assistant_message")];
  const said = (status: Run["status"]) => timeline(items, [run("1", "completed"), run("2", status)]).flatMap((r) => (r.kind === "used" ? [r.said] : []));
  assert.deepEqual(said("completed"), [["a", "b"], ["c"]]);
  assert.deepEqual(said("running"), [["a", "b"]]);
});

test("timeline: an answer that ended says at its end what it used; without numbers, or while it runs, nothing", () => {
  const usage = { used: [{ model: "m", input: 1000, output: 500, cacheWritten: 0, cacheRead: 46_500, dollars: 0.2 }], reported: [] };
  const items = [item("u", "1", "user_message"), item("a", "1", "assistant_message"), item("u2", "2", "user_message")];
  assert.deepEqual(show(items, [run("1", "completed", { usage }), run("2", "completed", { usage: null })]), ["user u", "text a", "used 1:used", "user u2"]);
  assert.deepEqual(show(items.slice(0, 2), [run("1", "running", { usage })]), ["user u", "text a", "(busy) Claude is working…"]);
  const other = { model: "opencode:big" };
  assert.deepEqual(show(items.slice(0, 1), [run("1", "running", other)]), ["user u", "(busy) OpenCode is working…"]);
  assert.deepEqual(show(items.slice(0, 1), [run("1", "failed", other)]), ["user u", "(bad) OpenCode could not finish this. Send your message again."]);
});

test("timeline: skills, pages, helpers with what they did, questions", () => {
  assert.deepEqual(
    show(
      [
        tool("k", "Skill", {}, { skill: "z7:data-rules" }),
        tool("p", "Read", { payload: { tool: "Read", input: {}, output: "", truncated: false, page: "Ledger of shop" } as never }),
        item("h", "1", "subagent"),
        tool("in", "Read", { parentItemId: "h", nativeId: "n" }),
        item("hq", "1", "approval_request", { parentItemId: "h", nativeId: "n", status: "pending", payload: { allowed: null } }),
        tool("ask", "AskUserQuestion"),
        item("open", "1", "user_input_request", { status: "pending" }),
        item("never", "1", "user_input_request", { status: "cancelled" }),
      ],
      [run("1", "waiting")],
    ),
    ["skill Data rules", "page Ledger of shop", "helper h: in waiting", "question open", "question never"],
  );
});

test("timeline: a used-up plan is no failure, and only the newest can be told not to", () => {
  const limit = (resetIn: number, patch: Partial<Run> = {}) => run("1", "failed", { errorClass: "usage_limit", errorText: "Used up.", usageLimitResetAt: new Date(Date.now() + resetIn).toISOString() as Run["usageLimitResetAt"], ...patch });
  const last = (runs: Run[]) => timeline([item("u", "1", "user_message")], runs).at(-1) as { text: string; action: string | null };
  assert.deepEqual([last([limit(60_000)]).action, last([limit(-1)]).action, last([limit(60_000), run("2", "completed")]).action], ["stop-limit", null, null]);
  const told = last([limit(60_000, { stopRequestedAt: "2026-01-01T00:00:00.000Z" as Run["stopRequestedAt"] })]);
  assert.deepEqual([told.action, told.text], [null, "Used up."], "when it goes on is chosen at the message box");
  assert.equal(last([limit(0, { usageLimitResetAt: null, stopRequestedAt: "2026-01-01T00:00:00.000Z" as Run["stopRequestedAt"] })]).text, "Used up. Send a message when you want to go on.");
  const byButton = last([limit(0, { usageLimitResetAt: null })]) as { tone?: string; action: string | null };
  assert.deepEqual([byButton.tone, byButton.action], ["quiet", "stop-limit"]);
});

test("timeline: a brainstorm folds to one line once the chat went on; what it was about stays in sight", () => {
  const asks = (id: string, runId: string) => item(id, runId, "user_input_request", { status: "resolved", payload: { questions: [{ id: "1", question: "Where?", options: [], several: false }], answers: { 1: ["Here"] }, helper: null } });
  const items = [item("u1", "1", "user_message"), asks("q1", "1"), item("u2", "2", "user_message"), asks("q2", "2"), item("u3", "3", "user_message")];
  const kinds = (modes: Run["mode"][]) => timeline(items, modes.map((mode, i) => run(String(i + 1), "completed", { mode }))).map((r) => (r.kind === "part" ? `${r.mode}: ${r.about}, ${r.rows.length}` : r.kind));
  assert.deepEqual(kinds(["brainstorm", "brainstorm", "brainstorm"]), ["user", "question", "user", "question", "user"]);
  assert.deepEqual(kinds(["brainstorm", "brainstorm", "auto"]), ["user", "brainstorm: 2 decisions, 3", "user"]);
  assert.deepEqual(kinds(["auto", "investigate", "brainstorm"]), ["user", "question", "user", "question", "user"]);
});

test("a file named in Claude's text can be opened; code and other words are left alone", () => {
  for (const [text, path, line] of [["src/a.ts", "src/a.ts", null], ["./src/a.ts:12", "src/a.ts", 12], ["a.ts:3:7", "a.ts", 3], ["src/[id]/x.ts", null, null], ["docs/ü.md#L4-9", "docs/ü.md", 4], ["/copy/src/a.ts:2", "src/a.ts", 2], ["a.b", null, null], ["foo.bar()", null, null], ["and/or", null, null], ["../x.ts:1", null, null], ["/etc/x.ts:1", null, null], ["https://a.b/c.html", null, null], ["npm run x.ts", null, null], ["1.5:3", null, null]] as const)
    assert.deepEqual(pathInText(text, "/copy"), path === null ? null : { path, line }, text);
});

test("work in one line", () => {
  const step = (name: string, file: string | null, asked: "refused" | null = null) => ({ item: { ...tool(`${name}${file}`, name, {}, file === null ? {} : { file_path: file }), type: name === "Bash" ? "command" : "tool_call" } as Item, asked });
  assert.equal(workSummary([step("Read", "/a"), step("Read", "/a"), step("Read", "/b"), step("Edit", "/a"), step("Bash", null)]), "Read 2 files, changed a file, ran a command");
  assert.equal(workSummary([step("Edit", "/a"), step("Write", "/tmp/claude-501/-shop/a1/scratchpad/part.md")]), "Changed a file, made a temporary file");
  const map = (name: string, status: Item["status"], output: string, input: object) => ({ item: { ...tool(`${name}${output}`, name, {}, {}), type: "tool_call", status, payload: { tool: name, input, output, truncated: false } } as Item, asked: null });
  const all = [step("Bash", null), map("mcp__user__code_map", "completed", "A.b (a.py:1) is used here:\na.py:12 C.d\nb.py:3 E", { do: "uses", name: "A.b" }), map("mcp__user__code_map", "failed", "“x” is no repo here.\nMore", { do: "uses", name: "A.b", repo: "x" }), map("mcp__docs__search_pages", "completed", '{"a":1}', { query: "refund" }), step("ToolSearch", null)];
  assert.equal(workSummary(all), "Ran a command");
  assert.equal(workSummary(all.slice(1)), "Looked things up");
  assert.deepEqual(sourcesOf(all).map((s) => [s.name, s.times, s.failed, s.from]), [["Code map", 2, 1, undefined], ["docs", 1, 0, "server"]]);
  assert.deepEqual(all.slice(1, 4).map((s) => outcomeOf(s.item)), [{ text: "2 places", bad: false }, { text: "“x” is no repo here.", bad: true }, null]);
  assert.equal(usedWords(all), "Code map 2 times (1 did not work), docs once, Ran commands once");
  assert.equal(stepTitle("mcp__docs__search_pages", { limit: 3, query: "refund" }, null), "Search pages: refund");
  assert.deepEqual(["find", "uses", "code", "apis", "tree"].map((d) => stepTitle("mcp__user__code_map", { do: d, words: "refund", name: "A.b" }, null)), ["Look for refund", "Who uses A.b", "Read the code of A.b", "Look for APIs: refund", "List the files"]);
  assert.equal(workSummary([step("Bash", null, "refused")]), "Did not get to do something");
  assert.equal(workSummary([{ item: item("r", "1", "reasoning"), asked: null }]), "Thought about it");
});

test("a comment stays with its line when lines move; one whose line is gone is told apart", () => {
  const line = (kind: DiffLine["kind"], old: number | null, now: number | null, text: string): DiffLine => ({ kind, old, now, text });
  const lines = [line("same", 1, 1, "x"), line("add", null, 2, "new"), line("del", 2, null, "x"), line("same", 3, 3, "}"), line("same", 9, 9, "}")];
  const at = (side: "old" | "now", n: number, code: string) => [...placeComments(lines, [{ id: "c", path: "a", text: "t", side, line: n, code }]).keys()];
  assert.deepEqual([at("now", 7, "}"), at("now", 5, "}"), at("old", 1, "x"), at("now", 2, "gone")], [[4], [3], [2], [-1]]);
});

test("@name: found while typing, put in apart from the words around it", () => {
  assert.deepEqual(mentionAt("see @src/a", 10), { from: 4, query: "src/a" });
  assert.deepEqual([mentionAt("me@home", 7), mentionAt("@a b", 4), mentionAt("no", 2)], [null, null, null]);
  assert.deepEqual([mention("a.ts"), mention("a.ts", { from: 3, to: 3 }), mention("my file.ts", { from: 3, to: 9 })], ["@a.ts", "@a.ts#L3", '@"my file.ts#L3-9"']);
  assert.deepEqual(insertMention("look", 4, 4, "@a"), { text: "look @a ", cursor: 8 });
  assert.deepEqual(insertMention("see @s now", 4, 6, "@src"), { text: "see @src now", cursor: 9 });
});

test("colours: every letter is kept, over lines too", () => {
  const kinds = (path: string, text: string) => {
    const code = new Highlighted(text, path);
    assert.equal(code.lines.map((_, i) => code.tokens(i).map((t) => t.text).join("")).join("\n"), text.replace(/\n$/, ""));
    return code.lines.map((_, i) => code.tokens(i).filter((t) => t.kind !== "plain").map((t) => `${t.kind}:${t.text}`));
  };
  assert.deepEqual(kinds("a.ts", 'const a = "x\\"y"; // no\n/* one\ntwo */ f(1)'), [["keyword:const", 'string:"x\\"y"', "comment:// no"], ["comment:/* one"], ["comment:two */", "call:f", "number:1"]]);
  assert.deepEqual(kinds("a.py", 'def f():\n  """long\n  text"""\n  return None # x'), [["keyword:def", "call:f"], ['string:"""long'], ['string:  text"""'], ["keyword:return", "keyword:None", "comment:# x"]]);
  assert.deepEqual(kinds("a.yml", "url: https://a.b # c")[0], ["attribute:url", "comment:# c"]);
  assert.deepEqual(kinds("a.xyz", "const a = 1"), [[]], "not known = no colours");
  assert.deepEqual(kinds("a.tsx", '<Button size="s">it\'s</Button>')[0]!.slice(0, 3), ["tag:<Button", "attribute:size", 'string:"s"']);
  const big = new Highlighted("let a = 1;\n".repeat(100_000), "a.js");
  const start = performance.now();
  big.tokens(99_999);
  assert.ok(performance.now() - start < 2000);
});

test("a request shows every field, the important ones first, and nothing hidden", () => {
  const long = "x".repeat(50_000);
  assert.deepEqual(inputParts({ description: "why", timeout: 5, command: long }), [
    { label: "Command", text: long },
    { label: "Explanation", text: "why" },
    { label: "timeout", text: "5" },
  ]);
  assert.deepEqual(inputParts({ replace_all: true, old_string: "a", new_string: "", file_path: "/f" }).map((p) => `${p.label}: ${p.text}`), [
    "File: /f",
    "Text to take out: a",
    "Text to put in: (empty)",
    "Where: Everywhere this text is found in the file",
  ]);
  assert.deepEqual(inputParts({ odd_field: { a: [1] } }), [{ label: "odd field", text: '{\n  "a": [\n    1\n  ]\n}' }]);
  assert.equal(visible("ls\u202e x\u200b\n\ty"), "ls[hidden character 202E] x[hidden character 200B]\n\ty");
  assert.equal(visible("safe\rrm"), "safe[hidden character 000D]rm");
  assert.equal(visible("héllo 日本 👍 ⚠\ufe0f"), "héllo 日本 👍 ⚠\ufe0f");
});

test("tools are named in words", () => {
  assert.equal(toolTitle("Bash", { command: "a\n  b" }), "Command: a b");
  assert.equal(toolTitle("Read", {}), "Tool: Read");
  assert.equal(toolTitle("Read", { file_path: "/x/copy/src/a.ts" }, "/x/copy"), "Read src/a.ts");
  const thrown = "/private/tmp/claude-501/-Users-me-shop/a1-b2/scratchpad/part.md";
  assert.equal(toolTitle("Write", { file_path: thrown }), "Write the temporary file part.md");
  assert.equal(toolTitle("Write", { file_path: "/x/scratchpad/part.md" }), "Write /x/scratchpad/part.md", "a folder of the project with that name");
  assert.equal(toolTitle("mcp__jira__get_issue", {}), "Tool: get_issue (from jira)");
  assert.equal(toolTitle("mcp__jira__ticket", { key: "APP-1" }), "Read the ticket APP-1");
  assert.equal(toolTitle("mcp__user__app_look", {}), "Look up what this app can do");
  assert.equal(toolTitle("mcp__user__workflows", { run: ["ci.yml", "lint.yml"] }), "Run the workflows ci.yml, lint.yml");
  assert.deepEqual([{}, { read: "step 2" }, { find: "separator" }].map((i) => toolTitle("mcp__user__chat_notes", i)), ["Look up what was decided, planned and added in this chat", "Look again at step 2", "Look in other chats of this repo for separator"]);
});

test("a button's work starts once; after a failure it can be tried again", async () => {
  const action = new Action();
  let calls = 0;
  let fail!: (err: Error) => void;
  const first = action.run(() => (calls++, new Promise((_, reject) => (fail = reject))));
  await action.run(async () => calls++);
  assert.deepEqual([calls, action.getState().phase], [1, "busy"]);
  fail(new RequestError({ code: "busy", message: "Wait." }));
  await first;
  assert.deepEqual(action.getState(), { phase: "ready", error: "Wait." });
  await action.run(async () => calls++);
  await action.run(async () => calls++);
  assert.deepEqual([calls, action.getState()], [2, { phase: "done", error: null }]);
  const undo = new Action({ again: true });
  await undo.run(async () => calls++);
  await undo.run(async () => calls++);
  assert.deepEqual([calls, undo.getState().phase], [4, "ready"]);
});

test("one card for an artifact and all its changes in an answer; a helper's stands beside the helper", () => {
  const id = "0b2f7c1e-1111-4222-8333-444455556666";
  const call = (name: string, runId: string, tool: string, input: object, output: string | null, more: Partial<Item> = {}) => item(name, runId, "tool_call", { payload: { tool: `mcp__Artifacts__${tool}`, input, output } as Item["payload"], ...more });
  const items = [
    call("a", "1", "create", { title: "Sales" }, `Made. Its id is ${id}, this is version 1.`),
    item("t", "1", "assistant_message"),
    call("b", "1", "update", { id }, "Changed."),
    call("c", "1", "read", { id }, "Sales"),
    call("d", "1", "create", {}, "Give it a name.", { status: "failed" }),
    call("e", "2", "update", { id }, "Changed."),
    item("h", "2", "subagent"),
    call("f", "2", "create", { title: "Flow" }, null, { status: "running", parentItemId: "h" }),
  ];
  const rows = timeline(items, [run("1", "completed"), run("2", "completed")]);
  assert.deepEqual(rows.map((r) => (r.kind === "artifact" ? `${r.title} ${r.id === null ? "new" : "known"} ${r.key}` : r.kind)), ["text", "Sales known b", "work", "used", " known e", "helper", "Flow new f"]);
});

test("a helper's rules and skills: those it opened and those it was shown, each once", () => {
  const step = (id: string, name: string, more: object = {}, input: object = {}, patch: Partial<Item> = {}) => ({ item: item(id, "1", "tool_call", { payload: { tool: name, input, output: "", truncated: false, ...more }, ...patch }), asked: null });
  assert.deepEqual(
    wentBy([
      step("a", "Skill", {}, { skill: "z7:add-handler" }),
      step("b", "Read", { page: "Tests, Add handler" }),
      step("c", "Edit", { rules: ["Tests", "Ledger of shop"] }),
      step("d", "Skill", {}, { skill: "z7:gone" }, { status: "failed" }),
      step("e", "Read", {}, { file_path: "/shop/a.ts" }),
    ]),
    ["Add handler", "Tests", "Ledger of shop"],
  );
  assert.equal(toolTitle("Skill", { skill: "z7:add-handler" }), "Open skill add-handler");
});

test("timeline: an answer that ended early says who ended it", () => {
  const says = (patch: Partial<Run>, ...more: Item[]) => timeline([item("u", "1", "user_message"), ...more], [run("1", "interrupted", patch)]).flatMap((r) => (r.kind === "note" && r.key.endsWith(":note") ? [r.text] : []));
  const line = item("n", "1", "notice", { text: "The app was closed." });
  const stopped = { stopRequestedAt: "2026-01-01T00:00:00.000Z" as Run["stopRequestedAt"] };
  assert.deepEqual([says(stopped), says(stopped, line), says({}, line), says({})], [["You stopped this answer."], ["You stopped this answer."], [], ["This answer was cut off."]]);
});

test("timeline: a flagged message is said once: in its place when it was taken out, else at the end", () => {
  const says = (first: Item) => timeline([first], [run("1", "failed", { errorClass: "flagged", errorText: "It was flagged." })]).filter((r) => r.kind === "note" && r.key.endsWith(":note")).length;
  assert.deepEqual([says(item("u", "1", "user_message")), says(item("u", "1", "notice", { text: "Not kept.", payload: { flagged: true } as never }))], [1, 0]);
});

test("pictures in the text: only those of the chat's folder", () => {
  assert.deepEqual(["shots/a.png", "./shots/my%20a.png", "/w/shop/a.png", "100%.png"].map((s) => picturePath(s, "/w/shop")), ["shots/a.png", "shots/my a.png", "a.png", "100%.png"]);
  assert.deepEqual(["/etc/a.png", "../a.png", "a/%2e%2e/b.png", "https://a.b/p.png", "//a.b/p.png", "data:image/png;base64,AA", "~/a.png", ""].map((s) => picturePath(s, "/w/shop")), Array(8).fill(null));
});

test("timeline: stopped twice without a word in between is told once", () => {
  const stopped = (id: string) => run(id, "interrupted", { stopRequestedAt: "2026-01-01T00:00:00.000Z" as Run["stopRequestedAt"] });
  const notes = (items: Item[]) => timeline(items, [stopped("1"), stopped("2")]).filter((r) => r.kind === "note").length;
  assert.equal(notes([item("u", "1", "user_message")]), 1);
  assert.equal(notes([item("u", "1", "user_message"), item("a", "2", "assistant_message", { text: "Hm" })]), 2);
});

test("the chat beside the code is kept in the address, also while the other page is looked at", () => {
  const both = readChatView("?page=code&beside=1&open=a.ts");
  assert.equal(both.beside, true);
  assert.equal(chatViewHref("t", both), "/chat/t?page=code&beside=1&open=a.ts");
  assert.equal(readChatView(chatViewHref("t", { ...both, page: "agent" }).split("?")[1]!).beside, true);
  assert.equal(chatViewHref("t", { ...both, beside: false }), "/chat/t?page=code&open=a.ts");
});
