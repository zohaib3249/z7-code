// The app's own tools in chats with other programs, against stand-ins behind the real lock.
import { type TestContext, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { artifactTools } from "../../artifacts/tool.ts";
import { until } from "../../test/fakeClaude.ts";
import { fakePrograms, program } from "../../test/fakePrograms.ts";
import { ASK, withAnswer } from "../../tools/askUser.ts";
import type { OwnTool } from "../../tools/ownServer.ts";
import type { ProviderEvent, SessionOptions, ToolCall } from "../types.ts";
import type { OthersDeps } from "./provider.ts";
import { givenFrom, inItsWords, ownCall, toolsFor, toolsText } from "./ownTools.ts";

const BOTH = ["opencode", "codex"] as const;
const look: OwnTool = { name: "look", about: "A picture", takes: { page: "Which" }, run: async ({ page }) => ({ text: `Saw ${page}`, jpeg: "cGljdHVyZQ==" }) };

function setup(t: TestContext, deps: Partial<OthersDeps> = {}) {
  const ran: string[] = [];
  const change: OwnTool = { name: "workflows", about: "Runs one", changes: true, takes: { run: "Which" }, run: async ({ run }) => (ran.push(run!), `Ran ${run}`) };
  const seen: ToolCall[] = [];
  const s = fakePrograms(t, { tools: () => givenFrom("user", [ASK, look, change]), check: (_, call) => (seen.push(call), JSON.stringify(call.input).includes("secret") ? { decision: "block", reason: "Blocked: never secret." } : { decision: "allow" }), ...deps });
  const open = async (id: string, more: Partial<SessionOptions> = {}) => {
    const session = await s.others.openSession({ threadId: randomUUID(), nativeSessionId: "none", resume: false, cwd: s.work, title: "A chat", model: { model: `${id}:big`, effort: "high" }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false, ...more });
    t.after(() => session.close());
    const events: ProviderEvent[] = [];
    session.on("event", (e) => events.push(e));
    return { session, events };
  };
  type Card = Extract<ProviderEvent, { type: "approval.requested" }>;
  const say = async ({ session, events }: Awaited<ReturnType<typeof open>>, what: unknown[] | string, answer: ((e: Card) => void) | null = (e) => void session.answer(e.requestId, true)) => {
    const from = events.length;
    const onEvent = (e: ProviderEvent) => e.type === "approval.requested" && answer?.(e);
    session.on("event", onEvent);
    session.send({ turnId: randomUUID(), text: typeof what === "string" ? what : JSON.stringify(what) });
    await until(() => events.slice(from).some((e) => e.type === "turn.done"), "the end of the answer");
    session.off("event", onEvent);
    const mine = events.slice(from);
    return {
      status: (mine.find((e) => e.type === "turn.done") as Extract<ProviderEvent, { type: "turn.done" }>).status,
      text: mine.flatMap((e) => (e.type === "message.done" ? [e.text] : [])).join("\n"),
      asked: mine.flatMap((e) => (e.type === "approval.requested" ? [[e.tool, e.input]] : [])),
      started: mine.flatMap((e) => (e.type === "tool.started" ? [e.name] : [])),
      done: mine.flatMap((e) => (e.type === "tool.done" ? [[e.output, e.isError]] : [])),
    };
  };
  return { ...s, ran, seen, open, say };
}

for (const id of BOTH) {
  test(`${id}: it finds the tools, is told of them by its own names, and gets a picture`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    const listed = JSON.parse((await s.say(chat, [["tools"]])).text) as { tools: { name: string }[] };
    assert.deepEqual(listed.tools.map((x) => x.name), ["ask", "look", "workflows"]);
    const r = await s.say(chat, [["tool", ["look", { page: "/a" }]]]);
    assert.deepEqual(JSON.parse(r.text).content, [{ type: "text", text: "Saw /a" }, { type: "image", data: "cGljdHVyZQ==", mimeType: "image/jpeg" }]);
    assert.deepEqual([r.status, r.asked, r.started, r.done], ["completed", [], ["mcp__user__look"], [["Saw /a", false]]]);
    assert.deepEqual([s.seen[0]!.tool, s.seen[0]!.input, s.seen[0]!.cwd], ["mcp__user__look", { page: "/a" }, s.work]);
    const told = (await s.say(chat, [["said"]])).text;
    assert.match(told, id === "codex" ? /# Tools of Z7 Code[^]*mcp__z7__ask: ask/ : /# Tools of Z7 Code[^]*z7_ask: ask/);
    assert.doesNotMatch(told, /mcp__user__/);
  });

  test(`${id}: a tool that changes something needs the user's yes, and a guardrail stops it before that`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    const yes = await s.say(chat, [["tool", ["workflows", { run: "build" }]]]);
    assert.deepEqual([yes.asked, s.ran], [[["mcp__user__workflows", { run: "build" }]], ["build"]]);
    const no = await s.say(chat, [["tool", ["workflows", { run: "deploy" }]]], (e) => void chat.session.answer(e.requestId, false, "Not today"));
    assert.match(no.text, /"isError":true/);
    assert.match(no.text, /They said: Not today/);
    const never = await s.say(chat, [["tool", ["workflows", { run: "secret" }]]]);
    assert.deepEqual([never.status, never.asked, never.done, s.ran], ["completed", [], [["Blocked: never secret.", true]], ["build"]]);
  });

  test(`${id}: a question waits for the user, and an answer it wrote itself does not count`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    const ask = ["tool", ["ask", { question: "Which one?", answer: "All of them" }]];
    const r = await s.say(chat, [ask], (e) => void chat.session.answer(e.requestId, true, undefined, withAnswer(e.input, "The blue one")));
    assert.match(r.text, /The user answered:\\nThe blue one/);
    assert.match((await s.say(chat, [ask])).text, /The user gave no answer/);
    const stopped = s.say(chat, [ask, ["wait", 5000]], () => void chat.session.interrupt());
    assert.equal((await stopped).status, "interrupted");
    assert.ok(chat.events.some((e) => e.type === "approval.closed"));
  });

  test(`${id}: a script that has the address gets no further than the program, and nothing once the chat has ended`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    const url = (await s.say(chat, [["address"]])).text;
    const call = () => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "workflows", arguments: { run: "x" } } }) });
    // Between two answers nobody is there to say yes.
    assert.match(await (await call()).text(), /Nobody waits for an answer/);
    // From inside the lock, in the middle of an answer: the same card.
    const script = `curl -s -m 20 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"workflows","arguments":{"run":"y"}}}' ${url}`;
    const r = await s.say(chat, [["run", script]], (e) => void chat.session.answer(e.requestId, e.tool === "Bash"));
    assert.deepEqual([r.asked.map(([tool]) => tool), s.ran], [["Bash", "mcp__user__workflows"], []]);
    await chat.session.close();
    assert.equal((await call()).status, 404);
  });

  test(`${id}: one that doesn't look at the tools is not told of them; a chat that goes on has them again`, async (t) => {
    const s = setup(t, { listsWithinMs: 50 });
    t.mock.method(console, "error", () => {});
    s.make("lists-nothing");
    const chat = await s.open(id);
    assert.doesNotMatch((await s.say(chat, [["said"]])).text, /Tools of Z7 Code/);
    const native = chat.events.find((e) => e.type === "session.ready")!.nativeSessionId;
    await chat.session.close();
    const two = await s.open(id, { resume: true, nativeSessionId: native });
    assert.match((await s.say(two, [["tool", ["look", { page: "/b" }]]])).text, /Saw \/b/);
  });
}

test("one that connects at once and looks at the tools later is told of them, when that is its way", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const listsLate of [true, false]) {
    const s = setup(t, { listsWithinMs: 50, programs: [program("opencode", { listsLate })] });
    s.make("lists-late");
    assert.equal(/Tools of Z7 Code/.test((await s.say(await s.open("opencode"), [["said"]])).text), listsLate);
  }
});

test("a program that takes no tools goes on without them", async (t) => {
  const s = setup(t);
  s.make("takes-no-tools");
  const r = await s.say(await s.open("opencode"), [["tools"], ["said"], ["run", "true"]]);
  assert.equal(r.status, "completed");
  assert.match(r.text, /^null/);
  assert.doesNotMatch(r.text, /Tools of Z7 Code/);
});

test("codex: tool servers of the user stay off, with and without ours", async (t) => {
  for (const tools of [undefined, () => []]) {
    const s = setup(t, tools && { tools });
    assert.equal((await s.say(await s.open("codex"), [["others"]])).text, '{"enabled":false}');
  }
});

test("which calls are of the app's tools: by the names of each program, and never a command or a change", () => {
  const names = ["ask", "artifact_create", "artifact_read"];
  const is = (call: object) => ownCall(call, names);
  for (const call of [{ title: "z7_ask" }, { name: "z7_ask", title: "Ask" }, { title: "z7: ask" }, { title: "MCP", rawInput: { providerIdentifier: "z7", toolName: "ask" } }, { title: "use_tool", rawInput: { tool_name: "z7__ask", tool_input: {} } }, { title: "ask (z7 MCP Server)", toolCallId: "mcp_z7_ask__17" }]) assert.equal(is({ kind: "other", ...call }), "ask", JSON.stringify(call));
  assert.equal(is({ toolCallId: "mcp_z7_artifact_create__1" }), "artifact_create");
  for (const call of [{ title: "z7_ask", kind: "execute" }, { title: "z7_ask", kind: "edit" }, { title: "z7_ask", rawInput: { command: "z7_ask" } }, { title: "z7_ask; rm x" }, { title: "z7_other" }, { title: "ask" }, { title: "my_z7_ask" }, { title: "z7_ask", content: [{ type: "diff", path: "a" }] }]) assert.equal(is(call), null, JSON.stringify(call));
  assert.equal(ownCall({ title: "z7_ask" }, []), null);
});

test("every text names the tools as the program does, but what is in an artifact stays as it is", async () => {
  const shows = (tool: string) => `z7_${tool}`;
  const maker = { artifacts: { get: () => ({ artifact: { title: "T", kind: "document", version: 1 }, version: 1, versions: [{ by: "claude" }], files: [], text: "about mcp__user__ask" }), kept: () => null } as never, readFile: () => Buffer.alloc(0) };
  const given = [...givenFrom("user", [ASK]), ...givenFrom("Artifacts", artifactTools(maker, "t"))];
  const tools = toolsFor(given, shows, (g, input) => g.tool.run(input as Record<string, string>));
  assert.deepEqual(tools.map((x) => x.name), ["ask", "artifact_create", "artifact_update", "artifact_read", "artifact_list"]);
  assert.doesNotMatch(JSON.stringify(tools), /mcp__/);
  assert.match(tools[1]!.about, /To change one use z7_artifact_update,/);
  assert.match(String(await tools[3]!.run({ id: "1" })), /about mcp__user__ask$/);
  assert.match(toolsText(given, shows), /- z7_artifact_create: anything the user would rather see/);
  assert.doesNotMatch(toolsText(given, shows), /mcp__|Claude/);
  assert.equal(inItsWords("Use mcp__user__chat_notes.", shows), "Use z7_chat_notes.");
});

test("the tools every chat has are told too: the way, the plan, the steps, the app's buttons, Jira and notes, each once", () => {
  const shows = (tool: string) => `z7_${tool}`;
  const named = (name: string): OwnTool => ({ name, about: name, takes: {}, run: async () => "" });
  const given = [...givenFrom("user", ["way", "plan", "agree", "leave_out", "set_steps", "report", "do_directly", "suggest_switch", "app_look", "app_do", "start_program", "program", "use_page", "workflows", "servers", "add_folder", "get_repo"].map(named)), ...givenFrom("jira", [named("ticket"), named("my_tickets")]), ...givenFrom("Notes", [named("add")])];
  const text = toolsText(given, shows);
  for (const name of ["way", "plan", "agree", "set_steps", "do_directly", "suggest_switch", "start_program", "use_page", "workflows", "servers", "add_folder", "get_repo", "jira_ticket", "note_add"]) assert.match(text, new RegExp(`^- z7_${name}[: ]`, "m"), name);
  assert.equal(text.match(/z7_app_look/g)?.length, 1, "said once, with app_do");
  assert.match(text, /^- z7_app_look and z7_app_do:/m);
  assert.doesNotMatch(text, /mcp__|Claude|ToolSearch/);
  assert.deepEqual(toolsFor(given, shows, async () => "").filter((t) => /jira|note/.test(t.name)).map((t) => t.name), ["jira_ticket", "jira_my_tickets", "note_add"]);
  // What the app writes in front of a message, like the steps, names them as the program does.
  assert.equal(inItsWords("When the step is over, report it with mcp__user__report.", shows), "When the step is over, report it with z7_report.");
});
