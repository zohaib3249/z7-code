// Chats with another program than Claude, through the app: the real guardrails, cards, agents and lock, a stand-in program.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { ProviderView } from "../../../shared/providers.ts";
import type { ApprovalPayload } from "../chats/types.ts";
import { lockAround } from "../lib/lock.ts";
import { ProviderRouter } from "../providers/router.ts";
import { RunManager } from "../runs/RunManager.ts";
import { Stops } from "../limits/stops.ts";
import { until } from "../test/fakeClaude.ts";
import { fakeGitHub } from "../test/fakeGitHub.ts";
import { fakePrograms } from "../test/fakePrograms.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerWorkMethods } from "./methods.ts";

function setup(t: TestContext) {
  const s = fakeGitHub(t);
  const { team, store } = s;
  const dataDir = join(s.dir, "data");
  const programs = fakePrograms(t, { dataDir, isOn: (id) => team.settings.get().otherPrograms.includes(id), check: (opts, call) => team.check(opts, call) });
  lockAround(dataDir, 0);
  const work = s.newWork({ others: programs.others });
  t.after(() => work.stop());
  const claude = new FakeProvider();
  const stops: Stops = new Stops({ db: s.db, store, settings: team.settings, limits: team.guard.limits, changes: team.changes, read: async () => ({ plan: false, windows: [] }), runs: () => runs });
  const start = () => new RunManager({ db: s.db, store, stream: s.stream, limits: stops, provider: new ProviderRouter(claude, programs.others), skillsFor: (th) => team.skillsFor(th), asks: work.asks, folderFor: (th, text, sig) => work.chats.folderFor(th, text, sig) });
  let runs = start();
  work.connect(runs);
  t.after(() => runs.shutdown());
  const registry = new MethodRegistry();
  registerWorkMethods(registry, work, { store, runs, team });
  team.settings.update({ workingFolder: s.working });
  const web = s.clone(s.onHub("acme", "web"), "web").project.id;
  const ask = async (method: string, params: unknown) => {
    const r = await registry.call(method, params, true);
    return r.ok ? r.result : r.error.message;
  };
  const chat = async (steps: unknown[], more: Record<string, unknown> = {}) => (await ask("chat.start", { commandId: randomUUID(), projectId: web, mode: "auto", agent: null, from: { new: `b-${randomUUID().slice(0, 6)}` }, text: JSON.stringify(steps), attachments: [], model: "opencode:big", effort: "high", ...more })) as { threadId: string };
  const items = (id: string) => store.getSnapshot(id, { window: false })!.items;
  const texts = (id: string, type = "assistant_message") => items(id).filter((i) => i.type === type).map((i) => i.text);
  const done = (id: string) => until(() => ["finished", "failed", "idle"].includes(store.getThread(id)!.runState) && !runs.isAnswering(id), "the answer");
  const say = async (threadId: string, steps: unknown[] | string) => {
    await runs.dispatch({ commandId: randomUUID(), threadId, text: typeof steps === "string" ? steps : JSON.stringify(steps) });
  };
  const card = async (id: string) => {
    await until(() => items(id).some((i) => i.type === "approval_request" && i.status === "pending"), "the card");
    return items(id).find((i) => i.type === "approval_request" && i.status === "pending")!;
  };
  return {
    ...s,
    ...programs,
    work,
    claude,
    stops,
    web,
    ask,
    chat,
    items,
    texts,
    done,
    say,
    card,
    registry,
    runs: () => runs,
    restart: async () => {
      await runs.shutdown();
      runs = start();
    },
  };
}
type S = ReturnType<typeof setup>;
const listed = async (s: S) => ((await s.ask("providers.list", {})) as { providers: ProviderView[] }).providers;

test("the list: looked at once, off until the user turns it on, and what is off can't be picked", async (t) => {
  const s = setup(t);
  assert.deepEqual((await listed(s)).map((p) => [p.id, p.on]), [["claude", true], ["opencode", false], ["codex", false]]);
  while ((await listed(s)).some((p) => p.state === "looking")) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual((await listed(s)).map((p) => p.state), ["ready", "ready", "ready"]);
  assert.deepEqual((await listed(s))[1]!.modes, ["auto", "brainstorm", "investigate", "debug"]);
  assert.match(String(await s.chat([["say", "Hi"]])), /^OpenCode is switched off\. Turn it on in Settings/);
  assert.deepEqual(await s.ask("providers.turn", { id: "opencode", on: true }), {});
  assert.match(String(await s.chat([["say", "Hi"]], { mode: "plan" })), /^OpenCode can't work in Detail/);
  assert.match(String(await s.chat([["say", "Hi"]], { model: "opencode:none", effort: null })), /^OpenCode has no model “none” here/);
  s.make("signed-out");
  await s.ask("providers.list", { again: true });
  assert.match(String(await s.chat([["say", "Hi"]])), /^OpenCode is not signed in\. Set it up in Settings, under Providers\./);
});

test("models can be hidden and added by name; the settings keep them", async (t) => {
  const s = setup(t);
  while ((await listed(s)).some((p) => p.state === "looking")) await new Promise((r) => setTimeout(r, 20));
  const models = async (id: string) => (await listed(s)).find((p) => p.id === id)!.models;
  await s.ask("providers.turn", { id: "opencode", on: true });
  assert.deepEqual(await s.ask("providers.show", { models: ["opencode:big"], on: false }), {});
  assert.equal((await models("opencode")).find((m) => m.id === "opencode:big")!.hidden, true);
  await s.ask("providers.show", { models: ["opencode:big"], on: true });
  assert.equal((await models("opencode")).some((m) => m.hidden), false);

  assert.deepEqual(await s.ask("providers.ownModel", { id: "opencode", model: " mine/new ", on: true }), {});
  assert.deepEqual((await models("opencode")).at(-1), { id: "opencode:mine/new", label: "mine/new", provider: "opencode", efforts: [], own: true });
  assert.match(String(await s.ask("providers.ownModel", { id: "opencode", model: "mine/new", on: true })), /in the list already/);
  assert.match(String(await s.ask("providers.ownModel", { id: "opencode", model: "a b", on: true })), /can't be the name/);
  assert.match(String(await s.ask("providers.ownModel", { id: "claude", model: "opencode:x", on: true })), /can't be the name/);
  await s.work.agentPrograms.check("opencode:mine/new", null);
  await s.ask("providers.ownModel", { id: "claude", model: "claude-next-1", on: true });
  await s.work.agentPrograms.check("claude-next-1", null);
  await s.ask("providers.ownModel", { id: "opencode", model: "mine/new", on: false });
  await assert.rejects(s.work.agentPrograms.check("opencode:mine/new", null), /has no model/);
});

test("signing in runs only the server's own command, for the page only; when it ends the program is looked at again and turned on", async (t) => {
  const s = setup(t);
  const old = [process.env.SHELL, process.env.PATH] as const;
  t.after(() => {
    if (old[0] === undefined) delete process.env.SHELL;
    else process.env.SHELL = old[0];
    process.env.PATH = old[1];
  });
  // Stands in for the user's shell: it notes what it was told to run, and "signs in".
  const said = join(s.root, "said.txt");
  const shell = join(s.root, "shell");
  writeFileSync(shell, `#!/bin/sh\nprintf '%s' "$*" > "${said}"\nrm -f "${join(s.home, ".fake/signed-out")}"\n`, { mode: 0o755 });
  process.env.SHELL = shell;
  s.make("signed-out");
  await listed(s);
  while ((await listed(s)).some((p) => p.state === "looking")) await new Promise((r) => setTimeout(r, 20));
  const before = (await listed(s))[1]!;
  assert.deepEqual([before.state, before.on, before.setUp], ["signed-out", false, { "sign-in": { command: "opencode login", runs: true } }]);

  const how = { id: "opencode", what: "sign-in", cols: 80, rows: 12 };
  const refused = await s.registry.call("providers.setUp", how, false);
  assert.equal(refused.ok, false, "a program that is not the page can't");
  assert.match(String(await s.ask("providers.setUp", { ...how, what: "install" })), /nothing to do for OpenCode/);
  assert.match(String(await s.ask("providers.setUp", { ...how, what: "rm -rf x" })), /Reload the page/);
  assert.equal(existsSync(said), false);

  assert.equal(typeof ((await s.ask("providers.setUp", { ...how, command: "touch evil" })) as { id: string }).id, "string");
  const end = Date.now() + 10_000;
  while (!(await listed(s))[1]!.on && Date.now() < end) await new Promise((r) => setTimeout(r, 30));
  assert.equal(readFileSync(said, "utf8"), "-l -i -c opencode login");
  const after = (await listed(s))[1]!;
  assert.deepEqual([after.state, after.on], ["ready", true]);
  assert.deepEqual(((await s.ask("terminal.list", { threadId: "provider:opencode" })) as { terminals: unknown[] }).terminals, [], "a good end closes it");
});

test("a whole chat: its answer, a card, a guardrail of the user, and after a restart it still knows", async (t) => {
  const s = setup(t);
  await s.ask("providers.turn", { id: "opencode", on: true });
  s.team.guard.save(null, null, "never", "change *.sql", false);
  s.team.guard.save(null, null, "ask", "run touch", false);
  const { threadId } = await s.chat([["with"], ["write", "a.txt"], ["run", "touch made.txt"]]);
  const asked = await s.card(threadId);
  assert.equal((asked.payload as ApprovalPayload).words, "run touch made.txt");
  const folder = s.store.getThread(threadId)!.worktreePath!;
  assert.deepEqual([existsSync(join(folder, "a.txt")), existsSync(join(folder, "made.txt"))], [true, false], "Auto changes files without a card, like with Claude");
  await s.runs().answerApproval(threadId, asked.id, { choice: "chat" });
  await s.done(threadId);
  assert.deepEqual([existsSync(join(folder, "made.txt")), s.texts(threadId)], [true, ["big high"]]);

  await s.say(threadId, [["write", "x.sql"], ["say", "never here"]]);
  await s.done(threadId);
  assert.equal(existsSync(join(folder, "x.sql")), false);
  assert.match(s.texts(threadId).at(-1)!, /You said: <note>[\s\S]*This was not done:[\s\S]*Go on with what the user asked for/);
  assert.equal(s.team.guard.lastWeek()[0]!.chat!.id, threadId);

  await s.restart();
  await s.say(threadId, [["said"]]);
  await s.done(threadId);
  const said = s.texts(threadId).at(-1)!;
  assert.match(said, /touch made\.txt/);
  assert.match(said, /You do the whole piece of work yourself/);
  assert.doesNotMatch(said, /mcp__|ToolSearch|AskUserQuestion|SendMessage|Agent tool/, "nothing about tools it doesn't have");
});

test("it is told who it is, and nothing tells it that it is Claude", async (t) => {
  const s = setup(t);
  await s.ask("providers.turn", { id: "opencode", on: true });
  for (const more of [{}, { projectId: WITHOUT_REPO, from: { new: null } }]) {
    const { threadId } = await s.chat([["said"]], more);
    assert.equal(typeof threadId, "string");
    await s.done(threadId);
    const said = s.texts(threadId).at(-1)!;
    assert.match(said, /You are the model \W*big\W*, and the program OpenCode runs you\. You are not Claude/);
    assert.doesNotMatch(said.replaceAll("You are not Claude", ""), /Claude/);
  }
});

test("one of the two programs goes on where the other was: a summary, a note, and never an old conversation", async (t) => {
  const s = setup(t);
  await s.ask("providers.turn", { id: "opencode", on: true });
  const { threadId } = await s.chat("x" as never, { model: undefined, effort: undefined, text: "The colour is green", mode: "investigate" });
  const first = await s.claude.answering("The colour is green");
  first.complete("I know: green");
  await s.done(threadId);

  assert.deepEqual(await s.ask("thread.model", { threadId, model: "opencode:big", effort: null }), {});
  await s.say(threadId, [["said"]]);
  await s.done(threadId);
  assert.match(s.texts(threadId).at(-1)!, /I know: green/);
  assert.match(s.texts(threadId, "notice").join(), /OpenCode goes on from here/);

  assert.deepEqual(await s.ask("thread.model", { threadId, model: "sonnet", effort: null }), {});
  await s.say(threadId, "And now?");
  const back = await s.claude.answering("And now?");
  assert.deepEqual([back.opts.resume, back.opts.nativeSessionId === first.opts.nativeSessionId, back.opts.copyOf], [false, false, undefined]);
  assert.match(back.current!.text, /I know: green/);
  back.complete("Still green");
  await s.done(threadId);
  assert.match(s.texts(threadId, "notice").at(-1)!, /^Claude goes on from here/);

  await s.ask("thread.model", { threadId, model: "haiku", effort: null });
  await s.say(threadId, "Same program");
  assert.equal((await s.claude.answering("Same program")).opts.resume, true);
});

test("Claude's own limit stops only Claude; the button stops all", async (t) => {
  const s = setup(t);
  await s.ask("providers.turn", { id: "opencode", on: true });
  s.db.prepare("INSERT INTO limit_stops (id, why, account, mark, until, waits, lifted, created_at) VALUES ('a', 'five_hour', 'main', 80, ?, 0, 0, ?)").run(new Date(Date.now() + 3_600_000).toISOString(), new Date().toISOString());
  assert.equal(s.stops.hold()!.why, "five_hour");
  const { threadId } = await s.chat([["say", "Hi"]]);
  await s.done(threadId);
  assert.deepEqual(s.texts(threadId), ["Hi"]);
  s.stops.stopAll();
  assert.equal(s.stops.hold(threadId)!.why, "you");
});

test("switched off or without the program: the answer says what to do; Stop ends a real one", async (t) => {
  const s = setup(t);
  await s.ask("providers.turn", { id: "opencode", on: true });
  const { threadId } = await s.chat([["say", "Hm"], ["wait", 30_000]]);
  await until(() => s.texts(threadId).length === 1, "the first words");
  await s.runs().stop(threadId);
  await until(() => !s.runs().isAnswering(threadId), "the end");
  assert.equal(s.store.getSnapshot(threadId)!.runs[0]!.status, "interrupted");
  await s.ask("providers.turn", { id: "opencode", on: false });
  await s.restart();
  await s.say(threadId, [["say", "Hi"]]);
  await until(() => s.store.getSnapshot(threadId)!.runs.at(-1)!.status === "failed", "the refusal");
  assert.match(s.store.getSnapshot(threadId)!.runs.at(-1)!.errorText!, /^OpenCode is switched off/);
});

test("where only Claude can work, another program can't be picked", async (t) => {
  const s = setup(t);
  await s.ask("providers.turn", { id: "opencode", on: true });
  const { threadId } = await s.chat("x" as never, { model: undefined, effort: undefined, text: "Plan it", mode: "plan" });
  const pick = () => s.ask("thread.model", { threadId, model: "opencode:big", effort: null });
  assert.match(String(await pick()), /can't work in Detail/);
  await s.ask("thread.set", { threadId, mode: "auto", agent: "lead" });
  // During steps the switch is not refused: the steps end, and the program answers the next message.
  const left: string[] = [];
  s.work.chats.goesOn = () => true;
  s.work.chats.leaveSteps = async (id, why) => void left.push(`${id} ${why}`);
  assert.deepEqual(await pick(), {});
  assert.equal(left.length, 1);
  assert.match(left[0]!, /switched to OpenCode, so the steps stopped/);
  assert.equal(s.store.getThread(threadId)!.model, "opencode:big");
  s.work.chats.goesOn = () => false;
  assert.match(String(await s.ask("thread.set", { threadId, mode: "plan", agent: "lead" })), /can't work in Detail/);
  // The user adds a repo by hand, and the same program works there.
  const added = (await s.ask("chat.connect", { threadId, projectId: s.web, from: { new: "other" } })) as { threadId: string };
  const part = s.store.getThread(added.threadId)!;
  assert.deepEqual([part.partOf, part.model, part.branch], [threadId, "opencode:big", "other"]);
});
