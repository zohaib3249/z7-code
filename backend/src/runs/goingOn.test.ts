// What a chat does by itself: after a restart, after Claude's usage limit, and with messages that wait.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { RunManager, type RunManagerDeps } from "./RunManager.ts";

function setup(t: TestContext) {
  const deps = newStore();
  const provider = new FakeProvider();
  const newManager = (extra: Partial<RunManagerDeps> = {}) => {
    const m = new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, retryMs: 5, stopGraceMs: 30, ...extra });
    t.after(() => m.shutdown());
    return m;
  };
  const dir = mkdtempSync(join(tmpdir(), "z7-going-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const threadId = seedThread(deps.store, { worktreePath: dir }).id;
  let n = 0;
  const send = (m: RunManager, text: string, to = threadId) => m.dispatch({ commandId: `c${++n}`, threadId: to, text });
  const run = (id: string) => deps.store.getRun(id)!;
  const ended = (id: string) => until(() => run(id).completedAt !== null, `run ${id} to end`, 2000);
  const items = () => deps.store.getSnapshot(threadId, { window: false })!.items;
  const runs = () => deps.store.getSnapshot(threadId, { window: false })!.runs;
  const notices = () => items().filter((i) => i.type === "notice").map((i) => i.text);
  return { ...deps, provider, newManager, dir, threadId, send, run, runs, ended, items, notices };
}
const conflict = (e: unknown) => e instanceof AppError && e.code === "conflict";
const answering = (p: FakeProvider, words: RegExp) => until(() => p.sessions.some((s) => !s.closed && s.current && words.test(s.current.text)), `Claude gets ${words}`, 2000).then(() => p.sessions.find((s) => !s.closed && s.current && words.test(s.current.text))!);

test("after a restart a cut-off answer goes on by itself, before the message that waits; its open card is closed", async (t) => {
  const { provider, newManager, threadId, send, run, items, runs, notices, ended } = setup(t);
  const m = newManager();
  const a = await send(m, "one");
  const b = await send(m, "two");
  const s = await provider.answering("one");
  s.say("half");
  s.askFor("t1");
  await m.shutdown();

  const next = newManager();
  next.recover();
  assert.equal(run(a.runId).status, "interrupted");
  assert.equal(items().some((i) => i.status === "pending" || i.status === "running"), false);
  assert.match(notices().join(), /goes on where it was cut off/);
  const again = await answering(provider, /Continue where you left off/);
  assert.equal(again.opts.resume, true);
  const [cont] = runs().filter((r) => r.source === "restart_continue");
  assert.deepEqual([cont!.continuationOfRunId, run(b.runId).status], [a.runId, "queued"]);
  again.complete("done", "m2");
  (await provider.answering("two")).complete("2", "m3");
  await ended(b.runId);
  assert.deepEqual(runs().map((r) => r.id), [a.runId, cont!.id, b.runId], "shown in the order Claude got them");
  next.recover();
  assert.equal(runs().length, 3, "nothing goes on twice");
  assert.ok(threadId);
});

test("a message Claude never got is sent again as it was", async (t) => {
  const { provider, newManager, send, run, ended, notices } = setup(t);
  const m = newManager();
  provider.beforeOpen = (_o, signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new Error("off"))));
  const a = await send(m, "one");
  await m.shutdown();
  provider.beforeOpen = null;
  newManager().recover();
  (await provider.answering("one")).complete("1");
  await ended(a.runId);
  assert.deepEqual([run(a.runId).status, notices()], ["completed", []]);
});

test("three restarts in a row and it stops going on by itself; so it does after Stop, and after a day", async (t) => {
  const { provider, newManager, send, runs, notices, db, run, store, threadId } = setup(t);
  let m = newManager();
  await send(m, "one");
  await provider.answering("one");
  for (let i = 0; i < 3; i++) {
    await m.shutdown();
    m = newManager();
    m.recover();
    await answering(provider, /Continue where/);
  }
  await m.shutdown();
  m = newManager();
  m.recover();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(runs().filter((r) => r.source === "restart_continue").length, 3);
  assert.match(notices().at(-1)!, /closed three times/);
  assert.equal(store.getThread(threadId)!.runState, "idle");

  const b = await send(m, "two");
  const w = await send(m, "waits");
  await provider.answering("two");
  await m.shutdown();
  db.prepare("UPDATE runs SET started_at = '2020-01-01', requested_at = '2020-01-01' WHERE id = ?").run(b.runId);
  db.prepare("UPDATE items SET updated_at = '2020-01-01' WHERE run_id = ?").run(b.runId);
  m = newManager();
  m.recover();
  await new Promise((r) => setTimeout(r, 50));
  assert.match(notices().at(-1)!, /Send a message to go on/);
  assert.deepEqual([run(w.runId).status, run(w.runId).queueHeld], ["queued", true]);
});

test("the usage limit: what waits is held, and it goes on by itself when the limit ends", async (t) => {
  const { provider, newManager, send, run, runs, ended, store, threadId } = setup(t);
  const m = newManager();
  const a = await send(m, "one");
  const b = await send(m, "two");
  const resetAt = new Date(Date.now() + 60_000).toISOString();
  (await provider.answering("one")).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt } });
  await ended(a.runId);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(run(b.runId).status, "queued", "it would fail the same way");
  m.checkLimits();
  assert.equal(runs().length, 2, "too early");
  m.checkLimits(Date.parse(resetAt) + 1000);
  m.checkLimits(Date.parse(resetAt) + 1000);
  (await answering(provider, /Continue where/)).complete("on", "m2");
  (await provider.answering("two")).complete("2", "m3");
  await ended(b.runId);
  assert.deepEqual(runs().map((r) => r.source), ["user", "limit_resume", "user"], "shown in the order Claude got them");
  assert.equal(store.getThread(threadId)!.runState, "finished");
});

test("the usage limit: what is written while it lasts waits for the reset, unless the user sends it now", async (t) => {
  const { provider, newManager, send, run, runs, ended, store, threadId } = setup(t);
  const m = newManager();
  const a = await send(m, "one");
  const resetAt = new Date(Date.now() + 60_000).toISOString();
  (await provider.answering("one")).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt } });
  await ended(a.runId);
  await new Promise((r) => setTimeout(r, 20));
  const [b, c] = [await send(m, "two"), await send(m, "three")];
  assert.deepEqual([b.kind, run(b.runId).status, run(c.runId).status], ["queued", "queued", "queued"]);
  await m.sendWaitingNow(threadId, c.runId);
  (await provider.answering("three")).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt } });
  await ended(c.runId);
  await new Promise((r) => setTimeout(r, 20));
  store.setLimitReset(c.runId, new Date(Date.now() - 1).toISOString());
  m.startWaiting();
  (await provider.answering("two")).complete("2", "m2");
  await ended(b.runId);
  assert.equal(runs().length, 3);
});

test("the usage limit: not when the user said no, when it was over before, or a week late; a new message is tried at once", async (t) => {
  const { provider, newManager, send, runs, ended } = setup(t);
  const m = newManager();
  const limited = async (text: string, inMs: number) => {
    const { runId } = await send(m, text);
    (await provider.answering(text)).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt: new Date(Date.now() + inMs).toISOString() } });
    await ended(runId);
    await new Promise((r) => setTimeout(r, 20));
    return runId;
  };
  await limited("one", 60_000);
  await m.stop(runs()[0]!.threadId);
  m.checkLimits(Date.now() + 61_000);
  await limited("two", -5000);
  m.checkLimits();
  await limited("three", 60_000);
  m.checkLimits(Date.now() + 8 * 24 * 60 * 60_000);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(runs().map((r) => r.source), ["user", "user", "user"]);
});

test("a waiting message can be changed, removed and sent now", async (t) => {
  const { provider, newManager, threadId, send, run, items, ended, store } = setup(t);
  const m = newManager();
  const a = await send(m, "one");
  const [b, c, d] = [await send(m, "two"), await send(m, "three"), await send(m, "four")];
  await provider.answering("one");
  await m.changeWaiting(threadId, b.runId, "two, but better");
  await m.changeWaiting(threadId, c.runId, null);
  await assert.rejects(m.changeWaiting(threadId, b.runId, "  "), /Write something/);
  await assert.rejects(m.changeWaiting(threadId, a.runId, "x"), conflict);
  await assert.rejects(m.changeWaiting(threadId, c.runId, "x"), conflict, "gone already");
  assert.equal(items().find((i) => i.id === run(c.runId).userItemId)!.status, "cancelled");
  await m.sendWaitingNow(threadId, d.runId);
  (await provider.answering("four")).complete("4", "m4");
  assert.equal(run(a.runId).status, "interrupted");
  (await provider.answering("two, but better")).complete("2", "m2");
  await ended(b.runId);

  const e = await send(m, "five");
  const f = await send(m, "six");
  await provider.answering("five");
  await m.stop(threadId);
  await ended(e.runId);
  assert.equal(store.getThread(threadId)!.runState, "idle");
  const g = await send(m, "seven");
  (await provider.answering("seven")).complete("7", "m7");
  await ended(g.runId);
  assert.equal(run(f.runId).status, "queued", "held until the user says so");
  await m.sendWaitingNow(threadId, f.runId);
  (await provider.answering("six")).complete("6", "m6");
  await ended(f.runId);
});

test("an answer that the user's next message cut off: the next one is told that nothing was refused; after Stop it is not", async (t) => {
  const { provider, newManager, threadId, send, run, ended } = setup(t);
  const m = newManager();
  const a = await send(m, "one");
  await provider.answering("one");
  const b = await send(m, "you can run agents");
  await m.sendWaitingNow(threadId, b.runId);
  const next = await provider.answering("you can run agents");
  assert.deepEqual([run(a.runId).status, run(a.runId).stopRequestedAt], ["interrupted", null]);
  assert.match(JSON.stringify(next.current), /cut off because this message came\. The user refused nothing[^]*you can run agents/);
  next.complete("ok", "m1");
  await ended(b.runId);
  const c = await send(m, "three");
  assert.doesNotMatch(JSON.stringify((await provider.answering("three")).current), /cut off/);
  await m.stop(threadId);
  await ended(c.runId);
  await send(m, "four");
  assert.doesNotMatch(JSON.stringify((await provider.answering("four")).current), /cut off/);
});

test("a folder is had alone: not while a chat works in it, and chats wait until it is free", async (t) => {
  const { provider, newManager, send, dir, ended } = setup(t);
  const m = newManager();
  const a = await send(m, "one");
  const s = await provider.answering("one");
  await assert.rejects(m.alone(dir, async () => {}), /A chat is changing these files/);
  s.complete("1");
  await ended(a.runId);
  await until(() => m.alone(dir, async () => {}).then(() => true, () => false) !== undefined, "free", 1000);
  await new Promise((r) => setTimeout(r, 20));
  let b: { kind: string; runId: string } | undefined;
  await m.alone(dir, async () => {
    b = await send(m, "two");
    assert.equal(b.kind, "queued");
  });
  (await provider.answering("two")).complete("2", "m2");
  await ended(b!.runId);
});

test("the usage limit: set to go on with another program, the chat switches and goes on at once", async (t) => {
  const { provider, newManager, send, runs, ended, store, threadId } = setup(t);
  const m = newManager({
    atLimit: async (id) => {
      store.setModel(id, "codex:gpt-5.5", null);
      return "Codex GPT-5.5";
    },
  });
  const a = await send(m, "one");
  (await provider.answering("one")).end({ status: "failed", failure: { kind: "usage_limit", message: "limit", resetAt: new Date(Date.now() + 60_000).toISOString() } });
  await ended(a.runId);
  const again = await answering(provider, /now goes on with Codex GPT-5\.5/);
  assert.equal(again.opts.model.model, "codex:gpt-5.5");
  again.complete("on", "m2");
  await until(() => runs().length === 2 && runs()[1]!.completedAt !== null, "the switched answer to end", 2000);
  assert.deepEqual(runs().map((r) => r.source), ["user", "limit_resume"]);
  assert.equal(store.getThread(threadId)!.runState, "finished");
});
