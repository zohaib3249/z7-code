// The raw context as a page asks for it: in pages, searched on the server, with the helpers.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { MethodName, MethodParams, MethodResult } from "../../../shared/protocol.ts";
import { FakeSessionFile } from "../test/fakeSession.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerRawContext } from "./raw.ts";
import { PAGE } from "./rawPages.ts";
import { SentPrompts } from "./sentPrompts.ts";

const FAR = "x ".repeat(4_000);

function setup(t: TestContext, s: FakeSessionFile | null, model = "claude-opus-5-5") {
  const home = tempHome().dir;
  const was = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  t.after(() => {
    if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = was;
    rmSync(home, { recursive: true, force: true });
  });
  const { store, db } = newStore();
  const threadId = seedThread(store, { model }).id;
  if (s) db.prepare("UPDATE threads SET claude_session_id = ?, claude_session_ready = 1 WHERE id = ?").run(s.id, threadId);
  const registry = new MethodRegistry();
  registerRawContext(registry, store, () => "Rules of the app");
  const ask = async <M extends MethodName>(method: M, params: Omit<MethodParams<M>, "threadId">): Promise<MethodResult<M>> => {
    const got = await registry.call(method, { threadId, ...params });
    if (!got.ok) throw new Error(got.error.message);
    return got.result as MethodResult<M>;
  };
  return { store, db, threadId, ask, save: () => s!.save(home) };
}

test("the newest page first, older ones with a cursor that holds while the chat goes on, and from the start", async (t) => {
  const s = new FakeSessionFile("/repo");
  for (let i = 0; i < PAGE * 2 + 5; i++) s.asks(`Question ${i}`);
  const { ask, save } = setup(t, s);
  save();
  const { now, past, empty } = await ask("thread.raw", {});
  assert.deepEqual([now.parts, now.entries.length, now.left, past.parts, empty], [PAGE * 2 + 5, PAGE, PAGE + 5, 0, false]);
  assert.equal(now.entries.at(-1)!.text, `Question ${PAGE * 2 + 4}`);
  s.asks("Said meanwhile");
  save();
  const older = await ask("thread.rawMore", { of: "now", to: "older", at: now.entries[0]!.id });
  assert.deepEqual([older.entries[0]!.text, older.entries.at(-1)!.text, older.left], ["Question 5", `Question ${PAGE + 4}`, 5]);
  const oldest = await ask("thread.rawMore", { of: "now", to: "older", at: older.entries[0]!.id });
  assert.deepEqual([oldest.entries.length, oldest.left], [5, 0]);
  const start = await ask("thread.rawMore", { of: "now", to: "newer", at: null });
  assert.deepEqual([start.entries[0]!.text, start.left], ["Question 0", PAGE + 6]);
  assert.equal((await ask("thread.rawMore", { of: "now", to: "newer", at: start.entries.at(-1)!.id })).entries[0]!.text, `Question ${PAGE}`);
  await assert.rejects(ask("thread.rawMore", { of: "now", to: "older", at: "gone" }), /Press Refresh/);
});

test("words are looked for in all of each text, with the role, and the numbers are of what was found", async (t) => {
  const s = new FakeSessionFile("/repo");
  s.asks("Look at the shop");
  s.uses("c1", "Bash", { command: "ls" });
  s.gets("c1", `${FAR} the Golden key`);
  s.says("No key here");
  const { ask, save } = setup(t, s);
  save();
  const all = await ask("thread.raw", { shows: "all", words: "KEY" });
  assert.deepEqual([all.now.parts, all.now.entries.map((e) => e.role), all.asked], [2, ["tool", "assistant"], { shows: "all", words: "KEY" }]);
  const hit = all.now.entries[0]!;
  assert.ok(hit.text.length < hit.letters);
  assert.match(hit.found!, /the Golden key …$/);
  assert.equal(all.now.entries[1]!.found, undefined);
  assert.equal(all.now.letters, all.now.entries.reduce((n, e) => n + e.letters, 0));
  assert.deepEqual((await ask("thread.raw", { shows: "tool", words: "golden key" })).now.parts, 1);
  assert.deepEqual((await ask("thread.raw", { shows: "tool", words: "" })).now.entries.map((e) => e.what), ["Calls Bash", "Result of Bash"]);
  const none = await ask("thread.raw", { shows: "user", words: "key" });
  assert.deepEqual([none.now.parts, none.empty], [0, false]);
  assert.match((await ask("thread.rawText", { id: hit.id })).text, /Golden key$/);
});

test("helpers are searched too: which one has it, how often, and opened it shows only that", async (t) => {
  const s = new FakeSessionFile("/repo");
  s.asks("Go");
  const { ask, save } = setup(t, s);
  const folder = join(save().replace(/\.jsonl$/, ""), "subagents");
  mkdirSync(folder, { recursive: true });
  const helper = (id: string, does: string, says: string) => {
    const h = new FakeSessionFile("/repo", { isSidechain: true });
    const first = h.asks("Do it");
    h.add({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: says }] } }, first);
    writeFileSync(join(folder, `agent-${id}.jsonl`), h.text());
    writeFileSync(join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType: "tester", description: does }));
  };
  helper("a1", "Doors", `${FAR} a plum`);
  helper("a2", "Plum trees", "Nothing");
  helper("a3", "Windows", "Nothing");
  assert.equal((await ask("thread.raw", { words: "plum" })).helpers.length, 3);
  const found = async (shows: "all" | "user" | "tool", words: string) => (await ask("thread.rawFind", { shows, words })).helpers.map((h) => [h.id, h.hits]).sort();
  assert.deepEqual(await found("all", "plum"), [["a1", 1], ["a2", 0]]);
  assert.deepEqual(await found("user", "plum"), []);
  assert.deepEqual(await found("user", ""), [["a1", 1], ["a2", 1], ["a3", 1]]);
  assert.deepEqual(await found("tool", ""), []);
  const { part } = await ask("thread.rawHelper", { helper: "a1", words: "plum" });
  assert.deepEqual(part.entries.map((e) => e.what), ["Says"]);
  assert.match(part.entries[0]!.found!, /a plum/);
  assert.deepEqual((await ask("thread.rawHelper", { helper: "a1" })).part.entries.map((e) => e.what), ["Sent to the helper", "Says"]);
  assert.match((await ask("thread.rawText", { helper: "a1", id: part.entries[0]!.id })).text, /a plum$/);
  helper("a3", "Windows", "A plum now");
  assert.deepEqual(await found("all", "plum"), [["a1", 1], ["a2", 0], ["a3", 1]], "a changed one is read again");
  await assert.rejects(ask("thread.rawHelper", { helper: "../a1" }), /not saved any more/);
});

test("what the app sent in the user's name says so, in a session file and in the app's own list", async (t) => {
  const s = new FakeSessionFile("/repo");
  const { ask, save, store, db, threadId } = setup(t, s);
  const mine = store.sendMessage({ commandId: "c1", threadId, text: "Mine", status: "starting" }).run.id;
  db.prepare("UPDATE runs SET status = 'completed' WHERE id = ?").run(mine);
  const its = store.sendMessage({ commandId: "c2", threadId, text: "Go on", status: "starting", source: "auto" }).run.id;
  s.add({ type: "user", uuid: mine, message: { role: "user", content: "Mine" } });
  s.add({ type: "user", uuid: its, message: { role: "user", content: "Go on" } });
  save();
  const want = [["user", "You", "Mine"], ["user", "Sent by Z7 Code, not by you", "Go on"]];
  assert.deepEqual((await ask("thread.raw", {})).now.entries.map((e) => [e.role, e.what, e.text]), want);
  db.prepare("UPDATE threads SET claude_session_ready = 0 WHERE id = ?").run(threadId);
  const { now, from } = await ask("thread.raw", {});
  assert.deepEqual([from, now.head.map((e) => e.text), now.entries.map((e) => [e.role, e.what, e.text])], ["app", ["Rules of the app"], want]);
});

test("the instructions of Claude Code stay beside those of the app, and always come whole with the first page", async (t) => {
  const s = new FakeSessionFile("/repo");
  const { ask, save, db, threadId } = setup(t, s);
  s.asks("Go");
  s.add({ type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: ["# Rules\nOf the app, before.", "A short note of Claude Code."], tools: [{ name: "Read" }] } });
  for (let i = 0; i < PAGE + 1; i++) s.says(`Answer ${i}`);
  save();
  const prompts = new SentPrompts(db);
  prompts.sent({ threadId, nativeSessionId: s.id, resume: false }, "# Rules\nOf the app, before.");
  prompts.sent({ threadId, nativeSessionId: s.id, resume: true }, "# Rules\nOf the app, now.");
  const { now, past } = await ask("thread.raw", {});
  assert.deepEqual(now.head.map((e) => [e.id, e.text.split("\n").at(-1)]), [["prompt:1", "A short note of Claude Code."], ["app:0", "Of the app, now."], ["tool:0", ""]]);
  assert.deepEqual([now.entries.length, now.left, now.parts], [PAGE, 2, PAGE + 5]);
  assert.deepEqual(past.head.map((e) => e.what), ["Rules, as it was at the start"]);
});
