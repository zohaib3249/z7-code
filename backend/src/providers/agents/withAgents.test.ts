// Agents that the one of a chat starts with a model of any program, against stand-ins for OpenCode and Codex.
import { type TestContext, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { type ModelOption, providerOf } from "../../../../shared/providers.ts";
import { FakeProvider } from "../../test/fakeProvider.ts";
import { AppError } from "../../lib/errors.ts";
import { until } from "../../test/fakeClaude.ts";
import { fakePrograms } from "../../test/fakePrograms.ts";
import { givenFrom } from "../others/ownTools.ts";
import type { ProviderEvent, ProviderSession, SessionAgent, SessionHelper, SessionOptions, SessionSkills, ToolCall, ToolVerdict, TurnInput } from "../types.ts";
import { askedIn, forStarted, modelMeant, modelsText, MOST_AT_ONCE, START_AGENTS } from "./tool.ts";
import { asStartedBy, type Earlier, MOST_IN_ANSWER, WithAgents } from "./withAgents.ts";

const model = (id: string, provider: ModelOption["provider"], label: string, more: Partial<ModelOption> = {}) => ({ id, provider, label, efforts: [], ...more }) as unknown as ModelOption;
const MODELS = [model("sonnet", "claude", "Sonnet (latest)"), model("codex:big", "codex", "Big"), model("codex:small", "codex", "Small"), model("opencode:big", "opencode", "Big")];
const helper = (name: string, more: Partial<SessionHelper> = {}): SessionHelper => ({ name, title: name[0]!.toUpperCase() + name.slice(1), description: `Does what a ${name} does`, prompt: "", model: null, uses: ["read", "change", "commands"], tools: [], never: [], ask: [], skills: [], ...more });
const MAIN: SessionAgent = { name: "lead", title: "Lead", uses: ["read", "change", "commands"], tools: [], never: [], ask: [], helpers: [helper("coder"), helper("tester", { model: "codex:big" })] };
const SKILLS = { agent: MAIN, instructions: "You lead.", mode: null } as unknown as SessionSkills;

type Done = Extract<ProviderEvent, { type: "turn.done" }>;
type Card = Extract<ProviderEvent, { type: "approval.requested" }>;
type Started = Extract<ProviderEvent, { type: "tool.started" }>;

function setup(t: TestContext, verdict: (call: ToolCall) => ToolVerdict = () => ({ decision: "allow" }), claude = new FakeProvider()) {
  const seen: ToolCall[] = [];
  const opened: SessionOptions[] = [];
  const before = new Map<string, Earlier>();
  const check = (from: SessionOptions, made: ToolCall) => {
    const { call } = asStartedBy(from, made);
    seen.push(call);
    return verdict(call);
  };
  let agents: WithAgents;
  const s = fakePrograms(t, { check, tools: ({ threadId, skills }) => givenFrom("user", [skills?.started ? null : agents.tool(threadId, skills, false)].filter((x) => x !== null)) });
  // Claude's models go to a stand-in for Claude Code, the others to their programs.
  const of = (o: SessionOptions) => (providerOf(o.model.model) === "claude" ? claude : s.others);
  const inner = { id: "claude" as const, sessionKey: (o: SessionOptions) => of(o).sessionKey(o), openSession: (o: SessionOptions, signal?: AbortSignal) => (opened.push(o), of(o).openSession(o, signal)) };
  agents = new WithAgents(inner, {
    check,
    skillsOf: (_, name) => ({ main: MAIN, helper: MAIN.helpers.find((h) => h.name === name)!, skills: { ...SKILLS, agent: { ...MAIN, name, helpers: [] }, instructions: `You are the ${name}.` } }),
    models: {
      usable: () => MODELS,
      check: async (id) => {
        if (!MODELS.some((m) => m.id === id)) throw new AppError("conflict", `The model ${id} can't be used now.`);
      },
    },
    earlier: (_, id) => before.get(id) ?? null,
  });
  const open = async (id = "opencode") => {
    const session = await agents.openSession({ threadId: randomUUID(), nativeSessionId: "none", resume: false, cwd: s.work, title: "A chat", model: { model: `${id}:big`, effort: null }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false, skills: SKILLS });
    t.after(() => session.close());
    const events: ProviderEvent[] = [];
    session.on("event", (e) => events.push(e));
    return { session, events };
  };
  const say = async ({ session, events }: Awaited<ReturnType<typeof open>>, script: unknown[], answer: (e: Card) => void = (e) => void session.answer(e.requestId, true)) => {
    const from = events.length;
    const onEvent = (e: ProviderEvent) => e.type === "approval.requested" && answer(e);
    session.on("event", onEvent);
    session.send({ turnId: randomUUID(), text: JSON.stringify(script) });
    await until(() => events.slice(from).some((e) => e.type === "turn.done"), "the end of the answer");
    session.off("event", onEvent);
    const mine = events.slice(from);
    const started = mine.filter((e): e is Started => e.type === "tool.started");
    return {
      events: mine,
      end: mine.at(-1) as Done,
      text: mine.flatMap((e) => (e.type === "message.done" && !e.parent ? [e.text] : [])).join("\n"),
      agents: started.filter((e) => e.name === "Agent"),
      started,
      done: (id: string) => mine.find((e) => e.type === "tool.done" && e.toolUseId === id) as Extract<ProviderEvent, { type: "tool.done" }> | undefined,
    };
  };
  return { ...s, seen, opened, before, open, say, agents: () => agents, claude };
}
const one = (script: unknown[], more: Record<string, unknown> = {}) => ({ agent: "coder", description: "Refund check: reads it", prompt: JSON.stringify(script), ...more });
const start = (...agents: unknown[]) => ["tool", ["start_agents", { agents }]];

for (const [from, to] of [["opencode", "codex"], ["codex", "opencode"], ["codex", "codex"]] as const) {
  test(`${from} starts an agent with a model of ${to}: its work shows as an agent of the chat, and its answer comes back`, async (t) => {
    const s = setup(t);
    const r = await s.say(await s.open(from), [start(one([["run", "echo hello > made.txt"], ["said"], ["with"]], { model: `${to}:big` }))]);
    assert.equal(r.end.status, "completed");
    const [agent] = r.agents;
    assert.deepEqual([r.agents.length, agent!.input.subagent_type, agent!.input.model, agent!.parent ?? null], [1, "coder", `${to}:big`, null]);
    assert.ok(!r.started.some((e) => e.name === START_AGENTS), "the call itself is not shown beside the agent");
    const step = r.started.find((e) => e.name === "Bash")!;
    assert.equal(step.parent, agent!.toolUseId);
    assert.ok(r.done(step.toolUseId));
    assert.match(r.done(agent!.toolUseId)!.output, /big/);
    assert.equal(r.done(agent!.toolUseId)!.isError, false);
    assert.match(r.text, /# Coder: Refund check: reads it \(agentId own-[0-9a-f]{12}, worked with [^)]+\)/);
    assert.match(r.text, /You are the coder/, "it was told who it is");
    const named = r.events.flatMap((e) => (e.type === "helper.named" && e.session ? [e] : []));
    assert.equal(named.length, 1);
    // The checks know it as an agent of the chat.
    const checked = s.seen.find((c) => c.tool === "Bash")!;
    assert.deepEqual([checked.helper, checked.helperId, checked.startedBy], ["coder", named[0]!.agentId, agent!.toolUseId]);
  });
}

test("several work at the same time, each with its own model, and all answers come together", async (t) => {
  const s = setup(t);
  const r = await s.say(await s.open(), [start(one([["wait", 600], ["say", "First"]], { model: "codex:big" }), one([["wait", 600], ["say", "Second"]], { model: "opencode:big" }), one([["say", "Third"]], { agent: "tester" }))]);
  assert.deepEqual(r.agents.map((a) => a.input.model), ["codex:big", "opencode:big", "codex:big"]);
  const at = (type: string, id: string) => r.events.findIndex((e) => e.type === type && "toolUseId" in e && e.toolUseId === id);
  const lastStart = Math.max(...r.agents.map((a) => at("tool.started", a.toolUseId)));
  assert.ok(r.agents.every((a) => at("tool.done", a.toolUseId) > lastStart), "nobody waited for another one");
  for (const word of ["First", "Second", "Third"]) assert.match(r.text, new RegExp(word));
  assert.equal(new Set(r.agents.map((a) => a.toolUseId)).size, 3);
});

test("a step that needs a yes asks with the agent's name, and a no reaches only that agent", async (t) => {
  const s = setup(t, (c) => ({ decision: c.tool === "Bash" ? "ask" : "allow" }));
  const chat = await s.open();
  const cards: Card[] = [];
  const r = await s.say(chat, [start(one([["run", "echo yes > yes.txt"], ["say", "Did it"]], { model: "codex:big" }))], (e) => (cards.push(e), void chat.session.answer(e.requestId, true)));
  assert.deepEqual(cards.map((c) => [c.tool, c.helper]), [["Bash", "coder"]]);
  assert.match(r.text, /Did it/);
  const no = await s.say(chat, [start(one([["run", "echo no > no.txt"], ["say", "Went on"]], { model: "codex:big" })), ["say", "The main one goes on"]], (e) => void chat.session.answer(e.requestId, false, "Not that"));
  assert.equal(no.end.status, "completed");
  assert.match(no.text, /The main one goes on/);
});

test("the start itself can need a yes, and a guardrail can stop it", async (t) => {
  const s = setup(t, (c) => (c.tool !== "Agent" ? { decision: "allow" } : c.input.subagent_type === "tester" ? { decision: "block", reason: "Blocked: not now." } : { decision: "ask" }));
  const chat = await s.open();
  const yes = await s.say(chat, [start(one([["say", "Here"]], { model: "codex:big" }))]);
  assert.match(yes.text, /Here/);
  const opened = s.opened.length;
  const no = await s.say(chat, [start(one([["say", "Here"]]), one([["say", "There"]], { agent: "tester" }))], (e) => void chat.session.answer(e.requestId, false, "Later"));
  assert.match(no.text, /the user said no\. They said: Later/);
  assert.match(no.text, /Blocked: not now\./);
  assert.deepEqual(no.agents.map((a) => no.done(a.toolUseId)!.isError), [true, true]);
  assert.equal(s.opened.length, opened, "neither began");
});

test("Stop ends the agents too, and closes their cards", async (t) => {
  const s = setup(t, (c) => ({ decision: c.tool === "Bash" ? "ask" : "allow" }));
  const chat = await s.open();
  const r = await s.say(chat, [start(one([["run", "echo x"], ["wait", 20_000]], { model: "codex:big" }), one([["say", "Half"], ["wait", 20_000]], { model: "opencode:big" }))], () => void chat.session.interrupt());
  assert.equal(r.end.status, "interrupted");
  const next = await s.say(chat, [["say", "Still here"]]);
  assert.deepEqual([next.end.status, next.text], ["completed", "Still here"]);
});

test("one that breaks off says so, and the others still count", async (t) => {
  t.mock.method(console, "error", () => {});
  const s = setup(t);
  const r = await s.say(await s.open(), [start(one([["say", "Began"], ["crash"]], { model: "codex:big" }), one([["say", "Fine"]], { model: "opencode:big" }))]);
  assert.equal(r.end.status, "completed");
  assert.deepEqual(r.agents.map((a) => r.done(a.toolUseId)!.isError), [true, false]);
  assert.match(r.text, /Fine/);
});

test("one from before goes on with its own conversation and model", async (t) => {
  const s = setup(t);
  const chat = await s.open();
  const first = await s.say(chat, [start(one([["say", "Blue is the word"]], { model: "codex:big" }))]);
  const named = first.events.flatMap((e) => (e.type === "helper.named" && e.session ? [e] : []))[0]!;
  s.before.set(named.agentId, { name: "coder", model: "codex:big", session: named.session!, dollars: 0, tokens: [] });
  const again = await s.say(chat, [start({ agentId: named.agentId, model: "opencode:big", description: "Goes on", prompt: JSON.stringify([["said"]]) })]);
  assert.deepEqual([again.agents[0]!.input.wakes, again.agents[0]!.input.model], [named.agentId, "codex:big"]);
  // Its own answer shows it still has the first message; it comes back to the main agent after the tool has said it started.
  assert.ok(again.events.some((e) => e.type === "message.done" && e.parent !== undefined && /Blue is the word/.test(e.text)), "it still knows the first message");
  assert.match(again.text, /working in the background/);
  assert.match((await s.say(chat, [start({ agentId: "own-000000000000", description: "x", prompt: "y" })])).text, /is not there any more/);
});

test("a wrong agent, a model that can't be used, or too many: nobody starts, and it reads why", async (t) => {
  const s = setup(t);
  const chat = await s.open();
  const opened = s.opened.length;
  const said = async (...agents: unknown[]) => (await s.say(chat, [start(...agents)]));
  const r = await said(one([], { agent: "painter" }));
  assert.match(r.text, /There is no agent “painter”[^]*coder, tester/);
  assert.ok(r.started.some((e) => e.name === START_AGENTS), "a call that started nobody is shown");
  assert.match((await said(one([]), one([], { model: "codex:gone" }))).text, /Nobody was started: The model codex:gone can't be used now[^]*codex:big/);
  assert.match((await said(...Array.from({ length: MOST_AT_ONCE + 1 }, () => one([])))).text, /At most 6/);
  assert.equal(s.opened.length, opened);
  const six = start(...Array.from({ length: MOST_AT_ONCE }, () => one([["say", "ok"]])));
  assert.match((await s.say(chat, [six, six, start(one([]))])).text, new RegExp(`${MOST_IN_ANSWER} are the most`));
});

test("a started agent starts nobody itself", async (t) => {
  const s = setup(t);
  const r = await s.say(await s.open(), [start(one([["tools"]], { model: "codex:big" }))]);
  assert.doesNotMatch(r.text, /"name\\*":\\*"start_agents/);
  const tool = (name: string) => ({ name, about: "", takes: {}, run: async () => "" });
  assert.deepEqual(forStarted({ ...SKILLS, started: true }, [tool("memory"), tool("later"), tool("start_agents")]).map((x) => x.name), ["memory"]);
  assert.equal(forStarted(SKILLS, [tool("later")]).length, 1);
});

test("what they cost stands at each, and is part of what the chat costs", async () => {
  const tokens = (n: number) => [{ model: "m", input: n, output: n, cacheWritten: 0, cacheRead: 0, dollars: n }];
  const sessions: (EventEmitter & { send(turn: TurnInput): void; sent: TurnInput[] })[] = [];
  /** Its conversation counts from its start: 10 before, 13 now. */
  const provider = {
    id: "claude" as const,
    sessionKey: () => "k",
    openSession: async (o: SessionOptions) => {
      const one = Object.assign(new EventEmitter(), { threadId: o.threadId, key: "k", add: () => false, answer: () => false, interrupt: async () => {}, close: async () => {}, sent: [] as TurnInput[], send: (turn: TurnInput) => (one.sent.push(turn), void (o.as && setImmediate(() => one.emit("event", { type: "turn.done", turnId: turn.turnId, status: "completed", totalCostUsd: 13, totalUsage: tokens(13) })))) });
      sessions.push(one);
      return one as unknown as ProviderSession;
    },
  };
  const agents = new WithAgents(provider, { check: () => ({ decision: "allow" }), skillsOf: () => ({ main: MAIN, helper: MAIN.helpers[0]!, skills: SKILLS }), models: { usable: () => MODELS, check: async () => {} }, earlier: () => ({ name: "coder", model: "codex:big", session: "s", dollars: 10, tokens: tokens(10) }) });
  const chat = await agents.openSession({ threadId: "t", cwd: "/", model: { model: "sonnet", effort: null }, skills: SKILLS } as unknown as SessionOptions);
  const events: ProviderEvent[] = [];
  chat.on("event", (e) => events.push(e));
  chat.send({ turnId: "one", text: "x" });
  const tool = agents.tool("t", SKILLS, true)!;
  await tool.run({ agents: [{ agentId: "own-1", description: "x", prompt: "y" }] } as never, "c", undefined);
  // Claude names a model of another program; without one it is told to pick (the test below).
  await tool.run({ agents: [{ agent: "coder", model: "codex:small", description: "x", prompt: "y" }] } as never, "d", undefined);
  // They work in the background: what each cost is known once it is done.
  await until(() => events.filter((e) => e.type === "helper.cost").length === 2, "both costs");
  assert.deepEqual(events.flatMap((e) => (e.type === "helper.cost" ? [[e.toolUseId, e.dollars, e.tokens![0]!.input]] : [])), [["c-1", 3, 3], ["d-1", 13, 13]]);
  sessions[0]!.emit("event", { type: "turn.done", turnId: "one", status: "completed", totalCostUsd: 1, totalUsage: tokens(1) });
  // The main agent gets their answers in a turn of its own; the answer of the chat ends after it.
  const next = sessions[0]!.sent.at(-1)!;
  assert.match(next.text, /An agent you started is done/);
  sessions[0]!.emit("event", { type: "turn.done", turnId: next.turnId, status: "completed" });
  const end = events.at(-1) as Done;
  assert.equal(end.turnId, "one", "the app is told of one end, of its own answer");
  assert.deepEqual([end.totalCostUsd, end.totalUsage], [17, tokens(17)]);
});

test("what is asked for can be written in more than one way", () => {
  const plain = { agent: "coder", description: "Tests: runs them", prompt: "Run them" };
  const want = [{ ...plain, model: null, agentId: null }];
  for (const given of [[plain], plain, JSON.stringify([plain])]) assert.deepEqual(askedIn(given), want);
  for (const [given, why] of [[[], /one entry/], ["no list", /one entry/], [[{ agent: "coder" }], /no "prompt"/], [[{ prompt: "x" }], /no "agent"/], [[{ prompt: "x", agentId: "a1b2" }], /did not start a1b2/], [[{ prompt: "x", agentId: "own-1" }, { prompt: "y", agentId: "own-1" }], /twice/]] as const) assert.throws(() => askedIn(given), why);
});

test("a model is found by its id or by a name only one has", () => {
  assert.equal(modelMeant("CODEX:big", MODELS), "codex:big");
  assert.equal(modelMeant("small", MODELS), "codex:small");
  assert.equal(modelMeant("Codex Big", MODELS), "codex:big");
  assert.equal(modelMeant("Sonnet", MODELS), "sonnet");
  assert.equal(modelMeant("big", MODELS), null, "two have it");
  const many = Array.from({ length: 20 }, (_, i) => model(`codex:m${i}`, "codex", `M${i}`));
  assert.match(modelsText(many), /and 8 more of Codex/);
});

test("another program leads and starts a helper with a Claude model: Claude Code works for it, and its answer comes back", async (t) => {
  const s = setup(t);
  const chat = await s.open("codex");
  const listed = s.agents().tool(chat.session.threadId, SKILLS, false)!;
  assert.match(listed.about, /- sonnet: Claude, Sonnet/, "Claude's models are offered to another program");
  const said = s.say(chat, [start(one([], { model: "sonnet", prompt: "Check the refund" }))]);
  const helper = await s.claude.answering("Check the refund");
  assert.equal(helper.opts.model.model, "sonnet");
  assert.match(helper.opts.skills!.instructions, /You are the coder/);
  helper.complete("Refund is fine");
  const r = await said;
  assert.deepEqual([r.end.status, r.agents.map((a) => a.input.model)], ["completed", ["sonnet"]]);
  assert.match(r.text, /Refund is fine/);
});

test("Claude leads and starts a helper with a Codex model: the tool is always in view, offers the others, and the answer comes back", async (t) => {
  const s = setup(t);
  const threadId = randomUUID();
  const main = await s.agents().openSession({ threadId, nativeSessionId: randomUUID(), resume: false, cwd: s.work, title: "A chat", model: { model: "sonnet", effort: null }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false, skills: SKILLS });
  t.after(() => main.close());
  const tool = s.agents().tool(threadId, SKILLS, true)!;
  assert.equal(tool.always, true, "Claude sees it without looking it up first");
  assert.match(tool.about, /- codex:big: Codex, Big/);
  assert.doesNotMatch(tool.about, /- sonnet:/, "its own models go through the Agent tool");
  main.send({ turnId: randomUUID(), text: "Let Codex check it" });
  await s.claude.answering("Let Codex check it");
  const talk = await s.claude.answering("Let Codex check it");
  const answer = await tool.run({ agents: [one([["say", "Codex says fine"]], { model: "codex:big" })] } as never, "call-1", undefined);
  assert.match(typeof answer === "string" ? answer : answer.text, /working in the background[^]*codex:big/);
  // Claude ends its turn and is free meanwhile; the answer comes to it as a turn of its own as soon as Codex is done.
  talk.end({ status: "completed" });
  await until(() => s.claude.sessions.some((x) => !x.closed && /An agent you started is done[^]*Codex says fine/.test(x.current?.text ?? "")), "the answer of Codex");
  assert.equal(s.opened.at(-1)!.model.model, "codex:big");
});

test("Claude leads: without a model it is told to name one, instead of quietly getting a helper of Claude", async () => {
  const provider = { id: "claude" as const, sessionKey: () => "k", openSession: async (o: SessionOptions) => Object.assign(new EventEmitter(), { threadId: o.threadId, key: "k", add: () => false, answer: () => false, interrupt: async () => {}, close: async () => {}, send: () => {} }) as unknown as ProviderSession };
  const agents = new WithAgents(provider, { check: () => ({ decision: "allow" }), skillsOf: () => ({ main: MAIN, helper: MAIN.helpers[0]!, skills: SKILLS }), models: { usable: () => MODELS, check: async () => {} }, earlier: () => null });
  const chat = await agents.openSession({ threadId: "t", cwd: "/", model: { model: "sonnet", effort: null }, skills: SKILLS } as unknown as SessionOptions);
  chat.send({ turnId: "one", text: "x" });
  const tool = agents.tool("t", SKILLS, true)!;
  await assert.rejects(() => tool.run({ agents: [{ agent: "coder", description: "x", prompt: "y" }] } as never, "c", undefined) as Promise<unknown>, /name a model for each agent[^]*codex:big/);
});

test("while one it started works, a message of the user goes to the main agent now, and the agent goes on", async () => {
  const sessions: (EventEmitter & { sent: TurnInput[] })[] = [];
  let finish: (() => void) | null = null;
  const provider = {
    id: "claude" as const,
    sessionKey: () => "k",
    openSession: async (o: SessionOptions) => {
      const one = Object.assign(new EventEmitter(), { threadId: o.threadId, key: "k", add: () => false, answer: () => false, interrupt: async () => {}, close: async () => {}, sent: [] as TurnInput[], send: (turn: TurnInput) => {
        one.sent.push(turn);
        // The helper is done only when the test says so.
        if (o.as) finish = () => one.emit("event", { type: "turn.done", turnId: turn.turnId, status: "completed" });
      } });
      sessions.push(one);
      return one as unknown as ProviderSession;
    },
  };
  const agents = new WithAgents(provider, { check: () => ({ decision: "allow" }), skillsOf: () => ({ main: MAIN, helper: MAIN.helpers[0]!, skills: SKILLS }), models: { usable: () => MODELS, check: async () => {} }, earlier: () => null });
  const chat = await agents.openSession({ threadId: "t", cwd: "/", model: { model: "sonnet", effort: null }, skills: SKILLS } as unknown as SessionOptions);
  const events: ProviderEvent[] = [];
  chat.on("event", (e) => events.push(e));
  chat.send({ turnId: "one", text: "Check the refunds" });
  const said = await agents.tool("t", SKILLS, true)!.run({ agents: [{ agent: "coder", model: "codex:small", description: "Refunds", prompt: "look" }] } as never, "c", undefined);
  assert.match(typeof said === "string" ? said : said.text, /working in the background/);
  const main = sessions[0]!;
  main.emit("event", { type: "turn.done", turnId: "one", status: "completed" });
  assert.ok(!events.some((e) => e.type === "turn.done"), "the answer goes on while the agent works");
  // The user writes: the main agent gets it at once, in a turn of its own.
  assert.equal(chat.add({ from: "user", text: "How far is it?", id: "u1" }), true);
  assert.equal(main.sent.at(-1)!.text, "How far is it?");
  main.emit("event", { type: "turn.done", turnId: main.sent.at(-1)!.turnId, status: "completed" });
  assert.ok(!events.some((e) => e.type === "tool.done" && e.stopped), "the agent was not stopped");
  assert.ok(!events.some((e) => e.type === "turn.done"));
  await until(() => finish !== null, "the agent works");
  finish!();
  await until(() => /An agent you started is done/.test(main.sent.at(-1)!.text), "its answer reaches the main agent");
  main.emit("event", { type: "turn.done", turnId: main.sent.at(-1)!.turnId, status: "completed" });
  assert.equal((events.at(-1) as Done).turnId, "one");
});
