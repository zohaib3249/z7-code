import { test } from "node:test";
import assert from "node:assert/strict";
import type { Item, Run } from "../../../shared/protocol.ts";
import type { ThreadData } from "../rpc/threadStore.ts";
import { beginning, isWhole, NOTHING, rowsOf } from "./loaded.ts";

const run = (n: number, more: Partial<Run> = {}) => ({ id: `r${n}`, ordinal: n, userItemId: `u${n}`, source: "user", mode: "auto", status: "completed", undoneAt: null, stopRequestedAt: null, errorText: null, errorClass: null, usage: null, model: null, ...more }) as unknown as Run;
const item = (n: number, id: string, at: number, more: Partial<Item> = {}) => ({ id, runId: `r${n}`, position: n * 100 + at, type: "assistant_message", status: "completed", text: id, parentItemId: null, nativeId: null, payload: {}, createdAt: "", ...more }) as unknown as Item;
const turn = (n: number, payload: object = {}) => [item(n, `u${n}`, 1, { type: "user_message", payload } as Partial<Item>), item(n, `a${n}`, 2)];
const chat = (items: Item[], runs: Run[], more: Partial<ThreadData> = {}) => ({ items, runs, checkpoints: [], cursor: "c", whole: 0, from: 0, agents: [], ...more }) as unknown as ThreadData;

test("a chat is drawn from where something began, never from the middle of a job, a talk or a row of looks", () => {
  const all = [1, 2, 3].flatMap((n) => turn(n));
  const from = (runs: Run[], whole: number, items = all) => beginning(chat(items, runs, { whole }));
  const plain = [run(1), run(2), run(3)];
  assert.deepEqual([from(plain, 0), from(plain, 201), from(plain, 202), from(plain, 302), from(plain, NOTHING)], [0, 201, 301, null, null]);
  assert.equal(from([run(1), run(2), run(3, { source: "auto" })], 301), null, "it went on by itself");
  assert.equal(from([run(1), run(2, { mode: "brainstorm" }), run(3, { mode: "brainstorm" })], 202), null);
  assert.equal(from([run(1), run(2, { mode: "plan" }), run(3, { mode: "brainstorm" })], 202), 301);
  assert.equal(from(plain, 202, [...turn(1), ...turn(2), ...turn(3, { later: { id: "x" } })]), null, "how often it looked is told in one line");
});

test("an answer is whole with its first message, or with something from before it", () => {
  const runs = [run(1), run(2)];
  const items = [...turn(1), ...turn(2)];
  const whole = (at: number) => isWhole({ items, runs, whole: at }, runs[1]!);
  assert.deepEqual([whole(0), whole(102), whole(201), whole(202)], [true, true, true, false]);
});

test("one that is only here because it is not finished is not drawn beside the newest", () => {
  const agent = item(1, "old", 5, { type: "subagent", status: "running", payload: { title: "Coder" } } as Partial<Item>);
  assert.deepEqual(rowsOf(chat([agent, ...turn(3)], [run(1), run(2), run(3)], { whole: 301, from: 301 })).map((r) => r.key), ["u3", "a3", "r3:used"]);
});

test("a letter to an agent from further back is a letter, with its name", () => {
  const agent = item(1, "old", 5, { type: "subagent", payload: { title: "Coder", who: "Maya", task: "x", agentId: "g1" } } as Partial<Item>);
  const letter = item(3, "letter", 5, { type: "tool_call", payload: { tool: "SendMessage", input: { to: "g1", message: "Hello" }, output: "", truncated: false } } as Partial<Item>);
  const talk = rowsOf(chat([...turn(3), letter], [run(1), run(2), run(3)], { whole: 301, from: 301, agents: [agent] })).find((r) => r.kind === "talk");
  assert.match(talk!.letters[0]!.to, /Maya/);
});
