import { test } from "node:test";
import assert from "node:assert/strict";
import type { HelperLine, Item } from "../../../shared/protocol.ts";
import { boxText, helperRows } from "./helpers.ts";
import { lastWord, lettersOf } from "./letters.ts";
import { timeline, type TimelineRow } from "./timeline.ts";

let n = 0;
const item = (id: string, type: Item["type"], payload: object, more: Partial<Item> = {}): Item => ({ id, threadId: "t", runId: "r", position: ++n, type, status: "completed", nativeId: null, parentItemId: null, text: null, payload: payload as Item["payload"], createdAt: new Date(n * 1000).toISOString(), updatedAt: "", ...more });
const coder = (id: string, status: Item["status"], more: object = {}) => item(id, "subagent", { name: "coder", title: "Coder", task: "The export", prompt: "", result: null, lastAction: null, actions: 1, dollars: null, agentId: "ag1", ...more }, { status });
const writes = (id: string, message: string, more: object = {}, status: Item["status"] = "completed") => item(id, "tool_call", { tool: "SendMessage", input: { to: "ag1", agent: "coder", message }, output: "", truncated: false, ...more }, { status });
const asks = (id: string, question: string, status: Item["status"] = "completed") => item(id, "tool_call", { tool: "mcp__user__ask_main", input: { question }, output: "", truncated: false }, { status, parentItemId: "h" });
const said = (rows: readonly TimelineRow[]) => rows.flatMap((r) => (r.kind === "talk" ? r.letters.map((l) => [l.from, l.to, l.text, l.state]) : [[r.kind]]));

test("in the chat: who wrote to whom, whether it is there, and the answer", () => {
  const items = [coder("h", "running"), writes("m1", "Tabs", { arrived: true }), asks("q1", "Comma?"), writes("m2", "Semicolon"), asks("q2", "Colour?", "running"), writes("no", "Refused", {}, "failed")];
  assert.deepEqual(said(timeline(items, [])), [
    ["helper"],
    ["Main agent", "Coder", "Tabs", "Read"],
    ["Coder", "Main agent", "Comma?", "Answered"],
    ["Main agent", "Coder", "Semicolon", "Sent. It reads this at its next step"],
    ["Coder", "Main agent", "Colour?", "Waits for the answer"],
    ["work"],
  ]);
  assert.deepEqual(said(helperRows(items, "h", [], true)).map((r) => r[2]), ["Tabs", "Comma?", "Semicolon", "Colour?"], "the same in the open agent");
});

test("one that is over: not read, no answer; woken with it is an answer, and the new start is no letter", () => {
  const over = [coder("h", "completed"), asks("q1", "Comma?"), writes("m1", "Too late")];
  assert.deepEqual([...lettersOf(over).values()].map((l) => [l.state, l.open]), [["Answered", false], ["Not read. The agent ended before that", false]]);
  assert.equal(lettersOf([coder("h", "completed"), asks("q1", "Comma?")]).get("q1")!.state, "No answer yet");
  const woken = [coder("h", "completed"), asks("q1", "Comma?"), coder("h2", "running", { woken: true })];
  const two = [coder("h", "running"), coder("k", "running", { agentId: "ag2", task: "The page" }), asks("q1", "Comma?")];
  assert.equal(lettersOf(two).get("q1")!.from, "Coder, The export", "two of a kind are told apart");
  assert.deepEqual([...lettersOf(woken)].map(([id, l]) => [id, l.state]), [["q1", "Answered"]]);
});

test("one line in the graph; the box says that one which waits reads at once", () => {
  const line = { title: "Coder", asked: [], told: [], state: "working" } as Pick<HelperLine, "title" | "asked" | "told" | "state">;
  const waits = { ...line, told: [{ text: "Tabs", read: true }], asked: [{ question: "Comma?", answer: null, waits: true }] };
  assert.deepEqual([lastWord(line), lastWord(waits), lastWord({ ...line, told: [{ text: "Tabs", read: false }] }), lastWord({ ...line, told: [{ text: "Tabs", read: true }] }), lastWord({ ...line, state: "done", asked: [{ question: "Comma?", answer: "Yes", waits: false }] })], [null, "Asks the main agent: Comma?", "Main agent, on its way: Tabs", "Main agent: Tabs", "Main agent answered: Yes"]);
  assert.match(boxText(waits).hint, /reads your message right away/);
});

test("agents have a name, and an answer stands under its question, also when the main agent did something in between", () => {
  const items = [coder("h", "running", { who: "Maya" }), asks("q1", "Comma?"), item("s", "command", { tool: "Bash", input: { command: "ls" }, output: "", truncated: false }), writes("m1", "Semicolon"), writes("m2", "And tabs")];
  const rows = timeline(items, []);
  assert.deepEqual(rows.map((r) => (r.kind === "talk" ? r.letters.map((l) => [l.from, l.text, l.answers]) : r.kind)), [
    "helper",
    [["Coder: Maya", "Comma?", null], ["Main agent", "Semicolon", "q1"]],
    "work",
    [["Main agent", "And tabs", null]],
  ]);
});
