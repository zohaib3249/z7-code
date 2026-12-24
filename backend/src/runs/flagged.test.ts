// What Claude's safety check stops: said in plain words, and with the setting on taken out of the chat and out of what Claude reads next.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { FLAGGED_MESSAGE } from "../providers/claude/errors.ts";
import { cutBefore } from "../providers/claude/resume.ts";
import { until } from "../test/fakeClaude.ts";
import { type ApiAnswer, fakeClaudeApi, wordsOf } from "../test/fakeClaudeApi.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { autoHome } from "../test/autoHome.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import type { Provider } from "../providers/types.ts";
import { RunManager } from "./RunManager.ts";

const BAD = "zebrafish";
const PART = "halfsaid";
/** The database as a whole, so that no table is forgotten. */
function holds(db: ReturnType<typeof newStore>["db"], word: string): string[] {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
  return tables.filter((t) => (db.prepare(`SELECT * FROM "${t}"`).all() as object[]).some((r) => JSON.stringify(r).includes(word)));
}

function chat(t: TestContext, drops: boolean, provider: Provider, env?: NodeJS.ProcessEnv) {
  t.mock.method(console, "error", () => {});
  const deps = newStore();
  const dir = mkdtempSync(join(tmpdir(), "z7-flagged-"));
  const dropped: string[] = [];
  const flagged = { drops: () => drops, cut: (id: string, turns: readonly string[]) => cutBefore(id, turns, env), dropFiles: (ids: readonly string[]) => void dropped.push(...ids) };
  const open = () => new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, retryMs: 5, flagged });
  let manager = open();
  const id = seedThread(deps.store, { worktreePath: dir, title: "New chat" }).id;
  let n = 0;
  return {
    ...deps, id, dir, dropped,
    stop: async () => { await manager.shutdown(); rmSync(dir, { recursive: true, force: true }); },
    restart: async () => { await manager.shutdown(); manager = open(); },
    send: (text: string) => manager.dispatch({ commandId: `c${++n}`, threadId: id, text }),
    say: async (text: string) => {
      const { runId } = await manager.dispatch({ commandId: `c${++n}`, threadId: id, text });
      await until(() => deps.store.getRun(runId)!.completedAt !== null, `"${text}" to end`, 60_000);
      return deps.store.getRun(runId)!;
    },
    items: () => deps.store.getSnapshot(id, { window: false })!.items,
  };
}

const last = (r: Parameters<ApiAnswer>[0]) => wordsOf(r.messages.slice(-3));

async function real(t: TestContext, drops: boolean, answer: ApiAnswer, model = "claude-sonnet-4-5") {
  const home = mkdtempSync(join(tmpdir(), "z7-flagged-home-"));
  const api = await fakeClaudeApi(answer);
  const env = { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const c = chat(t, drops, new ClaudeProvider({ env }), env);
  c.db.prepare("UPDATE threads SET model = ? WHERE id = ?").run(model, c.id);
  t.after(async () => { await c.stop(); await api.close(); rmSync(home, { recursive: true, force: true }); });
  /** What the talk sent for this message had in it. */
  const sentFor = (text: string) => wordsOf(api.requests.filter((r) => wordsOf(r.messages).includes(text)).at(-1)?.messages);
  return { ...c, api, sentFor };
}
const refuses: ApiAnswer = (r) => (last(r).includes(BAD) ? [{ text: PART }, { refusal: "cyber" }] : [{ text: "fine" }]);

test("real Claude Code, setting off: a flagged message is named as that and stays", { timeout: 120_000 }, async (t) => {
  const c = await real(t, false, refuses);
  await c.say("hello");
  const run = await c.say(`tell me ${BAD}`);
  assert.deepEqual([run.status, run.errorClass, run.errorText], ["failed", "flagged", FLAGGED_MESSAGE]);
  assert.ok(c.items().some((i) => i.type === "user_message" && i.text === `tell me ${BAD}`));
});

test("real Claude Code, setting on: the message leaves the chat, and the next request has none of it but what was before", { timeout: 120_000 }, async (t) => {
  const c = await real(t, true, refuses);
  await c.say("my first words");
  const run = await c.say(`tell me ${BAD}`);
  assert.equal(run.errorClass, "flagged");
  assert.deepEqual(holds(c.db, BAD), []);
  assert.deepEqual(holds(c.db, PART), []);
  assert.match(c.items().at(-1)!.text!, /flagged by Claude’s safety check and is not kept/);
  assert.equal((await c.say("something else")).status, "completed");
  const sent = c.sentFor("something else");
  assert.ok(sent.includes("my first words"));
  assert.ok(!sent.includes(BAD) && !sent.includes(PART), sent);
  await c.restart();
  assert.equal((await c.say("after a restart")).status, "completed");
  const later = c.sentFor("after a restart");
  assert.ok(later.includes("my first words") && later.includes("something else"));
  assert.ok(!later.includes(BAD) && !later.includes(PART));
});

test("real Claude Code, setting on: a flagged first message leaves a new session and no name behind", { timeout: 120_000 }, async (t) => {
  const c = await real(t, true, refuses);
  await c.say(`tell me ${BAD}`);
  const before = c.store.getThread(c.id)!;
  assert.equal(before.title, "New chat");
  assert.deepEqual(holds(c.db, BAD), []);
  assert.equal((await c.say("a good one")).status, "completed");
  const after = c.store.getThread(c.id)!;
  assert.notEqual(after.claudeSessionId, before.claudeSessionId);
  assert.equal(after.title, "a good one");
  const sent = c.sentFor("a good one");
  assert.ok(!sent.includes(BAD) && !sent.includes(PART), sent);
});

test("real Claude Code, setting on: when it goes on by itself after a stopped part, the good answer stays", { timeout: 120_000 }, async (t) => {
  let n = 0;
  const c = await real(t, true, (r) => (wordsOf(r.messages).includes("a question") && n++ === 0 ? [{ text: PART }, { refusal: "cyber" }] : [{ text: "the good answer" }]));
  assert.equal((await c.say("a question")).status, "completed");
  assert.deepEqual(holds(c.db, PART), []);
  const texts = c.items().map((i) => i.text ?? "");
  assert.ok(texts.includes("a question") && texts.includes("the good answer"));
  assert.ok(texts.some((x) => /stopped a part of this answer\. That part is not kept/.test(x)), texts.join("\n"));
});

test("real Claude Code, setting on: when another model takes over, its answer stays", { timeout: 120_000 }, async (t) => {
  const c = await real(t, true, (r) => (r.model.includes("opus-5-5") && wordsOf(r.messages).includes("a question") ? [{ text: PART }, { refusal: "cyber" }] : [{ text: "the good answer" }]), "claude-opus-5-5");
  assert.equal((await c.say("a question")).status, "completed");
  assert.deepEqual(holds(c.db, PART), []);
  const texts = c.items().map((i) => i.text ?? "");
  assert.ok(texts.includes("the good answer"));
  assert.ok(texts.some((x) => /not kept in this chat\. From there on .+ answered/.test(x)), texts.join("\n"));
});

test("the next waiting message goes on, and open pages are told what to take away", async (t) => {
  const provider = new FakeProvider();
  const c = chat(t, true, provider);
  t.after(c.stop);
  const first = await c.send(`one ${BAD}`);
  const next = await c.send("two");
  const s = await provider.answering(`one ${BAD}`);
  s.say(PART);
  s.end({ status: "failed", failure: { kind: "flagged", message: FLAGGED_MESSAGE } });
  const s2 = await provider.answering("two");
  s2.complete("2");
  await until(() => c.store.getRun(next.runId)!.completedAt !== null, "the next to end", 3000);
  assert.equal(c.store.getRun(first.runId)!.status, "failed");
  assert.equal(c.store.getRun(next.runId)!.status, "completed");
  assert.deepEqual([...holds(c.db, BAD), ...holds(c.db, PART)], []);
  assert.deepEqual(c.items().map((i) => i.type), ["notice", "user_message", "assistant_message"]);
  assert.equal(c.seen.filter((e) => e.type === "item.removed").length, 1);
});

const flag = { status: "failed", failure: { kind: "flagged", message: FLAGGED_MESSAGE } } as const;

test("changed files stay and can be undone; an attached file goes, unless another message has it", async (t) => {
  const h = await autoHome(t, { byItself: true, dropFlagged: true });
  await h.work.branches.refresh(h.project.id);
  const { attachments } = h.work;
  const [only, both] = [attachments.add("only.txt", Buffer.from("a")), attachments.add("both.txt", Buffer.from("b"))];
  const { threadId } = await h.work.chats.start({ commandId: "s1", projectId: h.project.id, mode: "debug", agent: "lead", from: { new: "flagged" }, text: "good", attachments: [both.id] });
  (await h.agent()).complete("ok");
  const free = () => until(() => h.store.getThread(threadId)!.runState !== "running", "it ended", 8000);
  await free();
  const { runId } = await h.runs.dispatch({ commandId: "s2", threadId, text: `bad ${BAD}`, attachments: attachments.claim([only.id, both.id], threadId) });
  const a = await h.agent();
  const file = join(a.opts.cwd, "limits.ts");
  writeFileSync(file, "changed\n");
  a.end(flag);
  await until(() => h.store.getRun(runId)!.completedAt !== null, "the flagged one to end", 8000);
  assert.match(h.store.getSnapshot(threadId, { window: false })!.items.at(-1)!.text!, /files it had already changed stay changed/);
  assert.deepEqual([attachments.read(only.id), attachments.read(both.id)?.file.name], [null, "both.txt"]);
  assert.equal(readFileSync(file, "utf8"), "changed\n");
  await h.work.snapshots.undo(threadId, runId, { back: false, overlap: "ask" });
  assert.equal(readFileSync(file, "utf8"), "export const max = 3;\n");
});

test("Auto: a flagged step stops the round with the plain reason", async (t) => {
  const h = await autoHome(t, { byItself: true });
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: "a1", projectId: h.project.id, mode: "auto", agent: "lead", from: { new: "export" }, text: "Add it", attachments: [], stop: "needed" });
  const a = await h.agent();
  await h.rounds().took(threadId, "code");
  a.end(flag);
  await until(() => h.rounds().view(threadId).round?.state === "paused", "it stops", 8000);
  assert.ok(h.rounds().view(threadId).round!.why!.includes(FLAGGED_MESSAGE));
});
