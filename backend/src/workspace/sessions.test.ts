// Sessions of Claude Code from the terminal, as chats. The last tests run the real program with a stand-in for its service.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { spawn } from "node-pty";
import type { Item } from "../chats/types.ts";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { claudeExecutable } from "../providers/claude/status.ts";
import type { Provider } from "../providers/types.ts";
import { RunManager } from "../runs/RunManager.ts";
import { until } from "../test/fakeClaude.ts";
import { fakeClaudeApi, wordsOf } from "../test/fakeClaudeApi.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { FakeSessionFile } from "../test/fakeSession.ts";

function setup<P extends Provider>(t: TestContext, providerFor: (claude: string) => P) {
  const s = fakeGitHub(t);
  const { project, path } = s.clone(s.onHub("me", "shop"), "shop");
  const claude = join(s.dir, "claude");
  const provider = providerFor(claude);
  const { work } = s;
  const runs = new RunManager({ db: s.db, store: s.store, stream: s.stream, provider, elsewhereMs: 200, folderFor: (th, text, sig) => work.chats.folderFor(th, text, sig), filesFor: (f) => work.attachments.forClaude(f), catchUp: (id) => work.sessions.beforeMessage(id), isOpenElsewhere: async (id) => (await work.sessions.openIn(id)) !== null });
  work.connect(runs);
  t.after(() => runs.shutdown());
  const items = (threadId: string) => s.store.getSnapshot(threadId, { window: false })!.items;
  const said = (threadId: string) => items(threadId).filter((i: Item) => ["user_message", "assistant_message", "notice"].includes(i.type)).map((i) => i.text);
  const send = (threadId: string, text: string) => runs.dispatch({ commandId: crypto.randomUUID(), threadId, text });
  const list = async () => (await work.sessions.all(project.id)).sessions.filter((l) => l.here);
  const open = (id: string, place: "copy" | "own" | null = null) => work.sessions.open(project.id, id, place);
  return { ...s, project, path, claude, provider, runs, items, said, send, list, open };
}
const fake = (t: TestContext) => setup(t, () => new FakeProvider());

function talk(cwd: string, turns = 1, more = {}) {
  const s = new FakeSessionFile(cwd, more);
  for (let i = 0; i < turns; i++) {
    s.asks(`Question ${i}`);
    s.says(`Answer ${i}`);
  }
  return s;
}

test("a session becomes a chat that asks first and costs nothing; twice is the same chat; older messages come later", async (t) => {
  const s = fake(t);
  const file = talk(s.path, 24, { gitBranch: "feature" });
  file.save(s.claude);
  assert.deepEqual((await s.list()).map((l) => [l.title, l.branch, l.messages, l.threadId, l.folder, l.gone]), [["Question 0", "feature", 24, null, s.path, false]]);
  const [a, b] = await Promise.all([s.open(file.id), s.open(file.id)]);
  assert.equal(a.threadId, b.threadId);
  const { threadId } = a;
  assert.equal((await s.list())[0]!.threadId, threadId);
  const thread = s.store.getThread(threadId)!;
  assert.deepEqual([thread.mode, thread.interactionMode, thread.worktreePath, thread.workspaceKind, thread.claudeSessionId, thread.runState], ["brainstorm", "plan", s.path, "existing", file.id, "idle"]);
  assert.equal(s.provider.sessions.length, 0);
  assert.equal(s.team.guard.limits.used(threadId).minutes, 0);

  let snap = s.store.getSnapshot(threadId, { window: false })!;
  assert.deepEqual([snap.runs.length, snap.runs.every((r) => r.source === "terminal" && r.costUsd === null), snap.hasMoreHistory], [10, true, true]);
  assert.match(s.said(threadId).at(-1)!, /on the branch feature\. Its folder is on main now/);
  assert.ok(snap.items[0]!.createdAt.startsWith("2026-12-20"));
  await s.work.sessions.loadOlder(threadId);
  const page = s.store.getOlderItems(threadId, snap.historyCursor!);
  assert.deepEqual([page.items[0]!.text, page.items.at(-1)!.text, page.hasMoreHistory], ["Question 4", "Answer 13", true]);
  await s.work.sessions.loadOlder(threadId);
  snap = s.store.getSnapshot(threadId, { window: false })!;
  assert.deepEqual([snap.items[0]!.text, snap.items.length, snap.hasMoreHistory], ["Question 0", 49, false]);

  await s.send(threadId, "Go on");
  const live = await s.provider.answering("Go on");
  assert.deepEqual([live.opts.resume, live.opts.nativeSessionId, live.opts.cwd], [true, file.id, s.path]);
  live.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the answer");
  assert.deepEqual(s.said(threadId).slice(-2), ["Go on", "ok"]);
});

test("folders: a sub folder, the user's worktree, a repo inside, and one that is gone", async (t) => {
  const s = fake(t);
  mkdirSync(join(s.path, "api"));
  const wt = join(s.working, "shop-idea");
  runGit(s.path, "worktree", "add", "-q", "-b", "idea", wt);
  const nested = join(s.path, "vendor");
  mkdirSync(nested);
  runGit(nested, "init", "-q");
  const gone = join(s.path, ".claude/worktrees/old");
  const at = Object.fromEntries([["sub", join(s.path, "api")], ["wt", wt], ["nested", nested], ["gone", gone], ["other", join(s.working, "shop-two")]].map(([k, folder]) => {
    const file = talk(folder!, 1, { gitBranch: k === "gone" ? "left" : "main" });
    file.save(s.claude);
    return [k!, file.id];
  })) as Record<string, string>;
  runGit(s.path, "branch", "left");
  const mine = talk(s.path, 1, { entrypoint: "z7-code" });
  mine.save(s.claude);
  const lines = new Map((await s.list()).map((l) => [l.id, l]));
  assert.deepEqual([...lines.keys()].sort(), [at.sub, at.wt, at.gone].sort());
  assert.deepEqual([lines.get(at.sub!)!.folder, lines.get(at.gone!)!.gone], [join(s.path, "api"), true]);

  const sub = s.store.getThread((await s.open(at.sub!)).threadId)!;
  assert.equal(sub.worktreePath, s.path);
  const inWt = s.store.getThread((await s.open(at.wt!)).threadId)!;
  assert.deepEqual([inWt.worktreePath, inWt.workspaceKind, inWt.branch], [wt, "existing", "idea"]);

  await assert.rejects(s.open(at.gone!), /folder of this session is gone.*Pick where/);
  const { threadId } = await s.open(at.gone!, "copy");
  await s.send(threadId, "Go on");
  const live = await s.provider.answering("Go on");
  assert.equal(s.store.getThread(threadId)!.branch, "left");
  assert.equal(live.opts.cwd, s.store.getThread(threadId)!.worktreePath);
  assert.deepEqual([live.opts.resume, live.opts.nativeSessionId], [true, at.gone]);
  live.complete("ok");
});

test("what was said in the terminal meanwhile stands before the next message, once, also when it is still being answered", async (t) => {
  const s = fake(t);
  const file = talk(s.path);
  const path = file.save(s.claude);
  const { threadId } = await s.open(file.id);
  const add = (fill: () => void) => {
    const from = file.rows.length;
    fill();
    appendFileSync(path, file.rows.slice(from).map((r) => `${JSON.stringify(r)}\n`).join(""));
  };
  add(() => (file.asks("In the terminal"), file.uses("t1", "Bash", { command: "ls" })));
  await s.work.sessions.look(threadId);
  assert.deepEqual(s.said(threadId), ["Question 0", "Answer 0", "In the terminal"]);
  add(() => (file.gets("t1", "a.ts"), file.says("One file")));
  await Promise.all([s.work.sessions.look(threadId), s.work.sessions.look(threadId)]);
  assert.deepEqual(s.said(threadId), ["Question 0", "Answer 0", "In the terminal", "One file"]);
  assert.equal(s.items(threadId).filter((i) => i.type === "command").length, 1);

  // A message that waits stays behind.
  add(() => (file.asks("Once more"), file.says("Yes")));
  await s.send(threadId, "From the app");
  (await s.provider.answering("From the app")).complete("Hello");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the answer");
  assert.deepEqual(s.said(threadId).slice(3), ["One file", "Once more", "Yes", "From the app", "Hello"]);
  const { runs } = s.store.getSnapshot(threadId, { window: false })!;
  assert.deepEqual(runs.map((r) => r.ordinal), [999_999, 1_000_000, 1_000_001, 1_000_002].map((n) => n + 1));
  assert.equal(s.store.startedBy(threadId), "user");
});

/** A clone of the same repo somewhere else, which the app does not know. */
function otherClone(s: ReturnType<typeof fake>, at: string) {
  runGit(s.dir, "clone", "-q", join(s.dir, "hub/github.com/me/shop.git"), at);
  runGit(at, "remote", "set-url", "origin", "git@github.com:Me/Shop.git");
  return at;
}
const save = (s: { claude: string }, cwd: string, turns = 1, more = {}, at?: string) => {
  const file = new FakeSessionFile(cwd, more, at === undefined ? undefined : Date.parse(at));
  for (let i = 0; i < turns; i++) (file.asks(`Question ${i} of ${cwd.split("/").at(-1)}`), file.says(`Answer ${i}`));
  file.save(s.claude);
  return file.id;
};

test("the same repo in another folder counts: its worktrees and inner folders too, and Claude goes on right there", async (t) => {
  const s = fake(t);
  const other = otherClone(s, join(s.dir, "Desktop/shop-old"));
  mkdirSync(join(other, "api"));
  const wt = join(s.dir, "Desktop/idea");
  runGit(other, "worktree", "add", "-q", "-b", "idea", wt);
  runGit(s.dir, "clone", "-q", s.onHub("me", "else"), join(s.dir, "Desktop/else"));
  const ids = [other, join(other, "api"), wt].map((f) => save(s, f));
  const elsewhere = save(s, join(s.dir, "Desktop/else"));
  const all = await s.work.sessions.all(s.project.id);
  assert.deepEqual(all.sessions.filter((l) => l.here).map((l) => l.id).sort(), [...ids].sort());
  // The same without the lines of the others.
  const only = await s.work.sessions.all(s.project.id, true);
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  assert.deepEqual(only.sessions.toSorted(byId), all.sessions.filter((l) => l.here).toSorted(byId));
  assert.deepEqual([only.elsewhere, only.root, only.places.map((p) => p.folder)], [1, all.root, [other]]);
  assert.equal(all.elsewhere, 0);
  assert.deepEqual([all.root, new Set(all.sessions.map((l) => l.place))], [s.path, new Set([other, join(s.dir, "Desktop/else")])]);
  // The same without a clone of the app's own.
  assert.equal((await s.work.sessions.all({ host: "github.com", owner: "ME", name: "shop" })).sessions.filter((l) => l.here).length, 3);
  await assert.rejects(s.open(elsewhere), /no longer on this computer/);

  const { threadId } = await s.open(ids[0]!);
  assert.match(s.said(threadId).at(-1)!, /^This ran in .*Desktop\/shop-old, another folder with this repo\. Claude goes on there\.$/);
  await s.send(threadId, "Go on");
  const live = await s.provider.answering("Go on");
  assert.deepEqual([live.opts.cwd, live.opts.nativeSessionId, live.opts.resume, s.store.getThread(threadId)!.projectId], [other, ids[0], true, s.project.id]);
  live.complete("ok");
  // What is done there is sent from there: the clone of the app doesn't have that branch.
  const inWt = (await s.open(ids[2]!)).threadId;
  writeFileSync(join(wt, "new.txt"), "x");
  runGit(wt, "add", "-A");
  runGit(wt, "commit", "-q", "-m", "New");
  await s.work.branches.push(inWt);
  assert.match(runGit(join(s.dir, "hub/github.com/me/shop.git"), "log", "--format=%s", "idea"), /^New/);
});

test("everything: by folder, with where it goes; what is gone is known by its old place; left out is what nobody misses", async (t) => {
  const s = fake(t);
  const unknown = join(s.dir, "Desktop/tool");
  runGit(s.dir, "clone", "-q", s.onHub("you", "tool"), unknown);
  const plain = join(s.dir, "Documents/ideas");
  mkdirSync(plain, { recursive: true });
  // A clone that was in the list once and is deleted, a worktree git still knows, one of a clone nobody knows, and one far from all.
  const was = s.clone(join(s.dir, "hub/github.com/me/shop.git"), "shop-was");
  await s.work.repos.list();
  s.store.removeProject(was.project.id);
  rmSync(was.path, { recursive: true });
  const wt = join(s.dir, "Desktop/wt-1");
  runGit(s.path, "worktree", "add", "-q", "-b", "wt", wt);
  rmSync(wt, { recursive: true });
  const at = {
    repo: save(s, s.path), was: save(s, join(was.path, "src")), wt: save(s, wt), movedWt: save(s, join(s.dir, "Old/wt-1")),
    tool: save(s, join(unknown, "src")), plain: save(s, plain), lost: save(s, join(s.dir, "lost/thing/.claude/worktrees/a")),
  };
  save(s, "/tmp/try-out");
  save(s, plain, 1, { entrypoint: "z7-code" });
  const all = await s.work.sessions.all(s.project.id);
  const of = (id: string) => all.sessions.find((l) => l.id === id)!;
  assert.deepEqual(all.sessions.filter((l) => l.here).map((l) => l.id).sort(), [at.repo, at.was, at.wt, at.movedWt].sort());
  assert.deepEqual([all.sessions.length, all.temporary, of(at.wt).gone, of(at.wt).place], [7, 1, true, s.path]);
  const goes = (id: string) => { const p = all.places.find((p) => p.folder === of(id).place)!; return [p.folder, p.goes, p.repo]; };
  assert.deepEqual([at.repo, at.tool, at.plain, at.lost].map(goes), [[s.path, "repo", "shop"], [unknown, "new", null], [plain, "none", null], [join(s.dir, "lost/thing"), "none", null]]);
  assert.deepEqual((await s.work.sessions.all(null)).sessions.filter((l) => l.here), []);
});

test("a clone whose address has a nickname from the ssh settings is the same repo", async (t) => {
  const s = fake(t);
  const other = otherClone(s, join(s.dir, "Desktop/shop-old"));
  runGit(other, "remote", "set-url", "origin", "git@me-work:me/shop.git");
  const id = save(s, other);
  assert.deepEqual((await s.list()).map((l) => l.id), [id]);
});

test("many at once: every one where it belongs and as old as it is, one that fails ends nothing, none twice, Claude is not asked", async (t) => {
  const s = fake(t);
  const unknown = join(s.dir, "Desktop/tool");
  runGit(s.dir, "clone", "-q", s.onHub("you", "tool"), unknown);
  const plain = join(s.dir, "Documents/ideas");
  mkdirSync(plain, { recursive: true });
  const old = save(s, s.path, 2, {}, "2026-11-01T10:00:00Z");
  const gone = save(s, join(s.path, ".claude/worktrees/old"), 1, {}, "2026-11-05T10:00:00Z");
  const tools = [save(s, unknown), save(s, join(unknown, "src"))];
  const ideas = save(s, plain);
  const lost = save(s, join(s.dir, "lost"));
  const had = (await s.open(old)).threadId;
  const ids = [gone, crypto.randomUUID(), ...tools, ideas, lost, old, gone];
  assert.deepEqual(s.work.sessions.bring(null, ids), { total: 7, done: 0, failed: [], running: true, stopped: false });
  await s.work.sessions.brought();
  const end = s.work.sessions.bringing()!;
  assert.deepEqual([end.done, end.running, end.failed.map((f) => f.why.slice(0, 35))], [6, false, ["This session is no longer on this c"]]);
  const chats = new Map(s.store.listThreads().map((c) => [c.claudeSessionId!, c]));
  assert.deepEqual([chats.size, s.store.listThreads().length, chats.get(old)!.id], [6, 6, had]);
  const tool = s.store.listProjects().find((p) => p.rootPath === unknown)!;
  assert.deepEqual(tools.map((id) => [chats.get(id)!.projectId, chats.get(id)!.worktreePath]), [[tool.id, unknown], [tool.id, unknown]]);
  assert.deepEqual([chats.get(ideas)!.projectId, chats.get(ideas)!.worktreePath, chats.get(lost)!.worktreePath], ["none", plain, null]);
  assert.deepEqual([chats.get(gone)!.updatedAt, chats.get(gone)!.worktreePath], ["2026-11-05T10:00:02.000Z", s.path]);
  assert.match(s.said(chats.get(gone)!.id)[2]!, /folder of this session is gone: .*Claude still knows what was said and goes on in /);
  assert.match(s.said(chats.get(lost)!.id)[2]!, /goes on in an empty folder/);
  assert.equal(s.provider.sessions.length, 0);

  await s.send(chats.get(ideas)!.id, "Go on");
  const live = await s.provider.answering("Go on");
  assert.deepEqual([live.opts.cwd, live.opts.nativeSessionId], [plain, ideas]);
  live.complete("ok");
  await s.send(chats.get(lost)!.id, "And here");
  const empty = await s.provider.answering("And here");
  assert.match(empty.opts.cwd, /plain-chats/);
  empty.complete("ok");
  s.work.sessions.stop();
  assert.equal(s.work.sessions.bringing(), null);
});

test("200 sessions, one of 100 MB: the list and bringing all of them in are quick, and it can be stopped", { timeout: 120_000 }, async (t) => {
  const s = fake(t);
  const ids = Array.from({ length: 199 }, (_, i) => save(s, s.path, 12, {}, new Date(Date.parse("2026-12-01T00:00:00Z") + i * 3_600_000).toISOString()));
  const big = talk(s.path);
  const path = big.save(s.claude);
  const filler = `${JSON.stringify({ type: "api-request-blob", message: "x".repeat(1_000_000) })}\n`;
  for (let i = 0; i < 100; i++) appendFileSync(path, filler);
  const from = big.rows.length;
  big.asks("After all that");
  big.says("Yes");
  appendFileSync(path, big.rows.slice(from).map((r) => `${JSON.stringify(r)}\n`).join(""));
  const took = async (what: () => Promise<unknown>) => { const at = performance.now(); await what(); return Math.round(performance.now() - at); };
  const first = await took(s.list);
  const again = await took(s.list);
  s.work.sessions.bring(s.project.id, [big.id, ...ids]);
  await until(() => s.work.sessions.bringing()!.done >= 20, "the first ones");
  s.work.sessions.stop();
  await s.work.sessions.brought();
  const { done, total, stopped } = s.work.sessions.bringing()!;
  assert.ok(stopped && done < total && s.store.listThreads().length === done);
  const rest = await took(async () => { s.work.sessions.bring(s.project.id, [big.id, ...ids]); await s.work.sessions.brought(); });
  assert.deepEqual([s.store.listThreads().length, s.work.sessions.bringing()!.done], [200, 200]);
  assert.deepEqual(s.store.listThreads().slice(0, 2).map((c) => c.claudeSessionId), [big.id, ids.at(-1)]);
  t.diagnostic(`list ${first} ms, again ${again} ms, ${200 - done} brought in ${rest} ms`);
  assert.ok(first < 3000 && again < 500 && rest < 30_000, `${first} ${again} ${rest}`);
});

test("a session that is empty, broken or gone is said in plain words", async (t) => {
  const s = fake(t);
  await assert.rejects(s.open(crypto.randomUUID()), /no longer on this computer/);
  await assert.rejects(s.open("../../etc/passwd"), /no longer on this computer/);
  assert.equal(s.store.listThreads().length, 0);
});

// ---------- the real program ----------

const run = promisify(execFile);

async function real(t: TestContext) {
  // Answers with what it remembers, so a memory that was split shows.
  const api = await fakeClaudeApi(({ messages }) => [{ text: `I know: ${[...new Set([...wordsOf(messages.filter((m) => m.role === "user")).matchAll(/\bword-(\w+)/g)].map((m) => m[1]))].join(" ")}` }]);
  t.after(api.close);
  const program = claudeExecutable(undefined)!;
  const envOf = (claude: string) => ({ PATH: process.env.PATH!, HOME: join(claude, ".."), CLAUDE_CONFIG_DIR: claude, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", TERM: "xterm-256color" });
  const s = setup(t, (claude) => new ClaudeProvider({ env: envOf(claude) }));
  mkdirSync(s.claude, { recursive: true });
  writeFileSync(join(s.claude, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", customApiKeyResponses: { approved: ["sk-test"], rejected: [] }, projects: { [s.path]: { hasTrustDialogAccepted: true } } }));
  const env = envOf(s.claude);
  const terminal = async (...args: string[]) => (await run(program, ["-p", ...args], { cwd: s.path, env })).stdout.trim();
  const answered = (threadId: string, last: string) => until(() => s.said(threadId).at(-1) === last && s.store.getThread(threadId)!.runState === "finished", `"${last}"`, 30_000).catch((err: unknown) => assert.fail(`${String(err)}; it says ${JSON.stringify(s.said(threadId))}`));
  const files = () => readdirSync(join(s.claude, "projects"), { recursive: true }).filter((f) => String(f).endsWith(".jsonl"));
  return { ...s, api, terminal, answered, files, program, env };
}

test("the real Claude Code: terminal, app, terminal, app: one session, each knows all of it", { timeout: 120_000 }, async (t) => {
  const s = await real(t);
  assert.equal(await s.terminal("word-one"), "I know: one");
  const [line] = await s.list();
  const { threadId } = await s.open(line!.id);
  assert.deepEqual(s.said(threadId), ["word-one", "I know: one"]);
  await s.send(threadId, "word-two");
  await s.answered(threadId, "I know: one two");
  // The app's own process still has the session open and does not know what is said now.
  assert.equal(await s.terminal("--resume", line!.id, "word-three"), "I know: one two three");
  await s.send(threadId, "word-four");
  await s.answered(threadId, "I know: one two three four");
  assert.deepEqual(s.said(threadId), ["word-one", "I know: one", "word-two", "I know: one two", "word-three", "I know: one two three", "word-four", "I know: one two three four"]);
  assert.equal(await s.terminal("--resume", line!.id, "word-five"), "I know: one two three four five");
  assert.equal(s.files().length, 1);
  assert.deepEqual((await s.list()).map((l) => [l.id, l.threadId]), [[line!.id, threadId]]);
});

test("the real Claude Code: open in the terminal the message waits, and goes when it is closed; a copy goes on at once", { timeout: 120_000 }, async (t) => {
  const s = await real(t);
  await s.terminal("word-one");
  const id = (await s.list())[0]!.id;
  const { threadId } = await s.open(id);
  const openTerminal = async () => {
    const tui = spawn(s.program, ["--resume", id], { cwd: s.path, env: s.env, cols: 100, rows: 30 });
    t.after(() => { try { tui.kill("SIGKILL"); } catch { /* it is gone */ } });
    await until(() => { try { return readdirSync(join(s.claude, "sessions")).some((f) => (JSON.parse(readFileSync(join(s.claude, "sessions", f), "utf8")) as { pid: number }).pid === tui.pid); } catch { return false; } }, "the terminal", 20_000);
    return tui;
  };
  const tui = await openTerminal();
  assert.deepEqual(await s.work.sessions.look(threadId), { openIn: "terminal" });
  await s.send(threadId, "word-two");
  await until(() => s.store.getThread(threadId)!.runState === "queued", "it to wait");
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual([s.store.getThread(threadId)!.runState, s.said(threadId).at(-1)], ["queued", "word-two"]);
  // Killed, it leaves its note behind; that counts for nothing.
  tui.kill("SIGKILL");
  await s.answered(threadId, "I know: one two");

  await s.runs.forget(threadId);
  await openTerminal();
  await s.send(threadId, "word-three");
  await until(() => s.store.getThread(threadId)!.runState === "queued", "it to wait");
  await s.work.sessions.copy(threadId);
  await s.answered(threadId, "I know: one two three");
  const copy = s.store.getThread(threadId)!.claudeSessionId!;
  assert.notEqual(copy, id);
  assert.equal(s.files().length, 2);
  assert.ok(!readFileSync(join(s.claude, "projects", String(s.files().find((f) => String(f).includes(id)))), "utf8").includes("word-three"), "the first one is as it was");
  await s.send(threadId, "word-four");
  await s.answered(threadId, "I know: one two three four");
  assert.equal(s.store.getThread(threadId)!.claudeSessionId, copy);
  // The one in the terminal is a session of its own again; the copy is the app's.
  assert.deepEqual((await s.list()).map((l) => [l.id, l.threadId]), [[id, null]]);
});

test("the real Claude Code: the folder is gone, and it goes on in a new copy with all it knew", { timeout: 120_000 }, async (t) => {
  const s = await real(t);
  const old = join(s.path, ".claude/worktrees/old");
  runGit(s.path, "worktree", "add", "-q", "-b", "left", old);
  await run(s.program, ["-p", "word-one"], { cwd: old, env: s.env });
  runGit(s.path, "worktree", "remove", "--force", old);
  rmSync(old, { recursive: true, force: true });
  const [line] = await s.list();
  assert.equal(line!.gone, true);
  const { threadId } = await s.open(line!.id, "copy");
  await s.send(threadId, "word-two");
  await s.answered(threadId, "I know: one two");
  assert.equal(s.store.getThread(threadId)!.claudeSessionId, line!.id);
  assert.equal(s.files().length, 1);
});

test("the real Claude Code: in another clone and in a folder without a repo it goes on right there, with all it knew", { timeout: 120_000 }, async (t) => {
  const s = await real(t);
  const other = otherClone(s as never, join(s.dir, "Desktop/shop-old"));
  const plain = join(s.dir, "Documents/ideas");
  mkdirSync(plain, { recursive: true });
  for (const cwd of [other, plain]) {
    await run(s.program, ["-p", "word-one"], { cwd, env: s.env });
    const line = (await s.work.sessions.all(s.project.id)).sessions.find((l) => l.folder === cwd)!;
    assert.equal(line.here, cwd === other);
    const { threadId } = await s.work.sessions.open(line.here ? s.project.id : null, line.id, null);
    await s.send(threadId, "word-two");
    await s.answered(threadId, "I know: one two");
    assert.ok(wordsOf(s.api.requests.at(-1)).includes(`working directory: ${cwd}`), "it does not work there");
    assert.equal(s.store.getThread(threadId)!.claudeSessionId, line.id);
    assert.equal(await run(s.program, ["-p", "--resume", line.id, "word-three"], { cwd, env: s.env }).then((r) => r.stdout.trim()), "I know: one two three");
  }
  assert.equal(s.files().length, 2);
});

/** The part of the SDK that forks looks where the process itself does. */
function forksIn(t: TestContext, claude: string) {
  const was = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claude;
  t.after(() => (was === undefined ? delete process.env.CLAUDE_CONFIG_DIR : (process.env.CLAUDE_CONFIG_DIR = was)));
}

test("the real Claude Code: a fork knows all until its answer, the first chat goes on without it", { timeout: 120_000 }, async (t) => {
  const s = await real(t);
  forksIn(t, s.claude);
  await s.terminal("word-one");
  const { threadId } = await s.open((await s.list())[0]!.id);
  for (const [word, all] of [["two", "one two"], ["three", "one two three"]]) {
    await s.send(threadId, `word-${word}`);
    await s.answered(threadId, `I know: ${all}`);
  }
  const before = s.store.getSnapshot(threadId, { window: false })!;
  const { threadId: fork } = await s.work.sessions.fork(threadId, before.runs[1]!.id);
  const { threadId: whole } = await s.work.sessions.fork(threadId, null);
  const made = s.store.getThread(fork)!;
  assert.deepEqual([made.title, made.claudeSessionReady, made.worktreePath, made.runState], [`${before.thread.title} (fork)`, true, s.path, "idle"]);
  assert.deepEqual(s.said(fork).filter((x) => !x!.startsWith("Forked")).slice(-2), ["word-two", "I know: one two"]);
  assert.match(s.said(fork).at(-1)!, /^Forked from “.*”\. That chat stays as it is\. Both chats work in the same folder\.$/);
  // Its page looks into the session: nothing in there is news.
  const n = s.said(fork).length;
  await s.work.sessions.look(fork);
  assert.equal(s.said(fork).length, n);

  await s.send(fork, "word-four");
  await s.answered(fork, "I know: one two four");
  await s.send(whole, "word-five");
  await s.answered(whole, "I know: one two three five");
  await s.send(threadId, "word-six");
  await s.answered(threadId, "I know: one two three six");
  assert.equal(new Set([threadId, fork, whole].map((id) => s.store.getThread(id)!.claudeSessionId)).size, 3);
  assert.equal(s.team.guard.limits.used(fork).dollars <= s.team.guard.limits.used(threadId).dollars, true);
});

test("a fork: its own files, a new branch from the one of the chat, a summary when there is no session; not while it answers", async (t) => {
  const s = fake(t);
  const { threadId } = await s.work.chats.start({ commandId: "a", projectId: s.project.id, mode: "auto", agent: null, from: { new: "idea" }, text: "First", attachments: [s.work.attachments.add("a.txt", Buffer.from("hello")).id], ticket: null });
  const live = await s.provider.answering("First");
  await assert.rejects(s.work.sessions.fork(threadId, null), /being answered/);
  live.complete("One");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the answer");
  const { threadId: fork } = await s.work.sessions.fork(threadId, null);
  const [a, b] = [s.store.getThread(threadId)!, s.store.getThread(fork)!];
  assert.deepEqual([b.workspaceKind, b.branch, b.baseRef, b.model, b.mode, b.agentType, b.claudeSessionId], ["new", null, "idea", a.model, a.mode, a.agentType, null]);
  assert.match(s.said(fork).at(-1)!, /new branch from idea .*not committed stay in the first chat\. It starts with a short summary/);
  const fileOf = (id: string) => (s.items(id).find((i) => i.type === "user_message")!.payload as { attachments: { id: string }[] }).attachments[0]!.id;
  assert.notEqual(fileOf(fork), fileOf(threadId));
  assert.equal(s.work.attachments.read(fileOf(fork))!.bytes.toString(), "hello");
  assert.deepEqual(s.store.getSnapshot(fork, { window: false })!.runs.map((r) => [r.costUsd, r.usage]), [[null, null]]);

  await s.send(fork, "Second");
  const second = await s.provider.answering("Second");
  assert.match(JSON.stringify(second), /First/);
  second.complete("Two");
  await until(() => s.store.getThread(fork)!.runState === "finished", "the answer");
  assert.notEqual(s.store.getThread(fork)!.worktreePath, a.worktreePath);
  assert.ok(!s.said(threadId).includes("Second"));
});
