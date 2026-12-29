import { test } from "node:test";
import assert from "node:assert/strict";
import type { HelperLine, HelperNote, Item } from "../../../shared/protocol.ts";
import { agentTitle, boxText, helperRows, inTree, mainAgent, noteText, usedText } from "./helpers.ts";

const line = (id: string, state: HelperLine["state"]): HelperLine => ({ id, parentId: null, askId: "m", name: "coder", title: "Coder", task: "", woken: false, asked: [], told: [], state, startedAt: "2026-12-23T10:00:00.000Z", endedAt: state === "done" ? "2026-12-23T10:02:00.000Z" : null, tokens: state === "done" ? 12_400 : null, dollars: null, files: [] });

test("those that work stand first; how long and how much", () => {
  assert.deepEqual(inTree([line("a", "done"), line("b", "working"), line("c", "stopped"), line("d", "needs")]).map((r) => r.helper.id), ["b", "d", "c", "a"]);
  assert.deepEqual(inTree([line("a", "done"), line("b", "done"), { ...line("a1", "done"), parentId: "a" }, { ...line("a2", "working"), parentId: "a1" }]).map((r) => [r.helper.id, r.by?.id ?? null, r.depth]), [["a", null, 0], ["a1", "a", 1], ["a2", "a1", 2], ["b", null, 0]], "under the one that started it, up as long as one of them works");
  const now = Date.parse("2026-12-23T10:00:40.000Z");
  assert.deepEqual([line("a", "done"), line("b", "working"), line("c", "stopped")].map((h) => usedText(h, now)), ["2 min, 12.4k tokens", "40 s", ""]);
});

test("one agent as a chat: only its own steps, what it asked, and what the user wrote at its place", () => {
  let n = 0;
  const item = (id: string, type: Item["type"], more: Partial<Item> = {}): Item => ({ id, threadId: "t", runId: "r", position: ++n, type, status: "completed", nativeId: null, parentItemId: null, text: null, payload: {}, createdAt: `2026-12-23T10:00:0${n}.000Z`, updatedAt: "", ...more });
  const items = [
    item("u", "user_message", { text: "Do it" }),
    item("h", "subagent", { payload: { result: "All good." } }),
    item("s1", "assistant_message", { parentItemId: "h", text: "I look." }),
    item("s2", "command", { parentItemId: "h", nativeId: "c", status: "running", payload: { tool: "Bash", input: { command: "rm x" } } }),
    item("x", "assistant_message", { text: "Not its own" }),
    item("a", "approval_request", { nativeId: "c", status: "pending", payload: { tool: "Bash", input: {} } }),
    item("b", "approval_request", { nativeId: "other", status: "pending", payload: { tool: "Bash", input: {} } }),
    item("s3", "assistant_message", { parentItemId: "h", text: "All good." }),
  ];
  const note: HelperNote = { id: "n", text: "Shorter", state: "read", at: "2026-12-23T10:00:03.500Z" };
  const rows = helperRows(items, "h", [note], true);
  assert.deepEqual(rows.map((r) => [r.kind, r.key]), [["text", "s1"], ["user", "n"], ["ask", "a"]], "its last words are its answer");
  assert.deepEqual(rows[1]!.kind === "user" && rows[1]!.item.payload, { note: "Read" });
  assert.deepEqual(helperRows(items, "gone", [note], true), []);
});

test("what happens with a message is said before and after", () => {
  assert.match(noteText({ state: "waits" }, true), /next step/);
  assert.match(noteText({ state: "passed on" }, false), /main agent/);
  assert.match(boxText(line("a", "done")).hint, /can't read any more.*main agent/);
  assert.equal(boxText(line("a", "working")).send, "Send");
});

test("the chat's own agent goes by who really answers", () => {
  const name = (model: string, agentType: string | null, title?: string) => mainAgent({ model, agentType, agentSnapshot: title === undefined ? null : { title } } as Parameters<typeof mainAgent>[0]);
  assert.deepEqual([name("opus", "lead"), name("opus", null), name("opus", "coder", "Coder")], ["Team", "Claude", "Coder"]);
  assert.deepEqual([name("opencode:opencode/big-pickle", "lead"), name("opencode:x", null), name("opencode:x", "coder", "Coder")], ["OpenCode", "OpenCode", "Coder"]);
});

test("an agent's name in the line that says who took over", () => {
  assert.deepEqual(["lead", "planner", "ui-designer", "module-writer"].map(agentTitle), ["Team", "Planner", "UI designer", "Module writer"]);
});
