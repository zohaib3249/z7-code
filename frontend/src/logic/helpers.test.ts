import { test } from "node:test";
import assert from "node:assert/strict";
import type { HelperLine, HelperNote, Item } from "../../../shared/protocol.ts";
import { boxText, helperRows, inTree, mainAgent, noteText, oneEach, oneOf, taskText, usedText } from "./helpers.ts";

const line = (id: string, state: HelperLine["state"]): HelperLine => ({ id, parentId: null, askId: "m", name: "coder", title: "Coder", task: "", model: null, woken: false, before: null, asked: [], told: [], state, startedAt: "2026-12-23T10:00:00.000Z", endedAt: state === "done" ? "2026-12-23T10:02:00.000Z" : null, tokens: state === "done" ? 12_400 : null, dollars: null, files: [] });

test("those that work stand first; how long and how much", () => {
  assert.deepEqual(inTree([line("a", "done"), line("b", "working"), line("c", "stopped"), line("d", "needs")]).map((r) => r.helper.id), ["b", "d", "c", "a"]);
  assert.deepEqual(inTree([line("a", "done"), line("b", "done"), { ...line("a1", "done"), parentId: "a" }, { ...line("a2", "working"), parentId: "a1" }]).map((r) => [r.helper.id, r.by?.id ?? null, r.depth]), [["a", null, 0], ["a1", "a", 1], ["a2", "a1", 2], ["b", null, 0]], "under the one that started it, up as long as one of them works");
  const now = Date.parse("2026-12-23T10:00:40.000Z");
  assert.deepEqual([line("a", "done"), line("b", "working"), line("c", "stopped")].map((h) => usedText(h, now)), ["2 min, 12.4k tokens", "40 s", ""]);
  assert.equal(usedText({ ...line("b", "working"), startedAt: new Date(now + 5_000).toISOString() }, now), usedText({ ...line("b", "working"), startedAt: new Date(now).toISOString() }, now), "never less than nothing");
});

test("resumed is the same agent: once in the list, all its time and cost together, found by any of its times", () => {
  const time = (id: string, before: string | null, min: number, state: HelperLine["state"], more: Partial<HelperLine> = {}): HelperLine => ({ ...line(id, state), before, woken: before !== null, task: id, startedAt: `2026-12-23T10:${min}:00.000Z`, endedAt: state === "working" ? null : `2026-12-23T10:${min + 2}:00.000Z`, tokens: state === "working" ? null : 1000, dollars: state === "working" ? null : 1, files: ["a.ts", `${id}.ts`], ...more });
  const all = [time("a", null, 10, "done"), time("other", null, 12, "done"), { ...line("kid", "done"), parentId: "a" }, time("a2", "a", 20, "stopped"), time("no", "a2", 25, "failed", { refused: true }), time("a3", "a2", 30, "working")];
  const [a] = inTree(all);
  assert.deepEqual(inTree(all).map((r) => [r.helper.id, r.by?.id ?? null]), [["a3", null], ["kid", "a3"], ["other", null]]);
  assert.deepEqual([a!.helper.state, a!.helper.tokens, a!.helper.dollars, a!.helper.files, a!.helper.times.map((t) => t.id)], ["working", 2000, 2, ["a.ts", "a2.ts", "a3.ts"], ["a", "a2", "a3"]]);
  assert.equal(taskText(a!.helper), "Resumed 2 times, last: a3");
  assert.equal(taskText(oneEach(all.slice(0, 4)).at(-1)!), "Resumed: a2");
  assert.equal(usedText(a!.helper, Date.parse("2026-12-23T10:33:00.000Z")), "7 min, 2k tokens", "without what lies between");
  assert.deepEqual(["a", "a2", "no", "a3", "other", "gone"].map((id) => oneOf(all, id)?.id ?? null), ["a3", "a3", "a3", "a3", "other", null]);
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
  const note: HelperNote = { id: "n", helperId: "h", text: "Shorter", state: "read", at: "2026-12-23T10:00:03.500Z" };
  const rows = helperRows(items, "h", [note], true);
  assert.deepEqual(rows.map((r) => [r.kind, r.key]), [["text", "s1"], ["user", "n"], ["ask", "a"]], "its last words are its answer");
  assert.deepEqual(rows[1]!.kind === "user" && rows[1]!.item.payload, { note: "Read" });
  assert.deepEqual(helperRows(items, "gone", [note], true), []);
});

test("what happens with a message is said before and after", () => {
  assert.match(noteText({ state: "waits" }, true), /next step/);
  assert.match(noteText({ state: "passed on" }, false), /main agent/);
  assert.match(boxText(line("a", "done")).hint, /is done.*resumes it with your message/);
  assert.equal(boxText(line("a", "working")).send, "Send");
});

test("the chat's own agent goes by who really answers", () => {
  const name = (model: string, agentType: string | null, title?: string) => mainAgent({ model, agentType, agentSnapshot: title === undefined ? null : { title } } as Parameters<typeof mainAgent>[0]);
  assert.deepEqual([name("opus", "lead"), name("opus", null), name("opus", "coder", "Coder")], ["Team", "Claude", "Coder"]);
  assert.deepEqual([name("opencode:opencode/big-pickle", "lead"), name("opencode:x", null), name("opencode:x", "coder", "Coder")], ["OpenCode", "OpenCode", "Coder"]);
});
