import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageMapper } from "../providers/claude/mapMessages.ts";
import type { ProviderEvent } from "../providers/types.ts";
import type { HelperPayload, ToolPayload } from "./types.ts";
import { recordedTurnId, recordedTurns } from "../test/recording.ts";
import { MAX_TOOL_OUTPUT, ProviderItems, runEnd, type ItemOp } from "./itemsFromProvider.ts";

const RUN = { id: "run-1", threadId: "t1" };

function opsOf(events: ProviderEvent[]): ItemOp[] {
  const items = new ProviderItems(RUN);
  return events.flatMap((e) => items.apply(e));
}

function recordedEvents(n: number): ProviderEvent[] {
  const turn = recordedTurns()[n]!;
  const mapper = new MessageMapper();
  mapper.startTurn(recordedTurnId(turn));
  return turn.flatMap((m) => mapper.map(m));
}

test("recorded file read → one tool item that completes, then one message", () => {
  const read = { id: "run-1:toolu_9", threadId: "t1", runId: "run-1", type: "tool_call", nativeId: "toolu_9", text: null };
  const input = { file_path: "/repo/note.txt" };
  const message = { id: "run-1:msg_29:text:0", threadId: "t1", runId: "run-1", type: "assistant_message", nativeId: "msg_29:text:0" };
  assert.deepEqual(opsOf(recordedEvents(0)), [
    { op: "save", item: { ...read, status: "running", payload: { tool: "Read", input, output: null, truncated: false } } },
    { op: "save", item: { ...read, status: "completed", payload: { tool: "Read", input, output: "1\tThe word is: teapot\n2\t", truncated: false } } },
    { op: "append", target: message, text: "teapot" },
    { op: "finish", target: message, status: "completed", text: "teapot" },
  ]);
});

test("recorded refused command → a failed command item with the command as its text", () => {
  const saves = opsOf(recordedEvents(1)).filter((o) => o.op === "save");
  assert.deepEqual(saves.map((o) => [o.item.type, o.item.status, o.item.text]), [
    ["command", "running", "touch made.txt"],
    ["command", "failed", "touch made.txt"],
  ]);
});

test("tool kinds: edits, to-do list, anything else", () => {
  const start = (name: string, input: Record<string, unknown>) => {
    const [o] = opsOf([{ type: "tool.started", toolUseId: "x", name, input }]);
    assert.ok(o?.op === "save");
    return [o.item.type, o.item.text ?? null, o.item.payload];
  };
  for (const tool of ["Edit", "Write", "NotebookEdit"]) {
    assert.deepEqual(start(tool, { file_path: "/a.ts" }).slice(0, 2), ["file_change", "/a.ts"], tool);
  }
  assert.deepEqual(start("NotebookEdit", { notebook_path: "/a.ipynb" })[1], "/a.ipynb");
  assert.deepEqual(start("TodoWrite", { todos: [{ content: "one", status: "in_progress", activeForm: "doing" }] }), ["todo_list", null, { todos: [{ text: "one", status: "in_progress" }] }]);
  assert.deepEqual(start("TodoWrite", { todos: "broken" })[2], { todos: [] });
  assert.equal(start("WebFetch", { url: "x" })[0], "tool_call");
  assert.deepEqual(start("Agent", { prompt: "x", description: "Look", subagent_type: "Explore" }), ["subagent", "Look", { name: "Explore", title: "Searcher", who: "Look", task: "Look", prompt: "x", result: null, lastAction: null, actions: 0, dollars: null }]);
});

test("a to-do list keeps its list when the tool finishes", () => {
  const ops = opsOf([
    { type: "tool.started", toolUseId: "x", name: "TodoWrite", input: { todos: [{ content: "one", status: "pending" }] } },
    { type: "tool.done", toolUseId: "x", output: "ok", isError: false },
  ]);
  assert.equal(ops.length, 1);
  assert.ok(ops[0]?.op === "save" && ops[0].item.status === "completed");
  assert.deepEqual(ops[0].item.payload, { todos: [{ text: "one", status: "pending" }] });
});

test("a helper is one line; what it says and does hangs below it; it fails or is stopped with the answer", () => {
  const call = { type: "tool.started", toolUseId: "h", name: "Agent", input: { description: "Find it", prompt: "Look for it", subagent_type: "points-investigator" } } as const;
  const items = new ProviderItems({ id: "r1", threadId: "t1" }, { titleOf: () => "Points investigator" });
  const saves = (ops: ItemOp[]) => ops.map((o) => (o.op === "save" ? [o.item.id, o.item.parentItemId ?? null, o.item.status, o.item.type] : []));
  items.apply(call);
  const step = items.apply({ type: "tool.started", toolUseId: "c", name: "Bash", input: { command: "ls -la\nx" }, parent: "h" });
  assert.deepEqual(saves(step), [["r1:h", null, "running", "subagent"], ["r1:c", "r1:h", "running", "command"]]);
  assert.ok(step[0]?.op === "save");
  assert.deepEqual({ ...(step[0].item.payload as HelperPayload) }, { name: "points-investigator", title: "Points investigator", who: "It", task: "Find it", prompt: "Look for it", result: null, lastAction: "Runs ls -la", actions: 1, dollars: null });
  assert.deepEqual(saves(items.apply({ type: "message.done", itemId: "m:text:0", text: "Hm", parent: "h" })), [["r1:m:text:0", "r1:h", "completed", "assistant_message"]]);
  assert.deepEqual(items.apply({ type: "tool.started", toolUseId: "td", name: "TodoWrite", input: { todos: [] }, parent: "h" }).length, 2, "its own list is not the chat's");
  const [done] = items.apply({ type: "tool.done", toolUseId: "h", output: "Found it.\nagentId: a1 (use SendMessage)\n<usage>total_tokens: 5</usage>", isError: false });
  assert.ok(done?.op === "save" && done.item.status === "completed");
  assert.equal((done.item.payload as HelperPayload).result, "Found it.");
  items.apply({ ...call, toolUseId: "framed" });
  const [framed] = items.apply({ type: "tool.done", toolUseId: "framed", output: "  \n<tools-used-before-summary>Bash</tools-used-before-summary>\n  \n[Subagent hand-back] The text below is the final report. The report follows:\n  Found:\n  \n  - a\n    - b", isError: false });
  assert.equal(framed?.op === "save" && (framed.item.payload as HelperPayload).result, "Found:\n\n- a\n  - b", "only what the helper wrote");
  const [cost] = items.apply({ type: "helper.cost", toolUseId: "h", dollars: 0.12 });
  assert.ok(cost?.op === "save" && (cost.item.payload as HelperPayload).dollars === 0.12);
  items.apply({ ...call, toolUseId: "h2" });
  assert.ok(saves(items.closeOpen("cancelled")).some(([id, , status]) => id === "r1:h2" && status === "cancelled"));
});

test("the main agent waits for those it started until it says something, and a helper for its own", () => {
  const items = new ProviderItems({ id: "r", threadId: "t" }, { titleOf: (n) => n });
  const start = (id: string, name: string, description: string, parent?: string) => items.apply({ type: "tool.started", toolUseId: id, name: "Agent", input: { subagent_type: name, description, prompt: "x" }, ...(parent === undefined ? {} : { parent }) });
  const done = (id: string) => items.apply({ type: "tool.done", toolUseId: id, output: "ok", isError: false });
  const action = (ops: ItemOp[], id: string) => ops.flatMap((o) => (o.op === "save" && o.item.id === `r:${id}` ? [(o.item.payload as HelperPayload).lastAction] : [])).at(-1);
  start("a", "Coder", "Refund fix: go");
  start("b", "Tester", "Parcels: go");
  assert.deepEqual(items.waitsFor(), [], "it still does something");
  items.apply({ type: "main.rests" });
  assert.deepEqual(items.waitsFor(), ["Coder: Refund fix", "Tester: Parcels"]);
  assert.equal(action(start("c", "Tester", "Login: go", "a"), "a"), "Waits for Tester: Login");
  assert.equal(action(start("d", "Tester", "Sign up: go", "a"), "a"), "Waits for 2 agents");
  assert.equal(action(done("c"), "a"), "Waits for Tester: Sign up");
  assert.equal(action(done("d"), "a"), null);
  items.apply({ type: "tool.started", toolUseId: "x", name: "Read", input: { file_path: "a" }, parent: "a" });
  done("b");
  assert.deepEqual(items.waitsFor(), ["Coder: Refund fix"]);
  items.apply({ type: "text.delta", itemId: "m", text: "Well" });
  assert.deepEqual(items.waitsFor(), []);
});

test("a page of the team that is read is called by its name", () => {
  const items = new ProviderItems({ id: "r", threadId: "t" }, { pageOf: (path) => (path.endsWith("ledger.md") ? "Ledger of shop" : null) });
  const page = (path: string) => {
    const [op] = items.apply({ type: "tool.started", toolUseId: path, name: "Read", input: { file_path: path } });
    return op?.op === "save" ? (op.item.payload as { page?: string }).page : null;
  };
  assert.deepEqual([page("/rules/ledger.md"), page("/shop/a.ts")], ["Ledger of shop", undefined]);
});

test("long tool output is cut and marked", () => {
  const ops = opsOf([
    { type: "tool.started", toolUseId: "x", name: "Bash", input: { command: "big" } },
    { type: "tool.done", toolUseId: "x", output: "a".repeat(MAX_TOOL_OUTPUT + 1), isError: false },
  ]);
  assert.ok(ops[1]?.op === "save");
  const payload = ops[1].item.payload as { output: string; truncated: boolean };
  assert.equal(payload.output.length, MAX_TOOL_OUTPUT);
  assert.equal(payload.truncated, true);
});

test("empty thinking makes no item; an abandoned reply is cancelled with no text", () => {
  assert.deepEqual(opsOf([{ type: "thinking.done", itemId: "a:thinking:0", text: "" }]), []);
  const ops = opsOf([{ type: "text.delta", itemId: "a:text:0", text: "The ans" }, { type: "item.abandoned", itemId: "a:text:0" }]);
  assert.ok(ops[1]?.op === "finish");
  assert.deepEqual([ops[1].status, ops[1].text], ["cancelled", ""]);
});

test("closeOpen ends what the turn left open, once; finished items are not touched", () => {
  const items = new ProviderItems(RUN);
  const events: ProviderEvent[] = [
    { type: "text.delta", itemId: "a:text:0", text: "done" },
    { type: "message.done", itemId: "a:text:0", text: "done" },
    { type: "tool.started", toolUseId: "ok", name: "Bash", input: { command: "ls" } },
    { type: "tool.done", toolUseId: "ok", output: "a", isError: false },
    { type: "tool.started", toolUseId: "x", name: "Bash", input: { command: "sleep" } },
    { type: "text.delta", itemId: "b:text:0", text: "half" },
  ];
  events.forEach((e) => items.apply(e));
  const ops = items.closeOpen("failed");
  assert.deepEqual(ops.map((o) => (o.op === "save" ? [o.item.id, o.item.status] : o.op === "finish" ? [o.target.id, o.status, o.text] : [])), [
    ["run-1:x", "failed"],
    ["run-1:b:text:0", "failed", undefined], // undefined = keep the text so far
  ]);
  assert.deepEqual(items.closeOpen("failed"), []);
});

test("turn.done → how the run ends", () => {
  assert.deepEqual(runEnd({ type: "turn.done", turnId: "r", status: "completed" }), { status: "completed", errorClass: null, errorText: null, usageLimitResetAt: null });
  assert.deepEqual(runEnd({ type: "turn.done", turnId: "r", status: "failed", failure: { kind: "usage_limit", message: "m", resetAt: "2026-12-22T10:00:00.000Z" } }), {
    status: "failed", errorClass: "usage_limit", errorText: "m", usageLimitResetAt: "2026-12-22T10:00:00.000Z",
  });
});

test("a change that waits until the rules are read is shown as reading them; one that went through names them", () => {
  const items = new ProviderItems({ id: "r", threadId: "t" }, { givenWith: (id) => (id === "x" ? null : { titles: ["Tests", "Add handler"], stopped: id === "s" }) });
  const done = (id: string, isError: boolean) => {
    items.apply({ type: "tool.started", toolUseId: id, name: "Edit", input: { file_path: "/shop/a_test.py" } });
    const [op] = items.apply({ type: "tool.done", toolUseId: id, output: "o", isError });
    if (op?.op !== "save") return null;
    const { tool, page, rules } = op.item.payload as ToolPayload;
    return [op.item.type, op.item.status, tool, page, rules];
  };
  assert.deepEqual(done("s", true), ["tool_call", "completed", "Read", "Tests, Add handler", undefined]);
  assert.deepEqual(done("n", false), ["file_change", "completed", "Edit", undefined, ["Tests", "Add handler"]]);
  assert.deepEqual(done("x", true), ["file_change", "failed", "Edit", undefined, undefined], "any other failure stays one");
});
