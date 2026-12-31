// The agent suggests another agent or mode. Only with a yes in time the chat switches. Claude Code is real in the last test, the service behind it is not.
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

function home(t: TestContext, agent = "lead", askMs = 5_000, make?: (s: () => Switches, h: ReturnType<typeof rulesHome>) => Provider) {
  const h = rulesHome(t);
  const folder = join(h.dir, "demo-rewards");
  const fake = new FakeProvider();
  let runs: RunManager;
  let switches: Switches;
  const chats = new Chats({ store: h.store, team: h.team, runs: () => runs } as never);
  const open = () => (switches = new Switches({ askMs, quiet: () => h.team.settings.get().noQuestions, changes: h.team.changes, db: h.db, store: h.store, bus: h.bus, agents: h.team.agents, chats: () => chats, runs: () => runs }));
  open();
  runs = new RunManager({ db: h.db, store: h.store, stream: h.stream, skillsFor: (th) => h.team.skillsFor(th), folderFor: async () => ({ path: folder, notes: [] }), provider: make?.(() => switches, h) ?? fake });
  t.after(() => runs.shutdown());
  const { id } = h.store.createThread({ projectId: h.project.id, model: "claude-sonnet-4-5", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: folder, title: "Export", mode: "auto", agentType: agent, agentSnapshot: h.team.agents.snapshot(h.project.id, agent) });
  let n = 0;
  return {
    ...h, id, fake, chats, runs, open,
    switches: () => switches,
    send: (text: string) => runs.dispatch({ commandId: `s${++n}`, threadId: id, text }),
    to: (name: string | null, { next = `NEXT ${name}`, mode, say = true }: { next?: string; mode?: string; say?: boolean | null } = {}) => {
      const said = switches.tool(id).run({ ...(name === null ? {} : { agent: name }), ...(mode === undefined ? {} : { mode }), why: "It fits", next }) as Promise<string>;
      const ask = switches.view(id);
      if (ask && say !== null) switches.answer(id, ask.id, say);
      return said;
    },
    agent: () => [h.store.getThread(id)!.agentType, (h.store.getThread(id)!.agentSnapshot as AgentSnapshot).title],
    texts: () => h.store.getSnapshot(id, { window: false })!.items.filter((i) => i.type === "user_message").map((i) => i.text!),
    done: () => until(() => h.store.getThread(id)!.runState === "finished" && !switches.waits(id), "all is said"),
  };
}
const answering = (h: ReturnType<typeof home>, text: RegExp) => until(() => h.fake.sessions.some((s) => !s.closed && text.test(s.current?.text ?? "")), String(text)).then(() => h.fake.sessions.find((s) => !s.closed && text.test(s.current?.text ?? ""))!);

test("with questions switched off nobody is asked and nothing switches", async (t) => {
  const h = home(t);
  h.team.settings.update({ noQuestions: true });
  await h.send("Plan it");
  await answering(h, /Plan it/);
  assert.match(await h.to("planner", { say: null }), /switched questions off/);
  assert.deepEqual([h.switches().view(h.id), h.switches().waits(h.id), h.agent()], [null, false, ["lead", "Team"]]);
});

test("with a yes the other one takes over when the answer ends, goes on by itself, and a message that waits comes after it", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("Plan it");
  const a = await answering(h, /Plan it/);
  assert.match(await h.to("planner"), /^The user agreed\. It switches as soon as your answer ends/);
  assert.deepEqual([h.agent(), h.switches().waits(h.id), h.switches().view(h.id)], [["lead", "Team"], true, null]);
  await h.send("And tests");
  a.complete("Handing over.");
  const b = await answering(h, /NEXT planner/);
  assert.match(b.current!.text, /the user agreed that this chat goes on with Planner\. Go on with this/);
  assert.deepEqual(h.agent(), ["planner", "Planner"]);
  assert.match(await h.to("coder"), /^The user agreed/, "with a yes also to one that may more");
  b.complete("Planned.");
  (await answering(h, /NEXT coder/)).complete("Built.");
  (await answering(h, /And tests/)).complete("Yes.");
  await h.done();
  assert.equal(h.texts().length, 4);
  assert.equal(h.store.getThread(h.id)!.runtimeMode, "approval-required", "it still asks as before");
});

test("a no, or no answer in time: it goes on as it is, and doesn't ask again before the next message", async (t) => {
  const h = home(t, "lead", 80);
  h.switches().start();
  await h.send("One");
  const a = await answering(h, /One/);
  const asked = h.to("planner", { say: null });
  const ask = h.switches().view(h.id)!;
  assert.deepEqual([ask.agent, ask.mode, ask.now, ask.why, ask.leftMs > 0 && ask.leftMs <= 80], ["Planner", null, "Team", "It fits", true]);
  assert.match(await asked, /^The user didn't say yes in time, so it stays as it is\. The card stays .* Go on with the work now as Team/);
  assert.deepEqual([h.switches().view(h.id)!.id, h.switches().view(h.id)!.late], [ask.id, true], "it stays there");
  await assert.rejects(h.to("coder", { say: null }), /don't suggest it again/);
  a.complete("ok");
  await h.done();
  assert.deepEqual([h.agent(), h.texts()], [["lead", "Team"], ["One"]]);
  await h.send("Two");
  await answering(h, /Two/);
  assert.equal(h.switches().view(h.id), null, "their next message takes it away");
  assert.throws(() => h.switches().answer(h.id, ask.id, true), /The time to switch was over/);
  assert.match(await h.to("planner", { say: false }), /^The user said no/);
});

test("a yes after the time was over: at once when nothing runs, else when the answer ends; not when the user changed the chat", async (t) => {
  const h = home(t, "lead", 60);
  h.switches().start();
  await h.send("One");
  const a = await answering(h, /One/);
  await h.to(null, { mode: "plan", next: "WORK-IT-OUT", say: null });
  a.complete("ok");
  await until(() => h.store.getThread(h.id)!.runState === "finished", "the answer");
  h.switches().answer(h.id, h.switches().view(h.id)!.id, true);
  const b = await answering(h, /WORK-IT-OUT/);
  assert.deepEqual([h.store.getThread(h.id)!.mode, h.switches().view(h.id)], ["plan", null]);
  await until(() => !h.switches().waits(h.id), "it is given");
  await h.to(null, { mode: "auto", next: "BUILD-IT", say: null });
  h.switches().answer(h.id, h.switches().view(h.id)!.id, true);
  assert.deepEqual([h.store.getThread(h.id)!.mode, h.switches().waits(h.id)], ["plan", true], "it still answers");
  b.complete("ok");
  const c = await answering(h, /BUILD-IT/);
  assert.equal(h.store.getThread(h.id)!.mode, "auto");
  await until(() => !h.switches().waits(h.id), "it is given");
  await h.to("planner", { say: null });
  h.chats.set(h.id, "auto", "reviewer");
  assert.equal(h.switches().view(h.id), null);
  c.complete("ok");
  await h.done();
  assert.equal(h.agent()[0], "reviewer");
});

test("another mode, alone or with an agent", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("Go");
  const a = await answering(h, /Go/);
  await assert.rejects(h.to(null), /That is how it is already/);
  await assert.rejects(h.to(null, { mode: "auto" }), /That is how it is already/);
  await assert.rejects(h.to("nobody"), /Pick an agent from: /);
  await assert.rejects(h.to("rule-writer"), /Pick an agent from: /);
  await h.to(null, { mode: "plan", next: "WORK-IT-OUT" });
  a.complete("ok");
  const b = await answering(h, /WORK-IT-OUT/);
  assert.match(b.current!.text, /goes on with Team in the mode Detail/);
  assert.deepEqual([h.store.getThread(h.id)!.mode, h.store.getThread(h.id)!.interactionMode, h.agent()[0]], ["plan", "plan", "lead"]);
  await h.to("coder", { mode: "auto", next: "BUILD-IT" });
  b.complete("ok");
  (await answering(h, /BUILD-IT/)).complete("ok");
  await h.done();
  assert.deepEqual([h.store.getThread(h.id)!.mode, h.store.getThread(h.id)!.interactionMode, h.agent()[0]], ["auto", "default", "coder"]);
});

test("stopped, or another pick of the user in the meantime: nothing switches", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("One");
  await answering(h, /One/);
  const open = h.to("planner", { say: null });
  await h.runs.stop(h.id);
  assert.match(await open, /^The user didn't say yes/);
  assert.equal(h.switches().view(h.id), null);
  await h.send("Two");
  const b = await answering(h, /Two/);
  await h.to("planner");
  h.chats.set(h.id, "auto", "reviewer");
  b.complete("ok");
  await h.done();
  assert.deepEqual([h.agent(), h.texts()], [["reviewer", "Reviewer"], ["One", "Two"]]);
});

test("not to and fro for ever; a new message of the user begins anew", async (t) => {
  const h = home(t);
  h.switches().start();
  await h.send("Go");
  let s = await answering(h, /Go/);
  for (let i = 0; i < MOST_SWITCHES; i++) {
    await h.to(i % 2 === 0 ? "coder" : "planner", { next: `ROUND-${i}` });
    s.complete("ok");
    s = await answering(h, new RegExp(`ROUND-${i}`));
    await until(() => !h.switches().waits(h.id), "it is given");
  }
  await assert.rejects(h.to("coder"), /switched often enough/);
  s.complete("ok");
  await h.done();
  await h.send("More");
  await answering(h, /More/);
  assert.match(await h.to("coder"), /^The user agreed/);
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

test("the real Claude Code: Team, then Planner in Detail, then Coder on Auto, one conversation, each with its own words and tools; nobody is asked twice", { timeout: 90_000 }, async (t) => {
  const claude = realClaude(t);
  const is = (r: ApiRequest, name: string) => wordsOf(r.system).includes(`You are "${name}"`);
  const hand = (agent: string, mode: string, next: string): ApiBlock => ({ tool: "mcp__user__suggest_switch", input: { agent, mode, why: "It fits", next } });
  const api = await claude.api(async (r) => {
    const last = wordsOf(r.messages.at(-1));
    if (is(r, "Team")) return [/The user agreed\. It switches/.test(last) ? { text: "TEAM-ENDS" } : hand("planner", "plan", "PLAN-IT")];
    if (is(r, "Planner")) return [/The user agreed\. It switches/.test(last) ? { text: "PLANNER-ENDS" } : hand("coder", "auto", "BUILD-IT")];
    return [{ text: is(r, "Coder") ? "BUILT" : "ok" }];
  });
  const h = home(t, "lead", 20_000, (switches, r) => {
    const config = join(r.dir, "home");
    return new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: config, CLAUDE_CONFIG_DIR: join(config, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, check: (opts, call) => r.team.check(opts, call), tools: createToolbox(r.team.tools, r.team, undefined, undefined, (id) => [switches().tool(id)]) });
  });
  h.switches().start();
  // The user presses Switch each time.
  const presses = setInterval(() => { const ask = h.switches().view(h.id); if (ask) h.switches().answer(h.id, ask.id, true); }, 50);
  t.after(() => clearInterval(presses));
  await h.send("Go");
  await until(() => h.store.getSnapshot(h.id, { window: false })!.items.some((i) => i.text === "BUILT"), "the coder answers", 60_000);
  await h.done();
  const coder = api.requests.find((r) => is(r, "Coder"))!;
  const tools = (r: ApiRequest) => (r.tools as { name: string }[]).map((x) => x.name);
  assert.ok(!tools(api.requests.find((r) => is(r, "Planner"))!).includes("Edit"), "a planner changes nothing");
  assert.ok(tools(coder).includes("Edit"));
  assert.match(wordsOf(coder.messages), /TEAM-ENDS[^]*PLAN-IT[^]*PLANNER-ENDS[^]*BUILD-IT/, "it knows all before it");
  assert.equal(h.store.getSnapshot(h.id, { window: false })!.items.filter((i) => i.type === "approval_request").length, 0);
  assert.deepEqual([h.agent(), h.store.getThread(h.id)!.mode], [["coder", "Coder"], "auto"]);
});
