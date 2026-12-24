// Chats with other agent programs, against stand-ins that really run commands and write files, behind the real lock.
import { installCommand } from "../install.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakePrograms, program } from "../../test/fakePrograms.ts";
import { until } from "../../test/fakeClaude.ts";
import { ProviderStartError } from "../errors.ts";
import type { ProviderEvent, ProviderSession, SessionOptions, ToolCall } from "../types.ts";
import type { OthersDeps } from "./provider.ts";

const BOTH = ["opencode", "codex"] as const;

function setup(t: TestContext, deps: Partial<OthersDeps> = {}) {
  const s = fakePrograms(t, deps);
  const open = async (id: string, more: Partial<SessionOptions> = {}) => {
    const session = await s.others.openSession({ threadId: randomUUID(), nativeSessionId: "none", resume: false, cwd: s.work, title: "A chat", model: { model: `${id}:big`, effort: "high" }, mode: "auto-accept-edits", interactionMode: "default", repoSettings: false, ...more });
    t.after(() => session.close());
    const events: ProviderEvent[] = [];
    session.on("event", (e) => events.push(e));
    return { session, events };
  };
  return { ...s, open };
}
async function found<T>(look: () => T | undefined, what: string): Promise<T> {
  await until(() => look() !== undefined, what);
  return look()!;
}
type Open = { session: ProviderSession; events: ProviderEvent[] };

async function say({ session, events }: Open, what: unknown[] | string, answer: ((e: Extract<ProviderEvent, { type: "approval.requested" }>) => [boolean, string?]) | null = () => [true]) {
  const from = events.length;
  const turnId = randomUUID();
  const onEvent = (e: ProviderEvent) => {
    if (e.type === "approval.requested" && answer) session.answer(e.requestId, ...answer(e));
  };
  session.on("event", onEvent);
  session.send({ turnId, text: typeof what === "string" ? what : JSON.stringify(what) });
  const done = await found(() => events.slice(from).find((e) => e.type === "turn.done"), "the end of the answer");
  session.off("event", onEvent);
  const mine = events.slice(from);
  return {
    done: done as Extract<ProviderEvent, { type: "turn.done" }>,
    text: mine.flatMap((e) => (e.type === "message.done" ? [e.text] : [])).join("\n"),
    asked: mine.flatMap((e) => (e.type === "approval.requested" ? [[e.tool, e.input.command ?? e.input.file_path]] : [])),
    tools: mine.flatMap((e) => (e.type === "tool.done" ? [e] : [])),
    events: mine,
  };
}

for (const id of BOTH) {
  test(`${id}: it answers with the model that was picked, does what was allowed, and goes on after a restart`, async (t) => {
    const s = setup(t);
    const one = await s.open(id);
    const r = await say(one, [["with"], ["run", "echo hi > made"], ["write", "file.txt"], ["say", "Done"], ["env", "ANTHROPIC_API_KEY"]]);
    assert.equal(r.done.status, "completed");
    assert.match(r.text, /big high[\s\S]*Donenull/);
    assert.deepEqual(r.asked, [["Bash", "echo hi > made"], id === "codex" ? ["Edit", join(s.work, "file.txt")] : ["Write", join(s.work, "file.txt")]]);
    assert.deepEqual([existsSync(join(s.work, "made")), existsSync(join(s.work, "file.txt")), r.tools.map((e) => e.isError)], [true, true, [false, false]]);
    const ready = r.events.find((e) => e.type === "session.ready")!;
    await one.session.close();

    const two = await s.open(id, { resume: true, nativeSessionId: ready.nativeSessionId });
    assert.match((await say(two, [["said"]])).text, /echo hi > made/);
    await assert.rejects(s.open(id, { resume: true, nativeSessionId: "gone" }), (err: ProviderStartError) => err.failure.kind === "conversation_not_found");
  });

  test(`${id}: a guardrail refuses, and it hears why`, async (t) => {
    const seen: ToolCall[] = [];
    const s = setup(t, { check: (_, call) => (seen.push(call), String(call.input.command).includes("secret") ? { decision: "block", reason: "Blocked: never secret." } : { decision: "allow" }) });
    const chat = await s.open(id);
    const r = await say(chat, [["run", "touch secret"]]);
    assert.deepEqual([r.asked, existsSync(join(s.work, "secret"))], [[], false]);
    assert.deepEqual([seen[0]!.tool, seen[0]!.input.command, seen[0]!.cwd, seen[0]!.helper], ["Bash", "touch secret", s.work, null]);
    assert.deepEqual(r.tools.map((e) => [e.output, e.isError]), [["Blocked: never secret.", true]]);
    // Codex goes on by itself and gets it with the next message; the other one ended there and is told at once.
    assert.match((await say(chat, [["said"]])).text, /never secret/);
    assert.equal(r.done.status, "completed");
  });

  test(`${id}: the user's no, with their words`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    await say(chat, [["run", "touch no"]], () => [false, "Not this one"]);
    assert.equal(existsSync(join(s.work, "no")), false);
    assert.match((await say(chat, [["said"]])).text, /They said: Not this one/);
  });

  test(`${id}: a check that breaks is a no`, async (t) => {
    const s = setup(t, {
      check: () => {
        throw new Error("broken");
      },
    });
    const r = await say(await s.open(id), [["run", "touch no"]]);
    assert.deepEqual([r.asked, existsSync(join(s.work, "no"))], [[], false]);
  });

  test(`${id}: what it does without asking ends the answer; only looking is fine`, async (t) => {
    const s = setup(t);
    assert.equal((await say(await s.open(id), [["run!", "ls"], ["say", "ok"]])).done.status, "completed");
    const chat = await s.open(id);
    const r = await say(chat, [["run!", "touch quiet"], ["wait", 5000]]);
    assert.equal(r.done.status, "failed");
    assert.match(r.done.failure!.message, /did something without asking for it \(run `touch quiet`\), so it was stopped/);
    await chat.session.close();
    assert.throws(() => chat.session.send({ turnId: "x", text: "more" }));
  });

  test(`${id}: a chat that only looks: refused by us, and by macOS when it doesn't ask`, async (t) => {
    const s = setup(t);
    const looks = { mode: "approval-required", interactionMode: "plan" } as const;
    writeFileSync(join(s.work, "a.txt"), "hello");
    const r = await say(await s.open(id, looks), [["run", "touch no"]]);
    assert.match(r.tools[0]!.output, /changes nothing/);
    const quiet = await say(await s.open(id, looks), [["run!", "cat a.txt; touch no"], ["wait", 5000]]);
    assert.notEqual(quiet.done.status, "completed");
    assert.equal(existsSync(join(s.work, "no")), false);
  });

  test(`${id}: outside of the chat's folder nothing is changed or read, also not after a yes`, async (t) => {
    const s = setup(t);
    writeFileSync(join(s.dataDir, "private"), "x");
    const chat = await s.open(id);
    for (const command of [`touch ${s.root}/out`, `cat ${s.dataDir}/private`]) assert.match((await say(chat, [["run", command]])).tools[0]!.output, /outside of this chat's folder|can't be changed from this chat/);
    // The name is hidden, so only the lock sees it.
    await say(chat, [["run", `f=${s.root}; touch "$f/out"; true`]]);
    assert.equal(existsSync(join(s.root, "out")), false);
  });

  test(`${id}: Stop, in the middle and while it asks`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    const one = say(chat, [["say", "Hm"], ["wait", 20_000], ["run", "touch late"]]);
    await until(() => chat.events.some((e) => e.type === "text.delta"), "the first words");
    await chat.session.interrupt();
    assert.equal((await one).done.status, "interrupted");
    const two = say(chat, [["run", "touch late"], ["run", "touch later"]], null);
    const asked = await found(() => chat.events.find((e) => e.type === "approval.requested"), "the card");
    await chat.session.interrupt();
    assert.equal((await two).done.status, "interrupted");
    assert.equal(chat.session.answer((asked as { requestId: string }).requestId, true), false);
    assert.equal(existsSync(join(s.work, "late")), false);
    assert.equal((await say(chat, [["say", "Again"]])).text, "Again");
  });

  test(`${id}: it crashes, or its service says no`, async (t) => {
    const s = setup(t);
    const chat = await s.open(id);
    assert.match((await say(chat, [["fail", "429 usage limit"]])).done.failure!.message, /limit is used up/);
    let gone = false;
    chat.session.on("exit", () => (gone = true));
    const { done } = await say(chat, [["crash"]]);
    assert.deepEqual([done.status, done.failure!.kind], ["failed", "provider_error"]);
    assert.match(done.failure!.message, /stopped before it was done/);
    await until(() => gone, "its end");
  });
}

test("one that may not ask: what the user wants to be asked about is refused", async (t) => {
  const s = setup(t, { programs: [program("opencode", { asks: false })], check: () => ({ decision: "ask", reason: "Ask me first." }) });
  const r = await say(await s.open("opencode"), [["run", "touch x"]]);
  assert.deepEqual([r.asked, existsSync(join(s.work, "x"))], [[], false]);
  assert.match(r.tools[0]!.output, /not certain with OpenCode/);
});

test("its plan becomes the steps of the chat", async (t) => {
  const s = setup(t);
  const r = await say(await s.open("opencode"), [["plan", ["Look", "Change"]]]);
  assert.deepEqual(r.events.find((e) => e.type === "tool.started"), { type: "tool.started", toolUseId: "plan", name: "TodoWrite", input: { todos: [{ content: "Look", activeForm: "Look", status: "in_progress" }, { content: "Change", activeForm: "Change", status: "pending" }] } });
});

test("a list it keeps with a tool of its own is the list of the chat, and is taken as done", async (t) => {
  const s = setup(t);
  const todos = [{ content: "Look", status: "completed" }, { content: "Change", status: "in_progress" }];
  const r = await say(await s.open("opencode"), [["todos", todos]]);
  assert.equal(r.done.status, "completed", JSON.stringify(r.done));
  assert.deepEqual(r.events.flatMap((e) => (e.type === "tool.started" ? [[e.name, e.input] as unknown] : e.type === "tool.done" ? [e.isError as unknown] : [])), [["TodoWrite", { todos }], false]);
});

test("what is there: ready with models and efforts, signed out, silent, missing", async (t) => {
  for (const id of BOTH) {
    const s = setup(t);
    const { models, ...rest } = await s.others.look(id);
    assert.deepEqual(rest, { state: "ready", says: null, command: null, version: "1.2.3" });
    assert.deepEqual(models, [{ id: `${id}:small`, label: "Small", provider: id, efforts: [] }, { id: `${id}:big`, label: "Big", provider: id, efforts: ["low", "high"] }]);
    s.make("signed-out");
    assert.deepEqual(await s.others.look(id), { state: "signed-out", says: null, command: `${id} login`, version: "1.2.3", models: [] });
  }
  const s = setup(t, { helloMs: 400, programs: [program("opencode"), program("codex", { command: "no-such-program" })] });
  s.make("silent");
  assert.equal((await s.others.look("opencode")).state, "broken");
  assert.deepEqual(await s.others.look("codex"), { state: "missing", says: null, command: installCommand("codex"), version: null, models: [] });
});

for (const id of BOTH) {
  test(`${id}: it says how much is in view, and makes the talk shorter in its own way`, async (t) => {
    const s = setup(t);
    s.make("tells");
    const chat = await s.open(id);
    await say(chat, "a".repeat(500));
    const said = (await chat.session.context!())!;
    assert.ok(said.used! > 5_000 && said.whole === false, String(said.used));
    assert.equal(said.size, id === "codex" ? 272_000 : 200_000);
    assert.equal(chat.session.canShorten!(), true);

    const r = await say(chat, "/compact");
    assert.deepEqual([r.done.status, r.text], ["completed", ""]);
    const notice = r.events.find((e) => e.type === "notice" && e.id === "shortened");
    assert.match(String(notice?.type === "notice" && notice.text), /^This chat is shorter now: from \d+k to 1k tokens\./);
    assert.equal((await chat.session.context!())!.used, 7);
    // Before a message, by itself: the message is answered in the same turn, and it hears again how things are here.
    const events = chat.events.length;
    chat.session.send({ turnId: randomUUID(), text: "go on", shortenFirst: true });
    await until(() => chat.events.slice(events).some((e) => e.type === "turn.done"), "the end of the answer");
    const text = chat.events.slice(events).flatMap((e) => (e.type === "message.done" ? [e.text] : [])).join("");
    assert.match(text, /<instructions>[^]*go on/);
    assert.ok(chat.events.slice(events).some((e) => e.type === "notice" && /^The chat got long/.test(e.text)));
  });
}

test("one that names no way to make it shorter says so", async (t) => {
  const s = setup(t);
  const chat = await s.open("opencode", { model: { model: "opencode:big[context=256k,fast=true]", effort: null } }).catch(() => s.open("opencode"));
  await say(chat, "hi");
  assert.equal(chat.session.canShorten!(), false);
  assert.equal((await chat.session.context!())!.used, null);
});

test("what it writes goes out as it comes, not at the end", async (t) => {
  const s = setup(t);
  const { session } = await s.open("opencode");
  const at: number[] = [];
  session.on("event", (e) => e.type === "text.delta" && at.push(Date.now()));
  const done = new Promise<void>((r) => session.on("event", (e) => e.type === "turn.done" && r()));
  session.send({ turnId: randomUUID(), text: JSON.stringify([["say", "a"], ["wait", 300], ["say", "b"]]) });
  await done;
  assert.equal(at.length, 2);
  assert.ok(at[1]! - at[0]! > 200, `${at[1]! - at[0]!} ms apart`);
});

test("limits: Codex says them, and nobody signed in is told so", async (t) => {
  const s = setup(t);
  assert.deepEqual((await s.others.usage("codex")).windows.map((w) => [w.name, w.percent]), [["5-hour limit", 12], ["Weekly limit", 40]]);
  s.make("signed-out");
  assert.match((await s.others.usage("codex")).problem!, /Sign in/);
});
