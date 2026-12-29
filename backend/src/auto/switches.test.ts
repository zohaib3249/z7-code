// On Auto an agent hands the chat to another one, which really takes over. Claude Code is real in the last test, the service behind it is not.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import { RunManager } from "../runs/RunManager.ts";
import type { AgentSnapshot } from "../skills/types.ts";
import { until } from "../test/fakeClaude.ts";
import { type ApiBlock, type ApiRequest, wordsOf } from "../test/fakeClaudeApi.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { realClaude } from "../test/realClaude.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import type { Provider } from "../providers/types.ts";
import { Chats } from "../workspace/chats.ts";
import { MOST_SWITCHES, Switches } from "./switches.ts";

function home(t: TestContext, agent = "lead", make?: (s: () => Switches, h: ReturnType<typeof rulesHome>) => Provider) {
  const h = rulesHome(t);
  const folder = join(h.dir, "demo-rewards");
  const fake = new FakeProvider();
  let runs: RunManager;
  let switches: Switches;
  const chats = new Chats({ store: h.store, team: h.team, runs: () => runs } as never);
  const open = () => (switches = new Switches({ db: h.db, store: h.store, bus: h.bus, agents: h.team.agents, chats: () => chats, runs: () => runs }));
  open();
  runs = new RunManager({ db: h.db, store: h.store, stream: h.stream, skillsFor: (th) => h.team.skillsFor(th), folderFor: async () => ({ path: folder, notes: [] }), provider: make?.(() => switches, h) ?? fake });
  t.after(() => runs.shutdown());
  const { id } = h.store.createThread({ projectId: h.project.id, model: "claude-sonnet-4-5", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: folder, title: "Export", mode: "auto", agentType: agent, agentSnapshot: h.team.agents.snapshot(h.project.id, agent) });
  let n = 0;
  return {
    ...h, id, fake, chats, runs, open,
    switches: () => switches,
    send: (text: string) => runs.dispatch({ commandId: `s${++n}`, threadId: id, text }),
    to: (name: string, next = `NEXT ${name}`) => switches.tool(id).run({ agent: name, why: "It fits", next }) as Promise<string>,
    agent: () => [h.store.getThread(id)!.agentType, (h.store.getThread(id)!.agentSnapshot as AgentSnapshot).title],
    texts: () => h.store.getSnapshot(id, { window: false })!.items.filter((i) => i.type === "user_message").map((i) => i.text!),
    done: () => until(() => h.store.getThread(id)!.runState === "finished" && !switches.waits(id), "all is said"),
  };
}
const answering = (h: ReturnType<typeof home>, text: RegExp) => until(() => h.fake.sessions.some((s) => !s.closed && text.test(s.current?.text ?? "")), String(text)).then(() => h.fake.sessions.find((s) => !s.closed && text.test(s.current?.text ?? ""))!);

test("the other one takes over when the answer ends, goes on by itself, and a message that waits comes after it", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("Plan it");
  const a = await answering(h, /Plan it/);
  assert.match(await h.to("planner"), /^Planner takes over as soon as your answer ends/);
  assert.deepEqual([h.agent(), h.switches().waits(h.id)], [["lead", "Team"], true]);
  await h.send("And tests");
  a.complete("Handing over.");
  const b = await answering(h, /NEXT planner/);
  assert.match(b.current!.text, /Team handed this chat to you, Planner/);
  assert.deepEqual(h.agent(), ["planner", "Planner"]);
  b.complete("Planned.");
  (await answering(h, /And tests/)).complete("Yes.");
  await h.done();
  assert.equal(h.texts().length, 3);
  assert.equal(h.store.getThread(h.id)!.runtimeMode, "approval-required", "it still asks as before");
});

test("stopped, or another pick of the user in the meantime: nobody takes over", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("One");
  await answering(h, /One/);
  await h.to("planner");
  await h.runs.stop(h.id);
  await until(() => !h.switches().waits(h.id), "it is dropped");
  await h.send("Two");
  const b = await answering(h, /Two/);
  await h.to("planner");
  h.chats.set(h.id, "auto", "reviewer");
  b.complete("ok");
  await h.done();
  assert.deepEqual([h.agent(), h.texts()], [["reviewer", "Reviewer"], ["One", "Two"]]);
});

test("the pick of the user sets the limits: a planner doesn't become a coder, a team may be anybody and come back", async (t) => {
  const h = home(t, "planner");
  await assert.rejects(h.to("coder"), /The user picked Planner for this chat, and Coder changes files[^]*they can pick Coder under the message box/);
  await assert.rejects(h.to("lead"), /changes files/);
  assert.match(await h.to("reviewer"), /^Reviewer takes over/);
  await assert.rejects(h.to("planner"), /Pick one of: /, "itself");
  await assert.rejects(h.to("rule-writer"), /Pick one of: /);
  h.chats.set(h.id, "auto", "lead");
  assert.match(await h.to("coder"), /^Coder takes over/, "the user's newest pick counts");
  h.chats.set(h.id, "plan", "lead");
  await assert.rejects(h.to("coder"), /Only on Auto/);
});

test("not to and fro for ever; a new message of the user begins anew", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("Go");
  let s = await answering(h, /Go/);
  for (let i = 0; i < MOST_SWITCHES; i++) {
    await h.to(i % 2 === 0 ? "coder" : "planner", `ROUND-${i}`);
    s.complete("ok");
    s = await answering(h, new RegExp(`ROUND-${i}`));
    await until(() => !h.switches().waits(h.id), "it is given");
  }
  await assert.rejects(h.to("coder"), /changed often enough/);
  s.complete("ok");
  await h.done();
  await h.send("More");
  await answering(h, /More/);
  assert.match(await h.to("coder"), /^Coder takes over/, "from the planner it became, as the user picked the team");
});

test("closed just before the other one began: it begins after the start", async (t) => {
  const h = home(t);
  await h.send("Go");
  const a = await answering(h, /Go/);
  await h.to("coder");
  a.complete("ok");
  await until(() => h.store.getThread(h.id)!.runState === "finished", "the answer");
  h.open().start();
  (await answering(h, /NEXT coder/)).complete("Built.");
  await h.done();
  assert.deepEqual(h.agent(), ["coder", "Coder"]);
});

test("the real Claude Code: Team, Planner and Coder one after the other in one conversation, each with its own words and tools", { timeout: 90_000 }, async (t) => {
  const claude = realClaude(t);
  const is = (r: ApiRequest, name: string) => wordsOf(r.system).includes(`You are "${name}"`);
  const hand = (agent: string, next: string): ApiBlock => ({ tool: "mcp__user__switch_agent", input: { agent, why: "It fits", next } });
  const api = await claude.api(async (r) => {
    const last = wordsOf(r.messages.at(-1));
    if (is(r, "Team")) return [/takes over as soon/.test(last) ? { text: "TEAM-ENDS" } : hand("planner", "PLAN-IT")];
    if (is(r, "Planner")) return [/takes over as soon/.test(last) ? { text: "PLANNER-ENDS" } : hand("coder", "BUILD-IT")];
    return [{ text: is(r, "Coder") ? "BUILT" : "ok" }];
  });
  const h = home(t, "lead", (switches, r) => {
    const config = join(r.dir, "home");
    return new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: config, CLAUDE_CONFIG_DIR: join(config, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, check: (opts, call) => r.team.check(opts, call), tools: createToolbox(r.team.tools, r.team, undefined, undefined, (id) => [switches().tool(id)]) });
  });
  h.switches().start();
  await h.send("Go");
  await until(() => h.store.getSnapshot(h.id, { window: false })!.items.some((i) => i.text === "BUILT"), "the coder answers", 60_000);
  await h.done();
  const coder = api.requests.find((r) => is(r, "Coder"))!;
  const tools = (r: ApiRequest) => (r.tools as { name: string }[]).map((x) => x.name);
  assert.ok(!tools(api.requests.find((r) => is(r, "Planner"))!).includes("Edit"), "a planner changes nothing");
  assert.ok(tools(coder).includes("Edit"));
  assert.match(wordsOf(coder.messages), /TEAM-ENDS[^]*PLAN-IT[^]*PLANNER-ENDS[^]*BUILD-IT/, "it knows all before it");
  assert.deepEqual(h.agent(), ["coder", "Coder"]);
});
