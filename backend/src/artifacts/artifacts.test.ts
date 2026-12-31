import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ask } from "../test/fakeClaude.ts";
import { type ApiBlock, type ApiRequest, wordsOf } from "../test/fakeClaudeApi.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { realClaude } from "../test/realClaude.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { Changes } from "../lib/changes.ts";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import { Artifacts } from "./artifacts.ts";
import { takeOutSecrets } from "./secrets.ts";
import { fieldsSoFar } from "./writing.ts";

const says = (words: RegExp) => (e: unknown) => e instanceof Error && words.test(e.message);
function made() {
  const s = newStore();
  const chat = seedThread(s.store, { title: "Sales chat" });
  const artifacts = new Artifacts({ db: s.db, chats: s.store, changes: new Changes() });
  const page = (text = "<h1>Sales</h1>") => artifacts.create(chat.id, { title: "Sales", kind: "page", text });
  return { ...s, chat, artifacts, page };
}
let n = 0;
const click = () => `click-${++n}`;

test("every change is a version; an old one comes back as a new one, and nothing in between goes away", () => {
  const { artifacts, page, chat } = made();
  const { id } = page();
  artifacts.update(chat.id, id, { old: "Sales", new: "Sales by month", note: "Better name", seen: 1 });
  const saved = artifacts.save(id, { text: "<h1>Mine</h1>", base: 2, over: false, commandId: "a" });
  assert.deepEqual(saved, { state: "saved", version: 3, secrets: 0 });
  assert.deepEqual(artifacts.save(id, { text: "<h1>Mine</h1>", base: 2, over: false, commandId: "a" }), saved, "a second click is the same one");
  assert.deepEqual(artifacts.goBack(id, 1, click()), { state: "saved", version: 4, secrets: 0 });
  const v = artifacts.get(id);
  assert.equal(v.text, "<h1>Sales</h1>");
  assert.deepEqual(v.versions.map((x) => [x.n, x.by, x.note]), [[4, "user", "Version 1 again"], [3, "user", "Changed by you"], [2, "claude", "Better name"], [1, "claude", "Made"]]);
  assert.equal(artifacts.get(id, 2).text, "<h1>Sales by month</h1>");
  assert.throws(() => artifacts.get(id, 9), says(/not there any more/));
});

test("the user and Claude change it at once: nobody's text is lost", () => {
  const { artifacts, page, chat } = made();
  const { id } = page("one two three");
  artifacts.save(id, { text: "one TWO three", base: 1, over: false, commandId: click() });
  // Claude only knows version 1.
  assert.throws(() => artifacts.update(chat.id, id, { text: "all new", seen: 1 }), says(/The user changed it meanwhile: it is at version 2/));
  assert.throws(() => artifacts.update(chat.id, id, { text: "all new", seen: null }), says(/version 2 now/));
  const r = artifacts.update(chat.id, id, { old: "three", new: "3", seen: 1 });
  assert.deepEqual([r.version, r.others, artifacts.get(id).text], [3, true, "one TWO 3"]);
  // The user typed on top of version 2.
  assert.deepEqual(artifacts.save(id, { text: "one TWO three four", base: 2, over: false, commandId: click() }), { state: "changed", version: 3, by: "claude" });
  assert.equal(artifacts.get(id).version, 3);
  artifacts.save(id, { text: "one TWO three four", base: 2, over: true, commandId: click() });
  assert.deepEqual([artifacts.get(id).text, artifacts.get(id, 3).text], ["one TWO three four", "one TWO 3"]);
});

test("a place to change has to be in it exactly once; an unknown kind, no text and too much text are said", () => {
  const { artifacts, page, chat } = made();
  const { id } = page("a b a");
  assert.throws(() => artifacts.update(chat.id, id, { old: "a", new: "c", seen: 1 }), says(/in it 2 times/));
  assert.throws(() => artifacts.update(chat.id, id, { old: "x", new: "c", seen: 1 }), says(/not in it/));
  assert.throws(() => artifacts.create(chat.id, { title: "x", kind: "film", text: "x" }), says(/one of: component, page, document/));
  assert.throws(() => artifacts.create(chat.id, { title: "x", kind: "page", text: "  " }), says(/nothing in it/));
  assert.throws(() => artifacts.create(chat.id, { title: "x", kind: "page", text: "x".repeat(5_000_001) }), says(/too long/));
  assert.equal(artifacts.list().length, 1, "and nothing half made is left");
  // `$&` and the like are only text.
  artifacts.update(chat.id, id, { old: "b", new: "$& $1", seen: 1 });
  assert.equal(artifacts.get(id).text, "a $& $1 a");
});

test("passwords and keys are taken out of text and files, and it is counted", () => {
  const { artifacts, chat } = made();
  const key = "ghp_" + "a1B2c3D4e5".repeat(4);
  const { id, secrets } = artifacts.create(chat.id, { title: `Keys ${key}`, kind: "page", text: `<p>${key}</p><script>const token = "abc123def456"; const url = "postgres://me:pa55word@db/x"; const next = token(userId1);</script>`, files: [{ name: "a.csv", type: "text/csv", bytes: Buffer.from(`name\n${key}\n`) }] });
  assert.equal(secrets, 4);
  const v = artifacts.get(id);
  assert.equal(v.text, `<p>[taken out]</p><script>const token = "[taken out]"; const url = "postgres://me:[taken out]@db/x"; const next = token(userId1);</script>`);
  assert.equal(v.artifact.title, "Keys [taken out]");
  assert.equal(v.versions[0]!.secrets, 4);
  assert.equal(Buffer.from(artifacts.files(id, 1)[0]!.data, "base64").toString(), "name\n[taken out]\n");
  for (const fine of ['<input type="password" name="password">', "token: getToken(user1)", "password = document.getElementById('p1')", "the secret: 12345678 things", '{"apiKey": "API_KEY_HERE"}'.toLowerCase()]) assert.deepEqual(takeOutSecrets(fine), { text: fine, count: 0 });
  assert.equal(takeOutSecrets("DB_PASSWORD=hunter2hunter2\nA=1").text, "DB_PASSWORD=[taken out]\nA=1");
});

test("the chat is deleted: the artifact stays and says where it came from", () => {
  const { artifacts, page, chat, store } = made();
  const { id } = page();
  assert.deepEqual([artifacts.list()[0]!.chat, artifacts.list()[0]!.chatGone], ["Sales chat", false]);
  store.deleteThread(chat.id);
  const [a] = artifacts.list();
  assert.deepEqual([a!.id, a!.chat, a!.chatGone, a!.repo !== null], [id, "Sales chat", true, true]);
});

test("deleted ones can be brought back for 30 days; pinned ones come first", () => {
  const { artifacts, page } = made();
  const [one, two] = [page(), page()];
  artifacts.pin(one.id, true);
  assert.deepEqual(artifacts.list().map((a) => a.id), [one.id, two.id]);
  artifacts.remove(one.id);
  assert.deepEqual([artifacts.list().map((a) => a.id), artifacts.list({ deleted: true }).map((a) => a.id)], [[two.id], [one.id]]);
  artifacts.recover(Date.now() + 29 * 24 * 3600_000);
  artifacts.bringBack(one.id);
  assert.equal(artifacts.list().length, 2);
  artifacts.remove(one.id);
  artifacts.recover(Date.now() + 31 * 24 * 3600_000);
  assert.deepEqual([artifacts.list().length, artifacts.list({ deleted: true }).length], [1, 0]);
  assert.throws(() => artifacts.bringBack(one.id), says(/not there any more/));
});

test("files belong to a version and stay with the next one", () => {
  const { artifacts, chat } = made();
  const { id } = artifacts.create(chat.id, { title: "x", kind: "page", text: "1", files: [{ name: "a.png", type: "image/png", bytes: Buffer.from("A") }] });
  artifacts.update(chat.id, id, { text: "2", seen: 1, files: [{ name: "a.png", type: "image/png", bytes: Buffer.from("B") }, { name: "b.csv", type: "text/csv", bytes: Buffer.from("x") }] });
  const at = (v: number) => artifacts.files(id, v).map((f) => [f.name, Buffer.from(f.data, "base64").toString()]);
  assert.deepEqual([at(1), at(2)], [[["a.png", "A"]], [["a.png", "B"], ["b.csv", "x"]]]);
  assert.throws(() => artifacts.update(chat.id, id, { text: "3", seen: 2, files: [{ name: "big.png", type: "image/png", bytes: Buffer.alloc(6 * 1024 * 1024) }] }), says(/too big/));
  assert.equal(artifacts.get(id).version, 2);
});

test("what Claude writes can be seen while it grows, whatever it is cut in", () => {
  const whole = JSON.stringify({ title: "Sales “é” \\ \n", kind: "page", text: '<h1 class="a">Übersicht</h1> \\' });
  let before = "";
  for (let i = 0; i <= whole.length; i++) {
    const { text = "" } = fieldsSoFar(whole.slice(0, i));
    assert.ok(text.startsWith(before) || before === "", `cut at ${i}: ${text}`);
    before = text;
  }
  assert.deepEqual(fieldsSoFar(whole), JSON.parse(whole));
  assert.deepEqual(fieldsSoFar('{"a": "x\\u00e'), { a: "x" });
});

test("stopped, or the app closed, while it is written: what is there is kept and marked", () => {
  const { artifacts, chat, db, store } = made();
  const json = JSON.stringify({ title: "Report", kind: "document", text: "# Report\n" + "word ".repeat(40) }).slice(0, -30);
  const { run } = store.sendMessage({ commandId: "ask", threadId: chat.id, text: "Make a report", status: "starting" });
  store.setRunStatus(run.id, "running");
  artifacts.write(chat.id, "call1", "create", json);
  assert.deepEqual(artifacts.nowWriting(chat.id).map((w) => [w.title, w.kind, w.id]), [["Report", "document", null]]);
  artifacts.answerEnded(chat.id);
  const [a] = artifacts.list();
  assert.deepEqual([a!.title, a!.unfinished, artifacts.nowWriting(chat.id).length], ["Report", true, 0]);
  const card = store.getSnapshot(chat.id)!.items.at(-1)!.payload as { tool: string; output: string };
  assert.deepEqual([card.tool, card.output], ["mcp__Artifacts__create", `Not finished: ${a!.id}`], "the chat shows its card");
  // The app ended: only the database is left.
  db.prepare("INSERT INTO artifact_writing (call_id, thread_id, tool, json) VALUES ('call2', ?, 'create', ?)").run(chat.id, json);
  const again = new Artifacts({ db, chats: store, changes: new Changes() });
  again.recover();
  assert.equal(again.list().filter((x) => x.unfinished).length, 2);
  again.recover();
  assert.equal(again.list().length, 2, "once");
  // Finished as usual: nothing half is left.
  artifacts.write(chat.id, "call3", "create", json);
  artifacts.written("call3");
  artifacts.answerEnded(chat.id);
  assert.equal(artifacts.list().length, 2);
});

test("while it is written the page gets only what is new, and all of it when a key was taken out of what it has", () => {
  const { artifacts, chat } = made();
  const so = (text: string) => JSON.stringify({ title: "Notes", kind: "document", text }).slice(0, -2);
  assert.equal(artifacts.hasAny(chat.id), false);
  artifacts.write(chat.id, "c", "create", so("# One\n"));
  assert.equal(artifacts.hasAny(chat.id), true);
  assert.equal(artifacts.nowWriting(chat.id)[0]!.size, 6);
  const first = artifacts.writingText(chat.id, "c", 0, 0)!;
  assert.deepEqual([first.from, first.text], [0, "# One\n"]);
  artifacts.write(chat.id, "c", "create", so("# One\nmore sk-abc"));
  const next = artifacts.writingText(chat.id, "c", first.turn, 6)!;
  assert.deepEqual([next.turn, next.from, next.text], [first.turn, 6, "more sk-abc"]);
  artifacts.write(chat.id, "c", "create", so(`# One\nmore sk-abc${"d".repeat(30)}`));
  const other = artifacts.writingText(chat.id, "c", next.turn, 17)!;
  assert.deepEqual([other.turn === next.turn, other.from, other.text], [false, 0, "# One\nmore [taken out]"]);
  assert.equal(artifacts.writingText("another", "c", 0, 0), null);
  artifacts.written("c");
  assert.equal(artifacts.writingText(chat.id, "c", other.turn, 3), null);
  assert.equal(artifacts.hasAny(chat.id), false);
});

test("a picture is kept for one version, light and dark", () => {
  const { artifacts, page, chat } = made();
  const { id } = page();
  const png = (s: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(s)]);
  artifacts.keepPicture(id, { version: 1, dark: true, bytes: png("dark") });
  assert.deepEqual([artifacts.list()[0]!.light, artifacts.list()[0]!.dark], [false, true]);
  assert.deepEqual(artifacts.picture(id, false)!.bytes, artifacts.picture(id, true)!.bytes, "the other one is better than none");
  artifacts.update(chat.id, id, { text: "2", seen: 1 });
  assert.equal(artifacts.list()[0]!.dark, false);
  artifacts.keepPicture(id, { version: 1, dark: false, bytes: png("late") });
  assert.equal(artifacts.list()[0]!.light, false, "one of an older version is not taken");
  assert.throws(() => artifacts.keepPicture(id, { version: 2, dark: false, bytes: Buffer.from("<html>") }), says(/no picture/));
});

test("a full disk: it says so and nothing is half saved", () => {
  const { artifacts, page, db } = made();
  const { id } = page();
  const { page_count } = db.prepare("PRAGMA page_count").get() as { page_count: number };
  db.exec(`PRAGMA max_page_count = ${page_count + 2}`);
  assert.throws(() => artifacts.save(id, { text: "x".repeat(200_000), base: 1, over: false, commandId: click() }), says(/disk is full/));
  assert.equal(artifacts.get(id).version, 1);
});

test("500 of them are listed quickly", () => {
  const { artifacts, page } = made();
  for (let i = 0; i < 500; i++) page(`<h1>${i}</h1>${"x".repeat(20_000)}`);
  const from = performance.now();
  assert.equal(artifacts.list().length, 500);
  assert.ok(performance.now() - from < 300);
});

test("with the real Claude Code: the chat and its helper make and change artifacts in Plan, and nobody is asked", { timeout: 90_000 }, async (t) => {
  const claude = realClaude(t);
  const { dir, team, start } = rulesHome(t);
  const repo = join(dir, "demo-rewards");
  runGit(repo, "init", "-q");
  const make = (title: string): ApiBlock => ({ tool: "mcp__Artifacts__create", input: { title, kind: "document", text: `# ${title}\n${"word ".repeat(20)}` } });
  const lead: ApiBlock[] = [make("By the chat"), { tool: "Agent", input: { subagent_type: "coder", description: "Make", prompt: "Make one" } }, { text: "The coder makes one." }, { tool: "mcp__Artifacts__list", input: {} }];
  const helper: ApiBlock[] = [make("By the helper")];
  const isHelper = (r: ApiRequest, name: string) => wordsOf(r.system).includes(`You are "${name}"`);
  const api = await claude.api((r) => (isHelper(r, "Coder") ? [helper.shift() ?? { text: "HELPER-DONE" }] : isHelper(r, "Team") ? [lead.shift() ?? { text: "All done." }] : [{ text: "ok" }]));
  const home = join(dir, "home");
  const provider = new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, check: (opts, call) => team.check(opts, call), tools: createToolbox(team.tools, team, undefined, { artifacts: team.artifacts, readFile: () => Buffer.from("") }) });
  const thread = start("lead");
  const writes: string[] = [];
  const write = team.artifacts.write.bind(team.artifacts);
  team.artifacts.write = (...a) => (writes.push(a[2]), write(...a));
  const session = await claude.open(provider, { threadId: thread.id, nativeSessionId: crypto.randomUUID(), resume: false, cwd: repo, title: "Test", model: { model: "claude-sonnet-4-5", effort: null }, mode: "approval-required", interactionMode: "plan", repoSettings: false, skills: team.skillsFor(thread) });
  const events = await ask(session, "Plan it");
  assert.deepEqual(events.filter((e) => e.type === "approval.requested"), []);
  assert.deepEqual(team.artifacts.list().map((a) => a.title).sort(), ["By the chat", "By the helper"]);
  assert.ok(events.some((e) => e.type === "tool.done" && !e.isError && e.output.includes("By the helper (document, version 1, this chat)")), "and finds them again");
  assert.deepEqual(writes, ["create"], "what the chat writes is followed while it grows");
  assert.equal(team.artifacts.nowWriting(thread.id).length, 0);
  assert.ok(!events.some((e) => (e.type as string) === "tool.writing"));
});

test("what is done inside one is kept over versions, only for it, and not without end", () => {
  const { artifacts, page, chat } = made();
  const [a, b] = [page().id, page().id];
  assert.equal(artifacts.kept(a), null);
  artifacts.keep(a, { packed: "[1]" });
  artifacts.update(chat.id, a, { text: "<p>y</p>", seen: 1 });
  assert.deepEqual([artifacts.kept(a), artifacts.kept(b)], ['{"packed":"[1]"}', null]);
  assert.throws(() => artifacts.keep(a, { much: "x".repeat(600_000) }), says(/remember too much/));
  assert.throws(() => artifacts.keep("nobody", {}), says(/not there any more/));
  artifacts.keep(a, {});
  assert.equal(artifacts.kept(a), null);
});
