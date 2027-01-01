import { test } from "node:test";
import assert from "node:assert/strict";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { recordedTurnId, recordedTurns } from "../../test/recording.ts";
import type { ProviderEvent } from "../types.ts";
import { MessageMapper } from "./mapMessages.ts";

/** Join neighbouring deltas so the expected list stays readable. */
function compact(events: ProviderEvent[]): ProviderEvent[] {
  const out: ProviderEvent[] = [];
  for (const e of events) {
    const last = out.at(-1);
    if ((e.type === "text.delta" || e.type === "thinking.delta") && last?.type === e.type && last.itemId === e.itemId) last.text += e.text;
    else out.push({ ...e });
  }
  return out;
}

const m = (v: unknown) => v as SDKMessage;
const ev = (event: unknown, parent: string | null = null) => m({ type: "stream_event", parent_tool_use_id: parent, event });
const start = (id: string) => ev({ type: "message_start", message: { id } });
const block = (index: number, type: "text" | "thinking") => ev({ type: "content_block_start", index, content_block: { type, [type]: "" } });
const text = (index: number, t: string) => ev({ type: "content_block_delta", index, delta: { type: "text_delta", text: t } });
const think = (index: number, t: string) => ev({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: t } });
const stop = (index: number) => ev({ type: "content_block_stop", index });
const assistant = (id: string, content: unknown[], extra: object = {}) => m({ type: "assistant", parent_tool_use_id: null, message: { id, model: "claude-haiku-5-5", content }, ...extra });
const result = (extra: object) => m({ type: "result", subtype: "success", is_error: false, result: "", ...extra });

/** Like Claude, put our id on the first stream event, the first whole message and the result. */
function ours(messages: SDKMessage[], id = "run-1"): SDKMessage[] {
  const stamped = new Set<string>();
  return messages.map((x) => {
    if (x.type !== "result" && ((x.type !== "stream_event" && x.type !== "assistant") || x.parent_tool_use_id !== null || stamped.has(x.type))) return x;
    stamped.add(x.type);
    return { ...x, user_message_uuid: id, user_message_uuids: [id] } as SDKMessage;
  });
}

function run(messages: SDKMessage[], turnId = "run-1"): ProviderEvent[] {
  const mapper = new MessageMapper();
  mapper.startTurn(turnId);
  return compact((turnId === "run-1" ? ours(messages) : messages).flatMap((x) => mapper.map(x)));
}

test("recorded: a file read, then the answer", () => {
  const turn = recordedTurns()[0]!;
  const id = recordedTurnId(turn);
  assert.deepEqual(run(turn, id), [
    { type: "session.ready", nativeSessionId: "00000000-0000-4000-8000-000000000003", model: "claude-haiku-5-5", permissionMode: "default" },
    { type: "tool.started", toolUseId: "toolu_9", name: "Read", input: { file_path: "/repo/note.txt" } },
    { type: "tool.done", toolUseId: "toolu_9", output: "1\tThe word is: teapot\n2\t", isError: false },
    { type: "text.delta", itemId: "msg_29:text:0", text: "teapot" },
    { type: "message.done", itemId: "msg_29:text:0", text: "teapot" },
    { type: "turn.done", turnId: id, status: "completed", totalCostUsd: 0.00731714, totalUsage: [{ model: "claude-haiku-5-5", input: 4, output: 106, cacheWritten: 34596, cacheRead: 34454, dollars: 0.00731714 }] },
  ]);
});

test("recorded: a refused command is a failed tool, and the turn still completes", () => {
  const turn = recordedTurns()[1]!;
  const events = run(turn, recordedTurnId(turn));
  assert.deepEqual(events.map((e) => e.type), ["session.ready", "tool.started", "tool.done", "text.delta", "message.done", "turn.done"]);
  assert.ok(events[2]!.type === "tool.done" && events[2]!.isError);
  const [delta, done] = [events[3]!, events[4]!];
  assert.ok(delta.type === "text.delta" && done.type === "message.done");
  assert.equal(delta.text, done.text, "deltas add up to the final text, once");
});

test("thinking, then text: separate items; an empty thinking block still ends", () => {
  assert.deepEqual(run([start("a"), block(0, "thinking"), think(0, "hm"), think(0, "m"), stop(0), block(1, "text"), text(1, "ok"), stop(1), start("b"), block(0, "thinking"), stop(0)]), [
    { type: "thinking.delta", itemId: "a:thinking:0", text: "hmm" },
    { type: "thinking.done", itemId: "a:thinking:0", text: "hmm" },
    { type: "text.delta", itemId: "a:text:0", text: "ok" },
    { type: "message.done", itemId: "a:text:0", text: "ok" },
    { type: "thinking.done", itemId: "b:thinking:0", text: "" },
  ]);
});

test("two text blocks in one reply, with the whole-message copies in between, are not doubled", () => {
  const events = run([
    start("a"),
    block(0, "text"), text(0, "one"), assistant("a", [{ type: "text", text: "one" }]), stop(0),
    block(1, "text"), text(1, "two"), assistant("a", [{ type: "text", text: "two" }]), stop(1),
  ]);
  assert.deepEqual(events.filter((e) => e.type === "message.done"), [
    { type: "message.done", itemId: "a:text:0", text: "one" },
    { type: "message.done", itemId: "a:text:1", text: "two" },
  ]);
});

test("a reply that was not streamed still shows its text", () => {
  assert.deepEqual(run([assistant("a", [{ type: "text", text: "whole" }])]), [{ type: "message.done", itemId: "a:text:0", text: "whole" }]);
});

test("a reply that broke off and started again: the first text is dropped", () => {
  assert.deepEqual(run([start("a"), block(0, "text"), text(0, "The ans"), start("b"), block(0, "text"), text(0, "The answer"), stop(0)]), [
    { type: "text.delta", itemId: "a:text:0", text: "The ans" },
    { type: "item.abandoned", itemId: "a:text:0" },
    { type: "text.delta", itemId: "b:text:0", text: "The answer" },
    { type: "message.done", itemId: "b:text:0", text: "The answer" },
  ]);
});

test("what a helper says and does names the call that started it", () => {
  const events = run([
    assistant("a", [{ type: "tool_use", id: "agent1", name: "Agent", input: { prompt: "look" } }]),
    m({ type: "assistant", parent_tool_use_id: "agent1", message: { id: "s", model: "x", content: [{ type: "text", text: "sub" }, { type: "tool_use", id: "t2", name: "Read", input: {} }] } }),
    ev({ type: "message_start", message: { id: "s2" } }, "agent1"),
    m({ type: "user", parent_tool_use_id: "agent1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "x" }] } }),
    m({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "agent1", content: [{ type: "text", text: "found" }, { type: "text", text: "it" }] }] } }),
  ]);
  assert.deepEqual(events, [
    { type: "tool.started", toolUseId: "agent1", name: "Agent", input: { prompt: "look" } },
    { type: "message.done", itemId: "s:text:0", text: "sub", parent: "agent1" },
    { type: "tool.started", toolUseId: "t2", name: "Read", input: {}, parent: "agent1" },
    { type: "tool.done", toolUseId: "t2", output: "x", isError: false },
    { type: "tool.done", toolUseId: "agent1", output: "found\nit", isError: false },
  ]);
});

test("a helper costs its share of what its model cost; what it wrote is what the main agent did not write", () => {
  const usage = (input: number, output: number) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
  const by = (id: string, model: string, input: number, output: number) => m({ type: "assistant", parent_tool_use_id: "h", message: { id, model, usage: usage(input, output), content: [{ type: "text", text: id }] } });
  const model = (inputTokens: number, outputTokens: number, costUSD: number) => ({ inputTokens, outputTokens, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, costUSD });
  const used = (name: string, input: number, output: number, dollars: number) => ({ model: name, input, output, cacheWritten: 0, cacheRead: 0, dollars });
  const stream = (event: object) => m({ type: "stream_event", parent_tool_use_id: null, event });
  const events = run([
    stream({ type: "message_start", message: { id: "a", model: "haiku", usage: usage(50, 1) } }),
    assistant("a", [{ type: "tool_use", id: "h", name: "Agent", input: {} }]),
    stream({ type: "message_delta", usage: { output_tokens: 8 } }),
    by("r1", "haiku", 50, 1),
    by("r1", "haiku", 50, 1),
    result({ total_cost_usd: 3, modelUsage: { haiku: model(100, 20, 1), opus: model(9, 9, 2) } }),
  ]);
  assert.deepEqual(events.slice(-2), [{ type: "helper.cost", toolUseId: "h", dollars: 0.55, tokens: [used("haiku", 50, 12, 0.55)] }, { type: "turn.done", turnId: "run-1", status: "completed", totalCostUsd: 3, totalUsage: [used("haiku", 100, 20, 1), used("opus", 9, 9, 2)] }]);
});

test("messages outside a turn give nothing", () => {
  const mapper = new MessageMapper();
  assert.deepEqual([start("a"), block(0, "text"), text(0, "x"), assistant("a", [{ type: "text", text: "x" }]), result({})].flatMap((x) => mapper.map(x)), []);
});

test("failures: kind and a plain message, never Claude's raw error", () => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const raw = `API Error: 529 {"type":"error"}`;
  const cases: [string, SDKMessage[]][] = [
    ["auth", [assistant("e", [{ type: "text", text: raw }], { error: "authentication_failed" }), result({ is_error: true, result: raw })]],
    ["usage_limit", [m({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } }), assistant("e", [{ type: "text", text: raw }], { error: "rate_limit" }), result({ is_error: true, api_error_status: 429, result: raw })]],
    ["overloaded", [result({ is_error: true, api_error_status: 529, result: raw })]],
    // As Claude Code really says it, with no network and with one where nobody answers.
    ["unreachable", [assistant("e", [{ type: "text", text: raw }], { error: "server_error" }), result({ is_error: true, api_error_status: null, result: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" })]],
    ["unreachable", [m({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, error_status: null, error: "unknown" }), result({ is_error: true, api_error_status: null, result: raw })]],
    ["provider_error", [m({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, error_status: 500, error: "server_error" }), result({ is_error: true, api_error_status: 500, result: raw })]],
    ["conversation_not_found", [m({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: x"] })]],
    ["provider_error", [m({ type: "result", subtype: "error_during_execution", is_error: true, errors: [raw] })]],
    ["money_limit", [m({ type: "result", subtype: "error_max_budget_usd", is_error: true, errors: [raw] })]],
  ];
  for (const [kind, messages] of cases) {
    const events = run(messages);
    assert.equal(events.length, 1, `${kind}: the raw error is not shown as a message`);
    const done = events[0]!;
    assert.ok(done.type === "turn.done" && done.status === "failed" && done.failure, kind);
    assert.equal(done.failure.kind, kind);
    assert.doesNotMatch(done.failure.message, /API|529|429|\{|error/i, kind);
    assert.equal(done.failure.resetAt, kind === "usage_limit" ? new Date(resetsAt * 1000).toISOString() : undefined);
  }
});

test("an error Claude got over does not colour the end of the turn", () => {
  const later = run([assistant("e", [], { error: "rate_limit" }), assistant("a", [{ type: "text", text: "fine" }]), m({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["x"] })]).at(-1)!;
  assert.equal(later.type === "turn.done" && later.failure?.kind, "provider_error");
  const events = run([assistant("e", [{ type: "text", text: "x" }], { error: "overloaded" }), assistant("a", [{ type: "text", text: "fine" }]), result({})]);
  assert.deepEqual(events.at(-1), { type: "turn.done", turnId: "run-1", status: "completed" });
});

test("a turn Claude started itself: nothing of it is shown, and its end, good or bad, is not ours", () => {
  const self = (end: object) => [start("s"), block(0, "text"), text(0, "tick"), assistant("s", [{ type: "text", text: "tick" }, { type: "tool_use", id: "t", name: "Read", input: {} }]), stop(0), m({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] } }), result(end)];
  const answer = ours([start("a"), block(0, "text"), text(0, "yes"), assistant("a", [{ type: "text", text: "yes" }]), stop(0), result({})]);
  for (const end of [{}, { is_error: true, api_error_status: 529 }, { subtype: "error_during_execution", is_error: true, errors: ["x"] }, { user_message_uuid: "another" }]) {
    const mapper = new MessageMapper();
    mapper.startTurn("run-1");
    assert.deepEqual(self(end).flatMap((x) => mapper.map(x)), [], JSON.stringify(end));
    assert.equal(mapper.activeTurn, "run-1");
    assert.deepEqual(compact(answer.flatMap((x) => mapper.map(x))), [
      { type: "text.delta", itemId: "a:text:0", text: "yes" },
      { type: "message.done", itemId: "a:text:0", text: "yes" },
      { type: "turn.done", turnId: "run-1", status: "completed" },
    ]);
    assert.equal(mapper.sessionFailure, undefined);
  }
});

test("an error on a turn Claude started itself does not colour ours", () => {
  const mapper = new MessageMapper();
  mapper.startTurn("run-1");
  const events = [assistant("s", [], { error: "rate_limit" }), result({ is_error: true }), ...ours([start("a"), m({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["x"] })])].flatMap((x) => mapper.map(x));
  const done = events.at(-1)!;
  assert.equal(done.type === "turn.done" && done.failure?.kind, "provider_error");
});

const sys = (subtype: string, more: object) => m({ type: "system", subtype, ...more });
const call = (id: string) => ({ type: "tool_use", id, name: "Agent", input: { subagent_type: "coder" } });
const launched = (id: string) => m({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: "Async agent launched" }] }, tool_use_result: { isAsync: true } });
const began = (id: string) => sys("task_started", { task_id: `ag-${id}`, tool_use_id: id, subagent_type: "coder", is_backgrounded: true });
const back = (id: string, status = "completed", summary = "Finished") => sys("task_notification", { task_id: `ag-${id}`, tool_use_id: id, status, summary });
const idle = sys("session_state_changed", { state: "idle" });
const goesOn = (extra: object = {}) => m({ type: "result", subtype: "success", is_error: false, result: "x", origin: { kind: "task-notification" }, ...extra });

test("one that works in the background is open until it is back, and the turn until all are quiet", () => {
  const mapper = new MessageMapper();
  mapper.startTurn("run-1");
  const said = (...messages: SDKMessage[]) => messages.flatMap((x) => mapper.map(x));
  assert.deepEqual(said(...ours([assistant("a", [call("t1")]), began("t1"), launched("t1"), assistant("b", [{ type: "text", text: "I wait." }]), result({ total_cost_usd: 1 })])).map((e) => e.type), ["tool.started", "message.done", "main.rests"]);
  assert.equal(mapper.activeTurn, "run-1");
  assert.deepEqual(said(back("t1")), [{ type: "tool.done", toolUseId: "t1", output: "Finished", isError: false }]);
  assert.deepEqual(said(assistant("c", [{ type: "text", text: "All done." }]), goesOn({ total_cost_usd: 3 })).map((e) => e.type), ["message.done"]);
  assert.deepEqual(said(idle), [{ type: "turn.done", turnId: "run-1", status: "completed", totalCostUsd: 3 }]);
  assert.deepEqual(said(idle), []);
});

test("in the background: one that failed or was stopped says so, a failed end is a failed answer, and Stop ends it without a result", (t) => {
  t.mock.method(console, "error", () => {});
  const open = () => {
    const mapper = new MessageMapper();
    mapper.startTurn("run-1");
    for (const x of ours([assistant("a", [call("t1"), call("t2")]), began("t1"), began("t2"), launched("t1"), launched("t2"), result({})])) mapper.map(x);
    return mapper;
  };
  const one = open();
  assert.deepEqual([back("t1", "failed", "Broke"), back("t2", "stopped", "")].flatMap((x) => one.map(x)), [{ type: "tool.done", toolUseId: "t1", output: "Broke", isError: true }, { type: "tool.done", toolUseId: "t2", output: "", isError: false, stopped: true }]);
  one.map(goesOn({ subtype: "error_during_execution", is_error: true, errors: ["x"], result: undefined }));
  assert.equal((one.map(idle).at(-1) as { status: string }).status, "failed");
  const two = open();
  two.stop();
  assert.deepEqual(two.map(idle), [{ type: "turn.done", turnId: "run-1", status: "interrupted" }]);
});

test("flagged: a stopped reply is named once Claude goes on; a whole answer that was stopped is a failure of its own kind", () => {
  const refusal = ev({ type: "message_delta", delta: { stop_reason: "refusal" } });
  const on = run(ours([start("a"), block(0, "text"), text(0, "bad"), stop(0), refusal, start("b"), block(0, "text"), text(0, "good"), stop(0), result({ stop_reason: "end_turn" })]));
  assert.deepEqual(on.filter((e) => e.type === "reply.flagged"), [{ type: "reply.flagged", itemIds: ["a:text:0"] }]);
  assert.equal((on.at(-1) as { status: string }).status, "completed");
  const over = run(ours([start("a"), block(0, "text"), text(0, "bad"), stop(0), refusal, result({ is_error: true, stop_reason: "refusal" })]));
  assert.ok(!over.some((e) => e.type === "reply.flagged"));
  assert.equal((over.at(-1) as { failure: { kind: string } }).failure.kind, "flagged");
});

test("flagged: a helper is only named, once", () => {
  const helper = m({ type: "assistant", parent_tool_use_id: "h1", uuid: "u", message: { id: "x", model: "<synthetic>", stop_reason: "refusal", content: [{ type: "text", text: "API Error" }] } });
  const events = run(ours([start("a"), block(0, "text"), text(0, "hi"), stop(0), helper, helper, result({})]));
  assert.equal(events.filter((e) => e.type === "notice").length, 1);
  assert.ok(!events.some((e) => e.type === "reply.flagged"));
});

test("while the main agent waits for a call of its own it is in a call; a helper's call or a command beside it doesn't count", () => {
  const mapper = new MessageMapper();
  mapper.startTurn("run-1");
  const feed = (x: SDKMessage) => mapper.map(x);
  const toolUse = (id: string, name: string, input: object, parent: string | null = null) => m({ type: "assistant", parent_tool_use_id: parent, message: { id: `msg-${id}`, model: "claude-haiku-5-5", content: [{ type: "tool_use", id, name, input }] } });
  const done = (id: string, extra: object = {}) => m({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, ...extra });
  assert.equal(mapper.inCall, false);
  feed(m({ ...(toolUse("t1", "mcp__user__start_agents", {}) as object), user_message_uuid: "run-1", user_message_uuids: ["run-1"] }));
  assert.equal(mapper.inCall, true, "it waits for the agents it started");
  feed(done("t1"));
  assert.equal(mapper.inCall, false);
  feed(toolUse("h1", "Read", { file_path: "/x" }, "helper-call"));
  assert.equal(mapper.inCall, false, "a helper's own step");
  feed(toolUse("b1", "Bash", { command: "sleep 100", run_in_background: true }));
  feed(done("b1", { tool_use_result: { backgroundTaskId: "x" } }));
  assert.equal(mapper.inCall, false, "a command that goes on beside the answer");
});

test("a built-in helper that the chat's team doesn't have is said in plain words", () => {
  const mapper = new MessageMapper();
  mapper.startTurn("run-1");
  mapper.map(m({ type: "assistant", parent_tool_use_id: null, user_message_uuid: "run-1", user_message_uuids: ["run-1"], message: { id: "msg-a", model: "claude-haiku-5-5", content: [{ type: "tool_use", id: "a1", name: "Agent", input: { subagent_type: "general-purpose", description: "Money pay", prompt: "x" } }] } }));
  const out = mapper.map(m({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a1", is_error: true, content: "Agent type 'general-purpose' has been denied by permission rule 'Agent(general-purpose)' from cliArg." }] } }));
  const done = out.find((e) => e.type === "tool.done");
  assert.ok(done && done.type === "tool.done");
  assert.equal(done.output, "Not started: this chat's team has no helper called “general-purpose”. The agent starts one of the team's own helpers instead.");
});
