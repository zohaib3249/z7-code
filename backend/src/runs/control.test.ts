// The user's hand on a run: Stop, yes/no to a request, and what a restart leaves behind.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalPayload } from "../chats/types.ts";
import { AppError } from "../lib/errors.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { RunManager } from "./RunManager.ts";

function setup(t: TestContext) {
  const deps = newStore();
  const provider = new FakeProvider();
  const newManager = () => new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, retryMs: 5, stopGraceMs: 30 });
  const manager = newManager();
  const dir = mkdtempSync(join(tmpdir(), "z7-control-"));
  t.after(async () => {
    await manager.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const threadId = seedThread(deps.store, { worktreePath: dir }).id;
  let n = 0;
  const send = (text: string) => manager.dispatch({ commandId: `c${++n}`, threadId, text });
  const run = (id: string) => deps.store.getRun(id)!;
  const ended = (id: string) => until(() => run(id).completedAt !== null, `run ${id} to end`, 2000);
  const items = () => deps.store.getSnapshot(threadId, { window: false })!.items;
  return { ...deps, provider, manager, newManager, dir, threadId, send, run, ended, items };
}
const conflict = (e: unknown) => e instanceof AppError && e.code === "conflict";

test("Stop: the answer ends as stopped, not failed; waiting messages stay and wait for the user; the same process takes the next message", async (t) => {
  const { provider, manager, threadId, send, run, ended, items, store } = setup(t);
  const a = await send("one");
  const b = await send("two");
  const s = await provider.answering("one");
  s.say("half");
  await manager.stop(threadId);
  await ended(a.runId);
  assert.deepEqual([run(a.runId).status, run(a.runId).errorText, run(b.runId).status, run(b.runId).queueHeld], ["interrupted", null, "queued", true]);
  assert.deepEqual(items().filter((i) => i.type === "assistant_message").map((i) => [i.text, i.status]), [["half", "cancelled"]]);
  assert.equal(store.getThread(threadId)!.runState, "idle");
  const c = await send("three");
  (await provider.answering("three")).complete("3", "m3");
  await ended(c.runId);
  assert.equal(provider.sessions.length, 1);
});

test("after a Stop that worked, the process is left alone while it answers the next message", async (t) => {
  const { provider, manager, threadId, send, run, ended } = setup(t);
  const a = await send("one");
  const s = await provider.answering("one");
  await manager.stop(threadId);
  await ended(a.runId);
  const b = await send("two");
  await provider.answering("two");
  await new Promise((r) => setTimeout(r, 300)); // longer than the time Claude gets to stop
  assert.equal(s.closed, false);
  s.complete("2");
  await ended(b.runId);
  assert.equal(run(b.runId).status, "completed");
});

test("Stop when Claude doesn't listen: its process is ended", async (t) => {
  const { provider, manager, threadId, send, run, ended } = setup(t);
  const a = await send("one");
  const s = await provider.answering("one");
  s.onInterrupt = null;
  await manager.stop(threadId);
  await ended(a.runId);
  assert.equal(run(a.runId).status, "interrupted");
  assert.equal(s.closed, true);
});

test("Stop while Claude is still starting; and with nothing running", async (t) => {
  const { provider, manager, threadId, send, run, ended } = setup(t);
  await manager.stop(threadId);
  provider.beforeOpen = (_o, signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new Error("called off"))));
  const a = await send("one");
  await manager.stop(threadId);
  await ended(a.runId);
  assert.equal(run(a.runId).status, "interrupted");
});

for (const allow of [true, false]) {
  test(`a request waits for the user: ${allow ? "allow" : "don't allow"}`, async (t) => {
    const { provider, manager, threadId, send, run, ended, items, store } = setup(t);
    const a = await send("one");
    const s = await provider.answering("one");
    s.askFor("t1");
    s.askFor("t2");
    assert.equal(run(a.runId).status, "waiting");
    assert.equal(store.getThread(threadId)!.runState, "waiting");
    const cards = items().filter((i) => i.type === "approval_request");
    assert.deepEqual(cards.map((i) => [i.status, i.text]), [["pending", "touch x"], ["pending", "touch x"]]);
    await manager.answerApproval(threadId, cards[0]!.id, { choice: allow ? "once" : "no" });
    assert.equal(run(a.runId).status, "waiting", "one is still open");
    await manager.answerApproval(threadId, cards[1]!.id, { choice: "once" });
    assert.equal(run(a.runId).status, "running");
    assert.deepEqual(s.answers, [["t1", allow], ["t2", true]]);
    const card = items().find((i) => i.id === cards[0]!.id)!;
    assert.deepEqual([card.status, (card.payload as ApprovalPayload).allowed], ["resolved", allow]);
    await assert.rejects(manager.answerApproval(threadId, cards[0]!.id, { choice: "once" }), conflict, "only once");
    s.complete("ok");
    await ended(a.runId);
    await assert.rejects(manager.answerApproval(threadId, cards[1]!.id, { choice: "once" }), conflict, "not after the end");
  });
}

test("Stop closes an open request", async (t) => {
  const { provider, manager, threadId, send, run, ended, items } = setup(t);
  const a = await send("one");
  (await provider.answering("one")).askFor("t1");
  await manager.stop(threadId);
  await ended(a.runId);
  assert.equal(run(a.runId).status, "interrupted");
  assert.equal(items().find((i) => i.type === "approval_request")!.status, "cancelled");
});

test("a new chat is named after its first message", async (t) => {
  const { store, manager, provider, dir } = setup(t);
  const id = seedThread(store, { worktreePath: dir }).id;
  await manager.dispatch({ commandId: "x", threadId: id, text: `Fix the login\nmore` });
  assert.equal(store.getThread(id)!.title, "Fix the login");
  (await provider.answering("Fix the login\nmore")).complete("ok");
});

test("the repo's own Claude settings are used only after the user's yes, and not after they change", async (t) => {
  const { store, provider, threadId, send, ended, dir } = setup(t);
  const project = store.getThread(threadId)!.projectId;
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, ".claude/settings.json"), "{}");
  const used = async (text: string) => {
    const { runId } = await send(text);
    const s = await provider.answering(text);
    s.complete("ok", text);
    await ended(runId);
    return s.opts.repoSettings;
  };
  assert.equal(await used("a"), false);
  const { readRepoSettings } = await import("../tools/repoSettings.ts");
  store.setRepoSettings(project, "on", readRepoSettings(dir)!.hash);
  assert.equal(await used("b"), true);
  writeFileSync(join(dir, ".claude/settings.json"), '{"permissions":{"allow":["Bash"]}}');
  assert.equal(await used("c"), false);
});
