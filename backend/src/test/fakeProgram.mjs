// Stands in for an agent program: `node fakeProgram.mjs acp|codex`. It does what the last line of a message says, as JSON:
// [["say", "Hi"], ["run", "touch x"], …]. Anything else it repeats. What was said is kept in its home, as real ones do.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const codex = process.argv[2] === "codex";
// Elsewhere when the whole app runs it: there it may only write where the real one does.
const kept = process.env.FAKE_KEPT ?? join(homedir(), ".fake");
const is = (what) => existsSync(join(kept, what));
let last = 0;
const waiting = new Map();
const write = (msg) => process.stdout.write(`${JSON.stringify(codex ? msg : { jsonrpc: "2.0", ...msg })}\n`);
const ask = (method, params) => new Promise((r) => (waiting.set(++last, r), write({ id: last, method, params })));
const tell = (method, params) => write({ method, params });
const file = (id) => join(kept, `${id}.json`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let session = null;
let model = "small";
let effort = "low";
let stop = null;
let calls = 0;

const options = () => [
  { id: "model", type: "select", currentValue: model, options: [{ value: "small", name: "Small" }, { value: "big", name: "Big" }] },
  { id: "effort", type: "select", currentValue: effort, options: (model === "big" ? ["default", "low", "high"] : ["default"]).map((value) => ({ value, name: value })) },
];
const update = (u) => tell("session/update", { sessionId: session.id, update: u });

const say = (text) => (codex ? tell("item/agentMessage/delta", { threadId: session.id, itemId: "m", delta: text }) : update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }));

/** Runs or writes for real, so the tests see what macOS lets through. */
function act(kind, what, cwd) {
  if (kind === "run") {
    const r = spawnSync("/bin/sh", ["-c", what], { cwd, encoding: "utf8" });
    return { ok: r.status === 0, text: `${r.stdout}${r.stderr}` };
  }
  try {
    writeFileSync(resolve(cwd, what), "written");
    return { ok: true, text: "" };
  } catch (err) {
    return { ok: false, text: String(err) };
  }
}

/** `quietly` = without asking. True = it goes on. */
async function use(kind, what, quietly) {
  const id = `call_${++calls}`;
  const { cwd } = session;
  if (codex) {
    const item = kind === "run" ? { type: "commandExecution", id, command: `/bin/zsh -lc '${what.replaceAll("'", `'\\''`)}'`, cwd, status: "inProgress" } : { type: "fileChange", id, changes: [{ path: what, kind: { type: "add" }, diff: "+written" }], status: "inProgress" };
    tell("item/started", { threadId: session.id, turnId: "t1", item });
    if (!quietly) {
      const { decision } = await ask(kind === "run" ? "item/commandExecution/requestApproval" : "item/fileChange/requestApproval", { threadId: session.id, turnId: "t1", itemId: id, ...(kind === "run" ? { command: item.command, cwd } : {}) });
      if (decision !== "accept") {
        tell("item/completed", { threadId: session.id, turnId: "t1", item: { ...item, status: "declined" } });
        return decision !== "cancel";
      }
    }
    const { ok, text } = act(kind, what, cwd);
    tell("item/completed", { threadId: session.id, turnId: "t1", item: { ...item, status: ok ? "completed" : "failed", aggregatedOutput: text } });
    return true;
  }
  const call = kind === "run" ? { toolCallId: id, title: "shell", kind: "execute", rawInput: { command: what } } : { toolCallId: id, title: "write", kind: "edit", rawInput: { path: what }, content: [{ type: "diff", path: resolve(cwd, what), oldText: "", newText: "written" }] };
  update({ sessionUpdate: "tool_call", ...call, status: "pending", rawInput: {} });
  update({ sessionUpdate: "tool_call_update", ...call, status: "in_progress" });
  if (!quietly) {
    const { outcome } = await ask("session/request_permission", { sessionId: session.id, toolCall: { toolCallId: id, title: call.title }, options: [{ optionId: "always", kind: "allow_always", name: "Always" }, { optionId: "once", kind: "allow_once", name: "Once" }, { optionId: "no", kind: "reject_once", name: "No" }] });
    if (outcome.optionId !== "once") {
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
      return false; // as OpenCode: the answer is over then
    }
  }
  const { ok, text } = act(kind, what, cwd);
  update({ sessionUpdate: "tool_call_update", toolCallId: id, status: ok ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text } }] });
  return true;
}

let tools = null;
let others = {};
let mcpCalls = 0;
/** As real ones talk to a server of tools: the answer comes at once or as a stream. */
async function mcp(method, params, url = tools) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", ...(method.startsWith("notifications/") ? {} : { id: ++mcpCalls }), method, params }) });
  if (!res.ok) return { status: res.status };
  const text = await res.text();
  if (text === "") return null;
  const said = JSON.parse(text.startsWith("event:") ? text.split("\n").findLast((l) => l.startsWith("data: ")).slice(6) : text);
  return said.result;
}
async function connect(url, servers = {}) {
  others = servers;
  tools = url ?? null;
  if (tools === null || is("lists-nothing")) return;
  await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
  if (is("lists-late")) return mcp("notifications/initialized");
  await mcp("tools/list");
}
/** Calls a tool of the app the way the program shows it. */
async function useTool([name, args]) {
  const id = `call_${++calls}`;
  const item = { type: "mcpToolCall", id, server: "z7", tool: name, arguments: args, status: "inProgress" };
  if (codex) {
    tell("item/started", { threadId: session.id, turnId: "t1", item });
    const { action } = await ask("mcpServer/elicitation/request", { threadId: session.id, turnId: "t1", serverName: "z7", mode: "form", message: "May it?", requestedSchema: {} });
    if (action !== "accept") return say(`not allowed: ${action}`);
  } else {
    update({ sessionUpdate: "tool_call", toolCallId: id, title: `z7_${name}`, kind: "other", status: "pending", rawInput: {} });
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress", rawInput: args });
  }
  const said = await mcp("tools/call", { name, arguments: args });
  if (codex) tell("item/completed", { threadId: session.id, turnId: "t1", item: { ...item, status: said.isError ? "failed" : "completed" } });
  else update({ sessionUpdate: "tool_call_update", toolCallId: id, status: said.isError ? "failed" : "completed", content: [] });
  say(JSON.stringify(said));
}

/** What is in view, as real ones tell it: ten for each letter that was said. */
const tellUsed = (used = session.said.join("").length * 10) => (codex ? tell("thread/tokenUsage/updated", { threadId: session.id, turnId: "t1", tokenUsage: { last: { totalTokens: used }, total: { totalTokens: used * 3 }, modelContextWindow: 272000 } }) : is("tells") && update({ sessionUpdate: "usage_update", used, size: 200000 }));

async function answer(text) {
  if (text === "/compact") {
    say("A summary nobody should see.");
    tellUsed(7);
    return "done";
  }
  session.said.push(text);
  mkdirSync(kept, { recursive: true });
  writeFileSync(file(session.id), JSON.stringify(session));
  let todo;
  try {
    todo = JSON.parse(text.trimEnd().split("\n").at(-1));
  } catch {
    todo = null;
  }
  // Only a list of steps is a script; the answer of an agent it started is text, whatever its last line is.
  if (!Array.isArray(todo) || text.startsWith("An agent you started is done")) todo = [["say", `You said: ${text}`]];
  let stopped = false;
  const stopping = new Promise((r) => (stop = () => r((stopped = true))));
  for (const [what, value] of todo) {
    if (stopped) return "cancelled";
    if (what === "say") say(value);
    if (what === "said") say(JSON.stringify(session.said));
    if (what === "with") say(`${model} ${effort}`);
    if (what === "tools") say(JSON.stringify(tools === null ? null : await mcp("tools/list")));
    if (what === "others") say(JSON.stringify(others.theirs ?? null));
    if (what === "address") say(String(tools));
    if (what === "tool") await useTool(value);
    if (what === "env") say(JSON.stringify(process.env[value] ?? null));
    if (what === "wait") await Promise.race([wait(value), stopping]);
    if (what === "crash") process.exit(3);
    if (what === "fail") throw new Error(value);
    if (what === "plan" && !codex) update({ sessionUpdate: "plan", entries: value.map((content, i) => ({ content, status: i === 0 ? "in_progress" : "pending", priority: "medium" })) });
    if (what === "todos" && !codex) {
      update({ sessionUpdate: "tool_call", toolCallId: "todo1", name: "todowrite", title: "todowrite", kind: "other", status: "pending", locations: [], rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: "todo1", status: "in_progress", rawInput: { todos: value } });
      update({ sessionUpdate: "tool_call_update", toolCallId: "todo1", status: "completed", content: [] });
    }
    if (/^(run|write)(!?)$/.test(what) && !(await use(what.replace("!", ""), value, what.endsWith("!")))) return "cancelled";
  }
  tellUsed();
  return stopped ? "cancelled" : "done";
}

const fail = (code, message) => Object.assign(new Error(message), { code });
const begin = (id, cwd) => {
  if (id !== null && !existsSync(file(id))) throw fail(-32602, "no such session");
  session = id === null ? { id: `s-${process.pid}-${Date.now()}`, said: [] } : JSON.parse(readFileSync(file(id), "utf8"));
  session.cwd = cwd;
  return session.id;
};

const METHODS = {
  // ACP
  // As Antigravity: nothing works before it.
  authenticate: () => {
    if (is("signed-out")) throw fail(-32603, "No browser is available here.");
    writeFileSync(join(kept, "authenticated"), JSON.stringify({ args: process.argv.slice(3), home: process.env.GEMINI_HOME, key: process.env.GEMINI_API_KEY ?? null }));
    return {};
  },
  "session/new": async ({ cwd, mcpServers }) => {
    if (is("signed-out")) throw fail(-32000, "Authentication required");
    const sessionId = begin(null, cwd);
    await connect(mcpServers[0]?.url);
    if (is("tells")) update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact", description: "" }] });
    return { sessionId, configOptions: options() };
  },
  "session/resume": async ({ sessionId, cwd, mcpServers }) => (begin(sessionId, cwd), await connect(mcpServers[0]?.url), { configOptions: options() }),
  "session/set_config_option": ({ configId, value }) => {
    if (configId === "model") model = value;
    else effort = value;
    return { configOptions: options() };
  },
  "session/prompt": async ({ prompt }) => ({ stopReason: (await answer(prompt.map((p) => p.text ?? "").join(""))) === "done" ? "end_turn" : "cancelled" }),
  // Codex
  "account/read": () => ({ account: is("signed-out") ? null : { type: "chatgpt" }, requiresOpenaiAuth: true }),
  "config/read": () => ({ config: { mcp_servers: { theirs: { command: "x" } } } }),
  "model/list": () => ({ data: [{ id: "small", model: "small", displayName: "Small", supportedReasoningEfforts: [] }, { id: "big", model: "big", displayName: "Big", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] }, { id: "old", model: "old", displayName: "Old", hidden: true }], nextCursor: null }),
  "thread/start": async ({ cwd, model: m, config }) => ((model = m), await connect(config?.mcp_servers.z7?.url, config?.mcp_servers), { thread: { id: begin(null, cwd) } }),
  "thread/resume": async ({ threadId, cwd, model: m, config }) => ((model = m), await connect(config?.mcp_servers.z7?.url, config?.mcp_servers), { thread: { id: begin(threadId, cwd) } }),
  "turn/start": ({ input, effort: e, approvalPolicy }) => {
    if (approvalPolicy !== "untrusted") throw fail(-32602, "this one has to ask");
    effort = e ?? "none";
    setTimeout(async () => {
      tell("turn/started", { threadId: session.id, turn: { id: "t1" } });
      let turn;
      try {
        turn = { id: "t1", status: (await answer(input.map((p) => p.text ?? "").join(""))) === "done" ? "completed" : "interrupted" };
      } catch (err) {
        turn = { id: "t1", status: "failed", error: { message: err.message } };
      }
      tell("turn/completed", { threadId: session.id, turn });
    }, 5);
    return { turn: { id: "t1" } };
  },
  "thread/compact/start": () => {
    setTimeout(() => {
      tellUsed(7);
      tell("turn/completed", { threadId: session.id, turn: { id: "t2", status: "completed" } });
    }, 5);
    return {};
  },
  "account/rateLimits/read": () => ({ rateLimits: { limitId: "codex", planType: "plus", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1900300000 } } }),
  "turn/interrupt": () => (stop?.(), {}),
  initialize: () => (codex ? { userAgent: "codex_cli/1.2.3 (Mac)" } : { protocolVersion: 1, agentInfo: { name: "fake", version: "1.2.3" }, agentCapabilities: { mcpCapabilities: { http: !is("takes-no-tools") }, sessionCapabilities: { resume: {} } } }),
};

if (is("log")) appendFileSync(join(kept, "log"), "start\n");
if (is("silent")) setInterval(() => {}, 1000);
else
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, method, params = {}, result } = JSON.parse(line);
    if (method === undefined) return waiting.get(id)?.(result);
    if (method === "session/cancel") return stop?.();
    if (id === undefined) return;
    try {
      if (!METHODS[method]) throw fail(-32601, "unknown");
      write({ id, result: await METHODS[method](params) });
    } catch (err) {
      write({ id, error: { code: err.code ?? -32603, message: err.message } });
    }
  });
