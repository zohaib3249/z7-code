// Which model answers in a chat: picked at the start or later, kept, and refused in plain words.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ModelOption, ProviderView } from "../../../shared/providers.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { registerChatMethods } from "../chats/methods.ts";
import { threadFromRow } from "../chats/store.ts";
import { RunManager } from "../runs/RunManager.ts";
import { until } from "../test/fakeClaude.ts";
import { fakeGitHub } from "../test/fakeGitHub.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerWorkMethods } from "./methods.ts";

function setup(t: TestContext) {
  const s = fakeGitHub(t);
  const { work, team, store } = s;
  const provider = new FakeProvider();
  const runs = new RunManager({ db: s.db, store, stream: s.stream, provider, folderFor: (th, text, sig) => work.chats.folderFor(th, text, sig) });
  work.connect(runs);
  t.after(() => runs.shutdown());
  const registry = new MethodRegistry();
  registerWorkMethods(registry, work, { store, runs, team });
  registerChatMethods(registry, store);
  team.settings.update({ workingFolder: s.working });
  const web = s.clone(s.onHub("acme", "web"), "web").project.id;
  /** What came back, or the words of the refusal. */
  const ask = async (method: string, params: unknown) => {
    const r = await registry.call(method, params, true);
    return r.ok ? r.result : r.error.message;
  };
  const start = async (more: Record<string, unknown> = {}) => (await ask("chat.start", { commandId: randomUUID(), projectId: WITHOUT_REPO, mode: "auto", agent: null, from: { new: null }, text: "One", attachments: [], ...more })) as { threadId: string };
  const now = (id: string) => {
    const { model, effort } = store.getThread(id)!;
    return [model, effort];
  };
  const say = (threadId: string, text: string) => runs.dispatch({ commandId: randomUUID(), threadId, text });
  return { ...s, provider, runs, web, ask, start, now, say, done: (id: string) => until(() => store.getThread(id)!.runState === "finished", "the answer") };
}

test("a new chat gets what was picked, else the agent's own, else the repo's, else the usual one", async (t) => {
  const s = setup(t);
  const { threadId } = await s.start({ model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual((await s.provider.answering("One")).opts.model, { model: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(s.now(threadId), ["claude-opus-5-5", "high"]);
  assert.deepEqual(s.now((await s.start()).threadId), ["opus", null]);
  s.db.prepare("UPDATE projects SET default_model = 'sonnet' WHERE id = ?").run(s.web);
  assert.deepEqual(s.now((await s.start({ projectId: s.web })).threadId), ["sonnet", null]);
  assert.deepEqual(s.now((await s.start({ projectId: s.web, model: "haiku" })).threadId), ["haiku", null]);
  t.mock.method(s.team.agents, "snapshot", (() => ({ name: "reviewer", title: "Reviewer", model: "fable", helpers: [], uses: [], context: [] })) as never);
  assert.deepEqual(s.now((await s.start({ projectId: s.web })).threadId), ["fable", null]);
  assert.deepEqual(s.now((await s.start({ projectId: s.web, model: "haiku", effort: "low" })).threadId), ["haiku", "low"], "the pick counts more");
});

test("an agent with a model of another program: in every way of working, also when a chat starts by itself, but never in a conversation Claude has", async (t) => {
  const s = setup(t);
  const { threadId } = await s.start({ projectId: s.web });
  const { offered } = (s.work.chats as unknown as { deps: { offered: { check(model: string, effort: string | null): Promise<void> } } }).deps;
  const real = offered.check.bind(offered);
  let on = true;
  t.mock.method(offered, "check", async (model: string, effort: string | null) => (on && model === "codex:big" ? undefined : real(model, effort)));
  t.mock.method(s.team.agents, "snapshot", (() => ({ name: "reviewer", title: "Reviewer", model: "codex:big", helpers: [], uses: [], context: [] })) as never);
  assert.equal(s.now((await s.start({ projectId: s.web })).threadId)[0], "codex:big");
  assert.equal(s.now((await s.start({ projectId: s.web, mode: "plan" })).threadId)[0], "codex:big");
  assert.equal(s.now((await s.work.chats.start({ commandId: randomUUID(), projectId: s.web, mode: "auto", agent: null, from: { new: null }, text: "One", attachments: [], source: "schedule" })).threadId)[0], "codex:big");
  on = false;
  assert.equal(s.now((await s.start({ projectId: s.web })).threadId)[0], "opus", "it was switched off");
  s.work.chats.set(threadId, "auto", "reviewer");
  assert.equal(s.now(threadId)[0], "opus");
});

test("what no chat can have is refused in plain words, and nothing is left of it", async (t) => {
  const s = setup(t);
  assert.match(String(await s.start({ model: "gpt" })), /^Claude has no model “gpt” here\. Pick one/);
  assert.match(String(await s.start({ model: "cursor:gpt-5.5" })), /^Cursor has no model “gpt-5\.5” here\./);
  assert.match(String(await s.start({ model: "claude-opus-4-6", effort: "xhigh" })), /^Opus 4\.6 can't work with the effort “Very high”\./);
  assert.equal(s.store.listThreads().length, 0);
  const { threadId } = await s.start();
  assert.match(String(await s.ask("thread.model", { threadId, model: "nope", effort: null })), /has no model/);
  assert.match(String(await s.ask("thread.model", { threadId: "gone", model: "opus", effort: null })), /no longer exists/);
  assert.deepEqual(s.now(threadId), ["opus", null]);
});

test("switched while Claude answers: this answer keeps its model, those that wait get the new one, in the same conversation", async (t) => {
  const s = setup(t);
  const { threadId } = await s.start();
  const first = await s.provider.answering("One");
  await s.say(threadId, "Two");
  assert.deepEqual(await s.ask("thread.model", { threadId, model: "sonnet", effort: "low" }), {});
  assert.equal(s.store.getThread(threadId)!.runState, "running");
  first.complete("1");
  const second = await s.provider.answering("Two");
  assert.deepEqual([second.opts.model, second.opts.resume, second.opts.nativeSessionId], [{ model: "sonnet", effort: "low" }, true, first.opts.nativeSessionId]);
  second.complete("2");
  await s.done(threadId);
  assert.deepEqual(s.store.getSnapshot(threadId)!.runs.map((r) => r.model), ["opus", "sonnet"]);
  assert.deepEqual([threadFromRow(s.db.prepare("SELECT * FROM threads WHERE id = ?").get(threadId)!)].map((th) => [th.model, th.effort]), [["sonnet", "low"]], "it is kept");
});

test("another way of working or agent, and a repo that is connected, keep what the user picked", async (t) => {
  const s = setup(t);
  const { threadId } = await s.start({ projectId: s.web, model: "sonnet", effort: "low" });
  assert.deepEqual(await s.ask("thread.set", { threadId, mode: "debug", agent: "lead" }), {});
  assert.deepEqual(s.now(threadId), ["sonnet", "low"]);
  await s.ask("thread.set", { threadId, mode: "auto", agent: "reviewer" });
  assert.deepEqual(s.now(threadId), ["sonnet", "low"]);
  t.mock.method(s.team.agents, "snapshot", (() => ({ name: "coder", title: "Coder", model: "fable", helpers: [], uses: [], context: [] })) as never);
  await s.ask("thread.set", { threadId, mode: "auto", agent: "coder" });
  assert.deepEqual(s.now(threadId), ["fable", null], "this one has its own");
  t.mock.restoreAll();

  s.db.prepare("UPDATE projects SET default_model = 'haiku' WHERE id = ?").run(s.web);
  for (const [text, pick, after] of [["Picked", { model: "sonnet", effort: "low" }, ["sonnet", "low"]], ["Usual", {}, ["haiku", null]]] as const) {
    const plain = await s.start({ text, ...pick });
    (await s.provider.answering(text)).complete("ok");
    await s.done(plain.threadId);
    assert.deepEqual(await s.ask("chat.connect", { threadId: plain.threadId, projectId: s.web, from: { new: `b-${text}` } }), { threadId: plain.threadId });
    assert.deepEqual(s.now(plain.threadId), after);
  }
});

test("the programs: Claude is the first, with its models and what they can do; it can't be switched off", async (t) => {
  const s = setup(t);
  const { providers } = (await s.ask("providers.list", {})) as { providers: ProviderView[] };
  assert.deepEqual([providers[0]!.id, providers[0]!.on, providers[0]!.models[0]], ["claude", true, { id: "opus", label: "Opus (latest)", provider: "claude", efforts: ["low", "medium", "high", "xhigh", "max"], context: 1_000_000 }]);
  assert.deepEqual((await s.ask("models.list", {})) as ModelOption[], providers[0]!.models);
  assert.match(String(await s.ask("providers.turn", { id: "claude", on: false })), /^Claude stays on/);
});
