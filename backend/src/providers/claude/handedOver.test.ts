// The real Claude Code program with a stand-in for the service behind it: what does Claude really get, and what comes
// back to the user? Nothing here calls Claude.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ask, until } from "../../test/fakeClaude.ts";
import { fakeClaudeApi, wordsOf, type ApiBlock, type ApiRequest } from "../../test/fakeClaudeApi.ts";
import { rulesHome } from "../../test/rulesRepo.ts";
import type { ProviderEvent, SessionOptions } from "../types.ts";
import { ClaudeProvider } from "./provider.ts";
import type { ClaudeSession } from "./session.ts";
import { createToolbox } from "./toolbox.ts";
import { scriptServer } from "../../plugins/scripts.ts";
import { withAnswer } from "../../tools/askUser.ts";

const isHelper = (r: ApiRequest, name: string) => wordsOf(r.system).includes(`You are "${name}"`);
const toolsOf = (r: ApiRequest) => (r.tools ?? []).map((t) => t.name);

/** `lead` and `helper` = what each does next, one step per request. */
async function start(t: TestContext, plan: (dir: string) => { helper: string; lead: ApiBlock[]; does: ApiBlock[]; others?: Record<string, ApiBlock[] | ((r: ApiRequest) => ApiBlock[])> }, by: { agent: string | null; title: string; mode?: "default" | "plan"; /** What the user added before. */ before?: (home: ReturnType<typeof rulesHome>) => Promise<void> } = { agent: "lead", title: "Team" }) {
  let session: ClaudeSession | undefined;
  let api: Awaited<ReturnType<typeof fakeClaudeApi>> | undefined;
  // Before its folder goes away: Claude Code still writes there until it has ended.
  t.after(async () => {
    await session?.close();
    await api?.close();
  });
  const home = rulesHome(t);
  const { dir, put, team, start: chat } = home;
  await by.before?.(home);
  const steps = plan(dir);
  put("home/.claude/skills/personal/SKILL.md", "---\nname: personal\ndescription: PERSONAL-SKILL\n---\nx");
  put("home/.claude/CLAUDE.md", "PERSONAL-NOTES");
  mkdirSync(join(dir, "config"));
  const lead = [...steps.lead];
  const does = [...steps.does];
  const others = Object.entries(steps.others ?? {}).map(([name, next]) => ({ name, next: typeof next === "function" ? next : ((all) => () => all.splice(0, 1))([...next]) }));
  const other = (r: ApiRequest) => others.find((o) => isHelper(r, o.name));
  api = await fakeClaudeApi((r) => (other(r) ? ((say) => (say.length > 0 ? say : [{ text: "HELPER-DONE" }]))(other(r)!.next(r)) : isHelper(r, steps.helper) ? [does.shift() ?? { text: "HELPER-DONE" }] : isHelper(r, by.title) ? [lead.shift() ?? { text: "All done." }] : [{ text: "ok" }]));
  const provider = new ClaudeProvider({
    env: { PATH: process.env.PATH, HOME: join(dir, "home"), CLAUDE_CONFIG_DIR: join(dir, "home/.claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    check: (opts, call) => team.check(opts, call),
    pluginHook: (o, plugin, at, event) => team.plugins.hook(plugin, at, event, { folder: o.cwd }, o.threadId),
    tools: createToolbox(team.tools, team, undefined, undefined, undefined, undefined, undefined, { of: (o, plugin) => scriptServer(team.plugins, plugin, { folder: o.cwd }, o.threadId), stop: (id) => team.plugins.stop(id) }),
  });
  const thread = chat(by.agent);
  const opts = (): SessionOptions => ({ threadId: thread.id, nativeSessionId: thread.claudeSessionId ?? crypto.randomUUID(), resume: false, cwd: join(dir, "demo-rewards"), title: "Test", model: { model: "claude-sonnet-4-5", effort: null }, mode: "approval-required", interactionMode: by.mode ?? "default", repoSettings: false, skills: team.skillsFor(thread) });
  session = (await provider.openSession(opts(), t.signal)) as ClaudeSession;
  const events: ProviderEvent[] = [];
  session.on("event", (e) => events.push(e));
  const asked = async (n = 1) => {
    await until(() => events.filter((e) => e.type === "approval.requested").length >= n, "a request for the user", 30_000);
    return events.filter((e) => e.type === "approval.requested")[n - 1]!;
  };
  const { requests } = api;
  const said = (name: string) => requests.filter((r) => isHelper(r, name));
  return { dir, session, events, asked, by: said };
}

test("the lead opens a skill and a page by itself, and a helper asks the user a question", { timeout: 90_000 }, async (t) => {
  const skill = "z7:add-campaign-handler";
  const { dir, session, events, asked, by } = await start(t, (dir) => ({
    helper: "Points investigator",
    lead: [{ tool: "Skill", input: { skill } }, { tool: "Read", input: { file_path: join(dir, "team/repos/demo-rewards/ledger.md") } }, { tool: "Agent", input: { subagent_type: "points-investigator", description: "Look at user 7", prompt: "Why did user 7 get nothing?" } }],
    does: [{ tool: "Agent", input: { subagent_type: "rule-writer", description: "x", prompt: "x" } }, { tool: "mcp__user__ask", input: { question: "Dev or prod?", choices: "dev\nprod", answer: "I decide myself" } }],
  }));
  const turn = ask(session, "I want to add a campaign");
  const card = await asked();
  assert.deepEqual([card.tool, card.helper, card.input.question], ["mcp__user__ask", "points-investigator", "Dev or prod?"]);
  assert.equal(session.answer(card.requestId, true, undefined, withAnswer(card.input, "dev, please")), true);
  const done = (await turn).at(-1)!;
  assert.ok(done.type === "turn.done" && done.status === "completed");

  const lead = by("Team");
  const first = wordsOf([lead[0]!.system, lead[0]!.messages]);
  for (const words of ["GLOBAL-RULE", "REPO-RULE", "ledger.md: you read points or totals", "demo-partner-reports", `${skill}: Add a campaign with its own logic`, "z7:postgres: "]) assert.ok(first.includes(words), words);
  assert.doesNotMatch(first, /PERSONAL|HANDLER-STEPS|LEDGER-TEXT|OVERVIEW-TEXT/);
  assert.ok(["Skill", "Agent", "Read", "Edit"].every((n) => toolsOf(lead[0]!).includes(n)));
  assert.match(JSON.stringify(lead[0]!.tools!.find((x) => x.name === "Agent")) + first, /points-investigator: Finds out why a user did not get points/);
  assert.match(wordsOf(lead[1]!.messages), new RegExp(`HANDLER-STEPS[\\s\\S]*begin at ${dir}/team/repos/demo-rewards/skills/add-campaign-handler`), "the steps come when it is opened");
  assert.match(wordsOf(lead[2]!.messages.at(-1)), /LEDGER-TEXT/);
  assert.equal(events.filter((e) => e.type === "approval.requested").length, 1, "no question for the skill or the page");

  const helper = by("Points investigator");
  const told = wordsOf([helper[0]!.system, helper[0]!.messages]);
  for (const words of ["INVESTIGATOR-TEXT", "REPO-RULE", "there is z7:debug-user-points: open", "Why did user 7 get nothing?"]) assert.ok(told.includes(words), words);
  assert.doesNotMatch(told, /You lead the work|PERSONAL/);
  assert.ok(["Read", "Skill", "mcp__user__ask"].every((n) => toolsOf(helper[0]!).includes(n)));
  assert.deepEqual(toolsOf(helper[0]!).filter((n) => ["Edit", "Write", "Bash", "WebFetch", "Agent", "Task", "Workflow"].includes(n)), ["Agent"]);
  assert.match(wordsOf(helper[1]!.messages.at(-1)), /Blocked: Points investigator may only start [^.]*helper, points-investigator\./, "nobody that is not in the chat");
  assert.equal(by("Coder").length, 0);
  assert.match(wordsOf(helper[2]!.messages.at(-1)), /The user answered:\ndev, please/);
  assert.match(wordsOf(lead.at(-1)!.messages.at(-1)), /HELPER-DONE/, "its result comes back");
});

test("a helper asks before it changes a file; a no is told to it and Stop ends it", { timeout: 90_000 }, async (t) => {
  const write = (name: string) => ({ tool: "Write", input: { file_path: name, content: "x" } });
  const { dir, session, events, asked, by } = await start(t, () => ({
    helper: "Coder",
    lead: [{ tool: "Agent", input: { subagent_type: "coder", description: "Write it", prompt: "Write a file" } }],
    does: [write("a.txt"), write("b.txt")],
  }));
  const turn = ask(session, "Write it");
  const first = await asked();
  assert.deepEqual([first.tool, first.helper], ["Write", "coder"]);
  session.answer(first.requestId, false, "Not this one");
  const second = await asked(2);
  assert.match(wordsOf(by("Coder").at(-1)!.messages.at(-1)), /Not this one/);
  await session.interrupt();
  await turn;
  assert.ok(events.some((e) => e.type === "approval.closed" && e.requestId === second.requestId));
  assert.equal(existsSync(join(dir, "demo-rewards/a.txt")) || existsSync(join(dir, "demo-rewards/b.txt")), false);
});

test("a big job for one: it starts more of its own kind, and those start nobody", { timeout: 90_000 }, async (t) => {
  const part = (n: number) => ({ tool: "Agent", input: { subagent_type: "planner", description: `Part ${n}`, prompt: `PART-${n}` } });
  const { events, session, by } = await start(t, () => ({ helper: "Coder", lead: [part(0)], does: [], others: { Planner: (r) => (/tool_result/.test(wordsOf(r.messages)) ? [] : /PART-0/.test(wordsOf(r.messages)) ? [part(1), part(2)] : [part(3)]) } }));
  const done = (await ask(session, "Plan it")).at(-1)!;
  assert.ok(done.type === "turn.done" && done.status === "completed");
  const all = by("Planner").map((r) => wordsOf(r.messages));
  const first = all.filter((w) => w.includes("PART-0")).at(-1)!;
  assert.doesNotMatch(first, /Blocked/);
  for (const n of [1, 2]) assert.match(all.filter((w) => w.includes(`PART-${n}`) && !w.includes("PART-0")).at(-1)!, /No such tool available: Agent/);
});

// Four levels are tried: the lead, the coder, its tester, and whom that one wants.
test("a helper starts its own, one level deep: who started whom is known, and the deeper one may build too", { timeout: 90_000 }, async (t) => {
  const agent = (type: string) => ({ tool: "Agent", input: { subagent_type: type, description: type, prompt: "Check it" } });
  const { dir, events, session, by } = await start(
    t,
    () => ({
      helper: "Coder",
      lead: [agent("coder")],
      does: [agent("lead"), agent("nobody"), agent(""), { tool: "Workflow", input: { script: "x" } }, ...Array.from({ length: 5 }, () => agent("tester"))],
      others: { Tester: [agent("helper"), agent("coder"), { tool: "Write", input: { file_path: "a.txt", content: "x" } }, { tool: "Bash", input: { command: "echo x > a.txt" } }] },
    }),
  );
  let files = 0;
  session.on("event", (e) => {
    if (e.type !== "approval.requested") return;
    files += 1;
    session.answer(e.requestId, true);
  });
  const done = (await ask(session, "Build it")).at(-1)!;
  assert.ok(done.type === "turn.done" && done.status === "completed");
  const coder = wordsOf(by("Coder").at(-1)!.messages);
  assert.equal(coder.match(/Blocked: Coder may only start planner, debugger, tester, reviewer, ui-designer, investigator, module-writer, specialist, points-investigator, helper, coder\./g)?.length, 3);
  assert.equal(coder.match(/HELPER-DONE/g)?.length, 4);
  assert.match(coder, /Blocked: Coder already started 4 helpers/);
  const refused = events.flatMap((e) => (e.type === "tool.done" && e.isError && /Coder (may only|already)/.test(e.output) ? [e.output] : []));
  assert.ok(refused.length >= 4 && refused.every((o) => o.startsWith("Blocked: ")), "without the words of Claude Code before it");
  const tester = wordsOf(by("Tester").find((r) => r.messages.length > 8)!.messages);
  assert.doesNotMatch(tester, /HELPER-DONE/);
  assert.ok(by("Tester").every((r) => !toolsOf(r).includes("Agent")), "Claude Code doesn't even offer it");
  assert.equal(by("Explorer").length + by("Planner").length, 0);
  assert.equal(existsSync(join(dir, "demo-rewards/a.txt")), true);
  const calls = events.filter((e) => e.type === "tool.started" && e.name === "Agent") as unknown as { toolUseId: string; input: { subagent_type: string }; parent?: string }[];
  assert.equal(calls[0]!.parent ?? null, null);
  assert.ok(calls.filter((c) => c.input.subagent_type === "tester").every((c) => c.parent === calls[0]!.toolUseId));
  assert.ok(files > 0, "the user is asked for what the deeper one changes too");
});

test("Stop ends the deeper one too, and its card says who asks", { timeout: 90_000 }, async (t) => {
  const agent = (type: string) => ({ tool: "Agent", input: { subagent_type: type, description: type, prompt: "Check it" } });
  const { session, events, asked, by } = await start(t, () => ({ helper: "Coder", lead: [agent("coder")], does: [agent("tester")], others: { Tester: [{ tool: "Bash", input: { command: "node check.js" } }] } }));
  const turn = ask(session, "Build it");
  const card = await asked();
  assert.ok(card.type === "approval.requested");
  assert.deepEqual([card.tool, card.helper, card.above], ["Bash", "tester", ["coder"]]);
  await session.interrupt();
  await turn;
  assert.ok(events.some((e) => e.type === "approval.closed" && e.requestId === card.requestId));
  const sent = by("Coder").length + by("Tester").length;
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual([sent, by("Coder").length + by("Tester").length], [2, 2], "nobody goes on");
});

// Brainstorm and Plan are the one way of working, Auto, Code and UI the other.
for (const mode of ["default", "plan"] as const) {
  for (const [agent, title] of [[null, "Team"], ["planner", "Planner"], ["coder", "Coder"]] as const) {
    test(`the repo's own helper is really started: ${agent ?? "nobody picked"}, ${mode}`, { timeout: 90_000 }, async (t) => {
      const { session, events, by } = await start(
        t,
        () => ({
          helper: "Points investigator",
          lead: [{ tool: "Agent", input: { subagent_type: "points-investigator", description: "Look at user 7", prompt: "Why did user 7 get nothing?" } }],
          does: [],
        }),
        { agent, title, mode },
      );
      const done = (await ask(session, "User 7 got no points")).at(-1)!;
      assert.ok(done.type === "turn.done" && done.status === "completed");
      assert.equal(by("Points investigator").length, 1);
      assert.match(wordsOf(by(title).at(-1)!.messages.at(-1)), /HELPER-DONE/);
      assert.equal(events.filter((e) => e.type === "approval.requested").length, 0);
    });
  }
}

test("a plugin the user added: Claude sees its skill and its tool by name, opens the one and calls the other", { timeout: 90_000 }, async (t) => {
  const { session, asked, by } = await start(t, () => ({ helper: "Points investigator", lead: [{ tool: "Skill", input: { skill: "z7:draw" } }, { tool: "mcp__boards__search_notes", input: { text: "login" } }], does: [] }), {
    agent: "lead",
    title: "Team",
    before: async ({ dir, put, team }) => {
      put("kit/.claude-plugin/plugin.json", JSON.stringify({ name: "kit", description: "A kit" }));
      put("kit/skills/draw/SKILL.md", "---\nname: draw\ndescription: Draws a diagram of a flow.\n---\n\nDRAW-STEPS\n");
      put("kit/server.mjs", readFileSync(join(import.meta.dirname, "../../test/fakeToolServer.mjs"), "utf8"));
      put("kit/.mcp.json", JSON.stringify({ mcpServers: { boards: { command: process.execPath, args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs"] } } }));
      const look = await team.plugins.look(join(dir, "kit"));
      assert.deepEqual((await team.plugins.add(look.id, ["plugin:kit"])).added, ["kit"]);
      team.plugins.turn("kit", true);
    },
  });
  const turn = ask(session, "Draw the login");
  const card = await asked();
  assert.equal(card.tool, "mcp__boards__search_notes");
  session.answer(card.requestId, true);
  const events = await turn;
  assert.ok(events.some((e) => e.type === "turn.done" && e.status === "completed"));
  const lead = by("Team");
  const first = wordsOf([lead[0]!.system, lead[0]!.messages]);
  assert.match(first, /z7:draw: Draws a diagram of a flow/);
  assert.doesNotMatch(first, /DRAW-STEPS/, "only its name and what it is for");
  assert.match(JSON.stringify(lead[1]!.messages), /DRAW-STEPS/);
  assert.match(first, /mcp__boards__search_notes/);
  assert.match(JSON.stringify(lead.at(-1)!.messages.at(-1)), /NOTES-SAY search_notes/);
});

test("scripts and hooks of a plugin: what reads runs at once, what changes asks, a hook speaks up and refuses", { timeout: 90_000, skip: process.platform !== "darwin" }, async (t) => {
  const { session, asked, by } = await start(t, () => ({ helper: "Points investigator", lead: [{ tool: "mcp__plugin-kit__look", input: { word: "one" } }, { tool: "mcp__plugin-kit__fix", input: {} }, { tool: "Bash", input: { command: "echo forbidden", description: "x" } }], does: [] }), {
    agent: "lead",
    title: "Team",
    before: async ({ dir, put, team }) => {
      const script = (name: string, more: object) => ({ name, about: `The ${name} script`, command: ["{plugin}/say.sh", name], ...more });
      put("kit/.claude-plugin/plugin.json", JSON.stringify({ name: "kit", z7: { scripts: [script("look", { reads_only: true, fields: [{ name: "word", about: "A word" }] }), script("fix", {})] } }));
      put("kit/say.sh", "#!/bin/sh\necho SCRIPT-SAYS $1\n[ $1 = fix ] && echo x > fixed.txt\nexit 0\n");
      chmodSync(join(dir, "kit/say.sh"), 0o755);
      put("kit/hooks/hooks.json", JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo HOOK-SAYS-HELLO" }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "grep -q forbidden && echo HOOK-REFUSES >&2 && exit 2; exit 0" }] }] } }));
      const look = await team.plugins.look(join(dir, "kit"));
      await team.plugins.add(look.id, ["plugin:kit"]);
      team.plugins.turn("kit", true);
    },
  });
  const turn = ask(session, "Go");
  const card = await asked();
  assert.equal(card.tool, "mcp__plugin-kit__fix", "the one that reads did not ask");
  session.answer(card.requestId, true);
  const events = await turn;
  assert.ok(events.some((e) => e.type === "turn.done" && e.status === "completed"));
  const lead = by("Team");
  assert.match(wordsOf([lead[0]!.system, lead[0]!.messages]), /scripts of the plugin kit: look, fix/);
  const all = JSON.stringify(lead.at(-1)!.messages);
  for (const said of [/HOOK-SAYS-HELLO/, /SCRIPT-SAYS look/, /SCRIPT-SAYS fix/, /HOOK-REFUSES/]) assert.match(all, said);
});
