import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { ProviderStartError } from "../providers/errors.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { RunManager, type RunManagerDeps } from "./RunManager.ts";

function setup(t: TestContext, extra: Partial<RunManagerDeps> = {}) {
  const deps = newStore();
  const provider = new FakeProvider();
  const manager = new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, retryMs: 5, ...extra });
  const dir = mkdtempSync(join(tmpdir(), "z7-runs-"));
  t.after(async () => {
    await manager.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const newThread = (worktreePath: string | null = dir) => seedThread(deps.store, { worktreePath }).id;
  let n = 0;
  const send = (threadId: string, text: string, commandId = `c${++n}`) => manager.dispatch({ commandId, threadId, text });
  const status = (runId: string) => deps.store.getRun(runId)!.status;
  const ended = (runId: string) => until(() => deps.store.getRun(runId)!.completedAt !== null, `run ${runId} to end`, 2000);
  const texts = (threadId: string) => deps.store.getSnapshot(threadId, { window: false })!.items.map((i) => [i.type, i.status, i.text]);
  return { ...deps, provider, manager, dir, newThread, send, status, ended, texts };
}

const quiet = (t: TestContext) => t.mock.method(console, "error", () => {});
const plain = (code: string, words: RegExp) => (e: unknown) => e instanceof AppError && e.code === code && words.test(e.message);

test("a message in a free chat starts at once; the answer lands in the timeline and the chat is free again", async (t) => {
  const { store, provider, newThread, send, status, ended, texts } = setup(t);
  const id = newThread();
  const r = await send(id, "hi");
  assert.equal(r.kind, "started");
  assert.equal(store.getThread(id)!.runState, "running");
  const s = await provider.answering("hi");
  assert.equal(status(r.runId), "running");
  s.say("Hel");
  s.complete("Hello");
  await ended(r.runId);
  assert.equal(status(r.runId), "completed");
  assert.equal(store.getThread(id)!.runState, "finished");
  assert.deepEqual(texts(id), [["user_message", "completed", "hi"], ["assistant_message", "completed", "Hello"]]);
});

test("messages sent during an answer wait and are answered one after another, in order, by the same process", async (t) => {
  const { store, provider, newThread, send, status, ended } = setup(t);
  const id = newThread();
  const [a, b, c] = await Promise.all([send(id, "one"), send(id, "two"), send(id, "three")]);
  assert.deepEqual([a, b, c].map((r) => [r.kind, "position" in r ? r.position : null]), [["started", null], ["queued", 1], ["queued", 2]]);
  const s = await provider.answering("one");
  assert.deepEqual([b, c].map((r) => status(r.runId)), ["queued", "queued"]);
  s.complete("1");
  await provider.answering("two");
  assert.deepEqual([a, b, c].map((r) => status(r.runId)), ["completed", "running", "queued"]);
  assert.equal(store.getThread(id)!.runState, "running");
  s.complete("2", "m2");
  await provider.answering("three");
  s.complete("3", "m3");
  await ended(c.runId);
  assert.deepEqual(s.turns.map((x) => x.text), ["one", "two", "three"]);
  assert.equal(provider.sessions.length, 1);
});

test("while helpers work a message goes into the answer at once, and twice is once; without helpers it waits, and goes in before the next one", async (t) => {
  const { provider, manager, newThread, send, ended, texts } = setup(t);
  const id = newThread();
  const one = await send(id, "one");
  const s = await provider.answering("one");
  assert.equal(manager.tellMain(id, "x"), false);
  s.busy = true;
  assert.deepEqual([await send(id, "two", "same"), (await send(id, "two", "same")).kind], [{ kind: "started", runId: one.runId }, "replayed"]);
  assert.deepEqual([s.added.length, s.added[0]!.from], [1, "user"]);
  assert.match(s.added[0]!.text, /while agents work for you[^]*two$/);
  assert.equal(manager.tellMain(id, "a question"), true);
  assert.deepEqual(s.added[1], { text: "a question", from: "app" });
  s.busy = false;
  assert.equal((await send(id, "three")).kind, "queued");
  s.busy = true;
  assert.equal((await send(id, "four")).kind, "started");
  assert.deepEqual(s.added.slice(2).map((a) => a.text.split("\n\n").at(-1)), ["three", "four"]);
  s.complete("1");
  await ended(one.runId);
  assert.deepEqual(texts(id).map((x) => x[2]), ["one", "two", "three", "four", "1"]);
});

test("what waits goes in by itself, in order, once helpers work; changed, removed and stopped ones count as they are then", async (t) => {
  const { store, provider, manager, newThread, send, status, ended, texts } = setup(t);
  const id = newThread();
  const one = await send(id, "one");
  const s = await provider.answering("one");
  const [two, three, four] = [await send(id, "two", "c-two"), await send(id, "three"), await send(id, "four")];
  await manager.changeWaiting(id, two.runId, "two, better");
  await manager.changeWaiting(id, three.runId, null);
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Agent", input: {} });
  s.busy = true;
  s.emit("event", { type: "tool.done", toolUseId: "t1", output: "launched", isError: false });
  await until(() => s.added.length === 2, "both to go in");
  assert.deepEqual(s.added.map((a) => [a.from, a.text.split("\n\n").at(-1)]), [["user", "two, better"], ["user", "four"]]);
  assert.deepEqual([status(two.runId), status(four.runId), status(one.runId)], ["cancelled", "cancelled", "running"]);
  assert.deepEqual(await send(id, "two", "c-two"), { kind: "replayed", runId: one.runId });
  s.complete("1");
  await ended(one.runId);
  assert.deepEqual(texts(id).filter((x) => x[0] === "user_message" && x[1] === "completed").map((x) => x[2]), ["one", "two, better", "four"]);
  assert.equal(store.getThread(id)!.runState, "finished");
});

test("Send now goes into the answer while helpers work, and nothing is stopped; without them it stops the answer", async (t) => {
  const { store, provider, manager, newThread, send, status } = setup(t);
  const id = newThread();
  const one = await send(id, "one");
  const s = await provider.answering("one");
  const [two, three] = [await send(id, "two"), await send(id, "three")];
  store.holdQueued(id);
  s.busy = true;
  await manager.sendWaitingNow(id, three.runId);
  assert.deepEqual([s.added.length, s.interrupts, status(one.runId), status(two.runId)], [1, 0, "running", "queued"]);
  s.busy = false;
  await manager.sendWaitingNow(id, two.runId);
  assert.equal(s.interrupts, 1);
  await provider.answering("two");
});

test("a picture a tool gave is handed over to be kept, and stands in the step", async (t) => {
  const seen: [string, string][] = [];
  const kept = { id: "p1", name: "a.png", kind: "image" as const, mimeType: "image/png", sizeBytes: 3 };
  const { store, provider, newThread, send, ended } = setup(t, { keepPicture: (_, name, bytes) => (seen.push([name, bytes.toString()]), kept) });
  const id = newThread();
  const one = await send(id, "one");
  const s = await provider.answering("one");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Read", input: { file_path: "/x/a.png" } });
  s.emit("event", { type: "tool.done", toolUseId: "t1", output: "[image]", isError: false, pictures: [{ data: Buffer.from("pic").toString("base64") }] });
  s.complete("1");
  await ended(one.runId);
  assert.deepEqual(seen, [["a.png", "pic"]]);
  const step = store.getSnapshot(id, { window: false })!.items.find((i) => i.type === "tool_call")!;
  assert.deepEqual((step.payload as { pictures?: unknown }).pictures, [kept]);
});

test("the model or its effort was switched while helpers work: the message waits for its own answer", async (t) => {
  for (const [model, effort] of [["claude-sonnet-5", "high"], ["opus", null]] as const) {
    const { store, provider, newThread, send, status, ended } = setup(t);
    const id = newThread();
    store.setModel(id, "claude-sonnet-5", null);
    const one = await send(id, "one");
    const s = await provider.answering("one");
    s.busy = true;
    store.setModel(id, model, effort);
    const two = await send(id, "two");
    assert.deepEqual([two.kind, status(two.runId), s.added.length], ["queued", "queued", 0]);
    s.complete("1");
    await ended(one.runId);
    assert.deepEqual([store.getRun(one.runId)!.model, store.getRun(two.runId)!.model], ["claude-sonnet-5", model]);
    assert.deepEqual((await provider.answering("two")).opts.model, { model, effort });
  }
});

test("chats answer side by side", async (t) => {
  const { dir, provider, newThread, send } = setup(t);
  await send(newThread(mkdtempSync(join(dir, "own-"))), "a");
  await send(newThread(mkdtempSync(join(dir, "own-"))), "b");
  await provider.answering("a");
  await provider.answering("b");
});

test("the same command twice makes one run, also when both arrive together", async (t) => {
  const { store, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const [first, again] = await Promise.all([send(id, "hi", "same"), send(id, "hi", "same")]);
  assert.deepEqual([first.kind, again.kind, again.runId], ["started", "replayed", first.runId]);
  (await provider.answering("hi")).complete("yo");
  await ended(first.runId);
  assert.equal((await send(id, "hi", "same")).kind, "replayed");
  assert.equal(store.getSnapshot(id)!.runs.length, 1);
});

test("a waiting message left from before goes ahead of a new one", async (t) => {
  const { store, provider, newThread, send, status } = setup(t);
  const id = newThread();
  const old = store.sendMessage({ commandId: "old", threadId: id, text: "old", status: "queued" }).run.id;
  const r = await send(id, "new");
  assert.equal(r.kind, "queued");
  await provider.answering("old");
  assert.deepEqual([status(old), status(r.runId)], ["running", "queued"]);
});

test("an archived chat takes no messages and starts no waiting ones", async (t) => {
  const { store, provider, newThread, send, ended, status } = setup(t);
  const id = newThread();
  const a = await send(id, "one", "k");
  const b = await send(id, "two");
  const s = await provider.answering("one");
  store.setThreadArchived(id, true);
  await assert.rejects(send(id, "three"), plain("conflict", /archived.*Bring it back/));
  assert.equal((await send(id, "one", "k")).kind, "replayed");
  s.complete("1");
  await ended(a.runId);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(status(b.runId), "queued");
});

test("no folder, or a missing one: the run fails with what to do, and Claude is not started", async (t) => {
  const { store, provider, newThread, send, ended, dir } = setup(t);
  for (const [path, words] of [[null, /no folder.*Start a new chat/], [join(dir, "gone"), /missing: .*gone\. Put it back/]] as const) {
    const id = newThread(path);
    const { runId } = await send(id, "hi");
    await ended(runId);
    const run = store.getRun(runId)!;
    assert.deepEqual([run.status, run.errorClass], ["failed", "startup"]);
    assert.match(run.errorText!, words);
    assert.equal(store.getThread(id)!.runState, "failed");
  }
  assert.equal(provider.sessions.length, 0);
});

test("Claude can't start: the run fails with its message and the chat works again after", async (t) => {
  const { store, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  provider.beforeOpen = () => {
    throw new ProviderStartError({ kind: "startup", message: "Plain words." });
  };
  const a = await send(id, "one");
  await ended(a.runId);
  assert.deepEqual([store.getRun(a.runId)!.status, store.getRun(a.runId)!.errorText], ["failed", "Plain words."]);
  provider.beforeOpen = null;
  const b = await send(id, "two");
  (await provider.answering("two")).complete("ok");
  await ended(b.runId);
  assert.equal(store.getRun(b.runId)!.status, "completed");
});

test("the process dies mid-answer: run and open items end as failed, the text stays, the next message gets a new process", async (t) => {
  const { store, provider, newThread, send, ended, texts } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const s = await provider.answering("one");
  s.say("half");
  s.emit("event", { type: "tool.started", toolUseId: "t1", name: "Bash", input: { command: "ls" } });
  s.die();
  await ended(a.runId);
  const run = store.getRun(a.runId)!;
  assert.deepEqual([run.status, run.errorClass], ["failed", "provider_error"]);
  assert.match(run.errorText!, /Send your message again/);
  assert.deepEqual(texts(id).slice(1), [["assistant_message", "failed", "half"], ["command", "failed", "ls"]]);
  await send(id, "two");
  const s2 = await provider.answering("two");
  assert.notEqual(s2, s);
  assert.equal(s2.opts.resume, true);
  assert.equal(s2.opts.nativeSessionId, s.opts.nativeSessionId);
});

test("a failed answer closes its process, so a new sign-in counts; the reason and reset time are stored", async (t) => {
  const { store, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const s = await provider.answering("one");
  s.end({ status: "failed", failure: { kind: "usage_limit", message: "Limit.", resetAt: "2027-01-01T00:00:00.000Z" } });
  await ended(a.runId);
  const run = store.getRun(a.runId)!;
  assert.deepEqual([run.errorClass, run.errorText, run.usageLimitResetAt], ["usage_limit", "Limit.", "2027-01-01T00:00:00.000Z"]);
  assert.equal(store.getThread(id)!.runState, "limited");
  await until(() => s.closed, "the process to close");
});

test("the end of a run is saved even when the database fails for a while", async (t) => {
  quiet(t);
  const { store, provider, newThread, send, ended, texts } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const b = await send(id, "two");
  const s = await provider.answering("one");
  const setRunStatus = store.setRunStatus.bind(store);
  const upsertItem = store.upsertItem.bind(store);
  let failures = 6;
  const flaky = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
    if (failures-- > 0) throw new Error("disk is full");
    return fn(...args);
  };
  store.setRunStatus = flaky(setRunStatus);
  store.upsertItem = flaky(upsertItem);
  s.complete("1");
  await ended(a.runId);
  assert.ok(failures < 0);
  assert.deepEqual(texts(id).filter(([type]) => type === "assistant_message"), [["assistant_message", "completed", "1"]]);
  await provider.answering("two");
  assert.equal(store.getRun(b.runId)!.status, "running");
});

test("changed chat settings: the old process is gone before a new one resumes", async (t) => {
  const { db, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const s = await provider.answering("one");
  s.complete("1");
  await ended(a.runId);
  db.prepare("UPDATE threads SET runtime_mode = 'approval-required' WHERE id = ?").run(id);
  await send(id, "two");
  const s2 = await provider.answering("two"); // FakeProvider refuses a second process while one lives
  assert.equal(s.closed, true);
  assert.deepEqual([s2.opts.mode, s2.opts.resume, s2.opts.nativeSessionId], ["approval-required", true, s.opts.nativeSessionId]);
});

test("an idle chat's process is closed; one that is answering is not; the next message resumes", async (t) => {
  const { provider, newThread, send, ended } = setup(t, { idleMs: 30 });
  const id = newThread();
  const a = await send(id, "one");
  const s = await provider.answering("one");
  s.complete("1");
  await ended(a.runId);
  await send(id, "two"); // before the 30 ms are over
  assert.equal(await provider.answering("two"), s);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(s.closed, false, "still answering");
  s.complete("2", "m2");
  await until(() => s.closed, "the idle process to close", 1000);
  await send(id, "three");
  assert.equal((await provider.answering("three")).opts.resume, true);
});

test("shutdown stops the processes, keeps the text, fails no run, starts no waiting one and takes no more", async (t) => {
  const { store, provider, manager, newThread, send, status, texts } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const b = await send(id, "two");
  const s = await provider.answering("one");
  s.say("half");
  await manager.shutdown();
  assert.equal(s.closed, true);
  assert.deepEqual([status(a.runId), status(b.runId)], ["running", "queued"]);
  assert.deepEqual(texts(id)[1], ["assistant_message", "running", "half"]);
  await assert.rejects(send(id, "three"), plain("busy", /closing/));
  assert.equal(store.getSnapshot(id)!.runs.length, 2);
});

test("shutdown during start-up calls the start off", async (t) => {
  const { provider, manager, newThread, send, status } = setup(t);
  let opening = false;
  provider.beforeOpen = (_, signal) =>
    new Promise((_resolve, reject) => {
      opening = true;
      signal!.addEventListener("abort", () => reject(new ProviderStartError({ kind: "startup", message: "x" })));
    });
  const a = await send(newThread(), "one");
  await until(() => opening, "the start");
  await manager.shutdown();
  assert.equal(status(a.runId), "starting");
});

test("bad input reaches the sender in plain words and leaves the chat usable", async (t) => {
  const { provider, newThread, send } = setup(t);
  const id = newThread();
  await assert.rejects(send(id, "  "), plain("bad_request", /Type a message/));
  await assert.rejects(send("nope", "hi"), plain("not_found", /./));
  await send(id, "hi");
  await provider.answering("hi");
});

test("a process that dies between messages is replaced", async (t) => {
  const { provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const s = await provider.answering("one");
  s.complete("1");
  await ended(a.runId);
  s.die();
  await send(id, "two");
  assert.equal((await provider.answering("two")).opts.resume, true);
});

test("an answer that ends just before shutdown is stored as completed, and the waiting message stays waiting", async (t) => {
  const { provider, manager, newThread, send, status } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const b = await send(id, "two");
  (await provider.answering("one")).complete("1");
  await manager.shutdown();
  assert.deepEqual([status(a.runId), status(b.runId)], ["completed", "queued"]);
  assert.equal(provider.sessions.length, 1);
});

test("a process that comes up during shutdown gets no message and is closed", async (t) => {
  const { provider, manager, newThread, send, status } = setup(t);
  let opening = false;
  provider.beforeOpen = async () => {
    opening = true;
    await new Promise((r) => setTimeout(r, 30));
  };
  const a = await send(newThread(), "one");
  await until(() => opening, "the start");
  await Promise.race([manager.shutdown(), new Promise((_, reject) => setTimeout(() => reject(new Error("shutdown hangs")), 1000).unref())]);
  assert.deepEqual([provider.sessions[0]!.turns.length, provider.sessions[0]!.closed, status(a.runId)], [0, true, "starting"]);
});

test("a process that ended before Claude started the conversation: the next one starts with a new id", async (t) => {
  const { store, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const tried: string[] = [];
  provider.beforeOpen = (o) => {
    tried.push(o.nativeSessionId);
    assert.equal(o.resume, false);
    if (tried.length === 1) throw new ProviderStartError({ kind: "startup", message: "x" });
  };
  await ended((await send(id, "one")).runId);
  assert.deepEqual([store.getThread(id)!.claudeSessionId, store.getThread(id)!.claudeSessionReady], [tried[0], false]);
  await send(id, "two");
  const s = await provider.answering("two"); // no summary: Claude never said anything
  assert.notEqual(tried[1], tried[0]);
  assert.deepEqual([store.getThread(id)!.claudeSessionId, store.getThread(id)!.claudeSessionReady], [s.opts.nativeSessionId, true]);
});

test("the id Claude reports is the one that is resumed", async (t) => {
  const { store, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const a = await send(id, "one");
  const s = await provider.answering("one");
  s.emit("event", { type: "session.ready", nativeSessionId: "moved", model: "fake", permissionMode: "default" });
  s.complete("1");
  await ended(a.runId);
  assert.equal(store.getRun(a.runId)!.claudeSessionId, "moved");
  s.die();
  await send(id, "two");
  assert.deepEqual([(await provider.answering("two")).opts.nativeSessionId], ["moved"]);
});

test("Claude's history is gone: the run fails, a notice says so, and the next message starts over with a summary", async (t) => {
  const { store, provider, newThread, send, ended, texts } = setup(t);
  const id = newThread();
  const a = await send(id, "my name is Ada");
  const s = await provider.answering("my name is Ada");
  s.complete("Hi Ada");
  await ended(a.runId);
  s.die();
  provider.beforeOpen = (o) => {
    if (o.resume) throw new ProviderStartError({ kind: "conversation_not_found", message: "Gone." });
  };
  const b = await send(id, "who am I?");
  await ended(b.runId);
  assert.deepEqual([store.getRun(b.runId)!.errorClass, store.getRun(b.runId)!.errorText], ["conversation_not_found", "Gone."]);
  assert.deepEqual(texts(id).at(-1)!.slice(0, 2), ["notice", "completed"]);
  assert.match(String(texts(id).at(-1)![2]), /summary.*next message/);

  const c = await send(id, "who am I, again?");
  await send(id, "a later one");
  await until(() => provider.sessions.length === 2 && provider.sessions[1]!.current !== null, "the new conversation");
  const s2 = provider.sessions[1]!;
  assert.notEqual(s2.opts.nativeSessionId, s.opts.nativeSessionId);
  const prompt = s2.turns[0]!.text;
  assert.match(prompt, /User: my name is Ada\n\nYou: Hi Ada\n\nUser: who am I\?\n/);
  assert.ok(prompt.endsWith("\n\nwho am I, again?"));
  assert.doesNotMatch(prompt, /a later one/);
  assert.equal(store.getItem(store.getRun(c.runId)!.userItemId)!.text, "who am I, again?", "the chat shows what was typed");
  s2.complete("Ada", "m9");
  await provider.answering("a later one"); // no summary the second time
});

test("only so many chats at once: the others are in line, the longest waiting goes first, and more room starts them", async (t) => {
  let atOnce = 1;
  const { dir, store, manager, provider, newThread, send, ended } = setup(t, { atOnce: () => atOnce });
  const [a, b, c] = ["a", "b", "c"].map((name) => newThread(mkdtempSync(join(dir, name)))) as [string, string, string];
  const state = (id: string) => store.getThread(id)!.runState;
  const first = await send(a, "a1");
  await provider.answering("a1");
  assert.equal((await send(b, "b1")).kind, "queued");
  await send(a, "a2");
  await send(c, "c1");
  assert.deepEqual([a, b, c].map(state), ["running", "queued", "queued"]);
  (await provider.answering("a1")).complete("ok");
  await ended(first.runId);
  await provider.answering("b1");
  assert.deepEqual([a, b, c].map(state), ["queued", "running", "queued"]);
  atOnce = 3;
  manager.startWaiting();
  await Promise.all([provider.answering("a2"), provider.answering("c1")]);
  assert.deepEqual([a, b, c].map(state), ["running", "running", "running"]);
});

test("a chat that waits for the user takes no place, and goes on at once when they answer", async (t) => {
  const { dir, store, manager, provider, newThread, send } = setup(t, { atOnce: () => 1 });
  const chats = Array.from({ length: 11 }, (_, i) => newThread(mkdtempSync(join(dir, `c${i}-`))));
  const state = (i: number) => store.getThread(chats[i]!)!.runState;
  const card = (i: number) => store.getSnapshot(chats[i]!, { window: false })!.items.find((x) => x.type === "approval_request" && x.status === "pending")!;
  await send(chats[0]!, "m0");
  const first = await provider.answering("m0");
  await send(chats[1]!, "m1");
  assert.equal(state(1), "queued");
  first.askFor("t1");
  const second = await provider.answering("m1");
  assert.deepEqual([state(0), state(1)], ["waiting", "running"]);
  await manager.answerApproval(chats[0]!, card(0).id, { choice: "once" });
  assert.deepEqual([state(0), state(1)], ["running", "running"], "one more than the limit rather than an answer that does nothing");
  await send(chats[2]!, "m2");
  assert.equal(state(2), "queued");
  second.complete("ok");
  await until(() => state(1) === "finished", "the second ends");
  assert.equal(state(2), "queued", "the first has the only place");
  // Each one that waits holds a process, so there is an end to it.
  first.askFor("t2");
  for (let i = 2; i <= 10; i++) {
    if (i > 2) await send(chats[i]!, `m${i}`);
    if (i < 10) (await provider.answering(`m${i}`)).askFor(`w${i}`);
  }
  assert.deepEqual([state(8), state(9), state(10)], ["waiting", "waiting", "queued"]);
});

test("two chats in one folder take turns; stopping one in line takes it out", async (t) => {
  const { store, manager, provider, newThread, send, ended } = setup(t);
  const [a, b, c] = [newThread(), newThread(), newThread()];
  const first = await send(a, "a1");
  await provider.answering("a1");
  const second = await send(b, "b1");
  await send(c, "c1");
  await manager.stop(b);
  assert.deepEqual([store.getRun(second.runId)!.status, store.getRun(second.runId)!.queueHeld, store.getThread(b)!.runState], ["queued", true, "idle"]);
  (await provider.answering("a1")).complete("ok");
  await ended(first.runId);
  await provider.answering("c1");
});

test("the user lets two chats work in one folder at the same time", async (t) => {
  const { store, manager, provider, newThread, send, ended } = setup(t);
  const [a, b] = [newThread(), newThread()];
  const first = await send(a, "a1");
  await provider.answering("a1");
  const second = await send(b, "b1");
  assert.equal(store.getRun(second.runId)!.status, "queued");
  assert.equal(manager.waitsFor(b).chat?.id, a);
  await manager.sendWaitingNow(b, second.runId);
  await provider.answering("b1");
  assert.equal(manager.waitsFor(b).chat, null);
  // It holds for the next messages of both.
  (await provider.answering("a1")).complete("ok");
  await ended(first.runId);
  await send(a, "a2");
  await provider.answering("a2");
});

test("what each message cost is kept on its own, also when Claude counts on from before or starts again", async (t) => {
  const { store, provider, newThread, send, ended } = setup(t);
  const id = newThread();
  const costs: (number | null)[] = [];
  for (const [text, totalCostUsd] of [["a", 0.25], ["b", 0.75], ["c", undefined], ["d", 1], ["e", 0.5]] as const) {
    const { runId } = await send(id, text);
    (await provider.answering(text)).end({ status: "completed", ...(totalCostUsd === undefined ? {} : { totalCostUsd }) });
    await ended(runId);
    costs.push(store.getRun(runId)!.costUsd);
  }
  assert.deepEqual(costs, [0.25, 0.5, null, 0.25, 0.5]);
});
