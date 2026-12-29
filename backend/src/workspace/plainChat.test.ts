import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { connectionsTool } from "../rules/mapTool.ts";
import { git } from "../git/git.ts";
import { buildQueryOptions, sessionKey } from "../providers/claude/options.ts";
import { RunManager } from "../runs/RunManager.ts";
import { fakeGitHub } from "../test/fakeGitHub.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { MethodRegistry } from "../ws/methods.ts";
import type { NewChat } from "./chats.ts";
import { registerWorkMethods } from "./methods.ts";

function setup(t: TestContext) {
  const s = fakeGitHub(t);
  const { work, team } = s;
  const provider = new FakeProvider();
  const newRuns = () => new RunManager({ db: s.db, store: s.store, stream: s.stream, provider, skillsFor: (th) => team.skillsFor(th), pageOf: (th, path) => team.pageTitle(th.projectId, path), folderFor: (th, text, sig) => work.chats.folderFor(th, text, sig), filesFor: (f) => work.attachments.forClaude(f), asks: work.asks, snapshots: work.snapshots, plans: work.plans });
  const runs = newRuns();
  work.connect(runs);
  t.after(() => runs.shutdown());
  const registry = new MethodRegistry();
  registerWorkMethods(registry, work, { store: s.store, runs, team });
  const ask = async (method: string, params: unknown) => {
    const r = await registry.call(method, params);
    assert.ok(r.ok, JSON.stringify(r));
    return r.result;
  };
  const chat = (text: string, more: Partial<NewChat> = {}): NewChat => ({ commandId: text, projectId: WITHOUT_REPO, mode: "auto", agent: "lead", from: { new: "x" }, text, attachments: [], ...more });
  const folders = () => (existsSync(join(s.dir, "data/plain-chats")) ? readdirSync(join(s.dir, "data/plain-chats")) : []);
  return { ...s, provider, runs, newRuns, ask, chat, folders };
}

test("without a repo: an empty folder of its own, no git, and it goes on in the same place", async (t) => {
  const s = setup(t);
  // Every git call of the app goes through the PATH.
  const bin = join(s.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$@" >> ${join(s.dir, "git-calls")}\nexit 1\n`, { mode: 0o755 });
  const { PATH } = process.env;
  process.env.PATH = `${bin}:${PATH}`;
  t.after(() => (process.env.PATH = PATH));

  const [a, b] = await Promise.all([s.work.chats.start(s.chat("Hello")), s.work.chats.start(s.chat("Hello"))]);
  assert.equal(a.threadId, b.threadId);
  const claude = await s.provider.answering("Hello");
  const folder = join(s.dir, "data/plain-chats", a.threadId);
  assert.equal(claude.opts.cwd, folder);
  assert.deepEqual(readdirSync(folder), []);
  assert.equal(claude.opts.repoSettings, false);
  const thread = s.store.getThread(a.threadId)!;
  assert.deepEqual([thread.mode, thread.agentType, thread.branch, thread.worktreePath, thread.interactionMode], ["auto", "lead", null, folder, "plan"]);
  claude.complete("Hi");
  await until(() => s.store.getThread(a.threadId)!.runState === "finished", "the answer");
  await s.runs.dispatch({ commandId: "more", threadId: a.threadId, text: "And now" });
  const next = await s.provider.answering("And now");
  assert.equal(next.opts.cwd, folder);
  next.complete("ok");
  await until(() => s.store.getThread(a.threadId)!.runState === "finished", "the second answer");
  const stands = () => {
    const th = s.store.getThread(a.threadId)!;
    return [th.mode, th.agentType, th.interactionMode, th.runtimeMode];
  };
  s.work.chats.set(a.threadId, "debug", "lead");
  assert.deepEqual(stands(), ["debug", "lead", "plan", "approval-required"], "it changes no files, whatever is picked");

  await s.ask("thread.delete", { threadId: a.threadId });
  await s.ask("thread.delete", { threadId: a.threadId });
  assert.deepEqual(s.folders(), []);
  assert.equal(existsSync(join(s.dir, "git-calls")), false);
  await git(s.dir, ["status"]);
  assert.ok(existsSync(join(s.dir, "git-calls")), "a call would have been seen");
});

test("it is no repo anywhere, and deleting one chat leaves the folder of another", async (t) => {
  const s = setup(t);
  const one = await s.work.chats.start(s.chat("one"));
  const two = await s.work.chats.start(s.chat("two"));
  (await s.provider.answering("one")).complete("ok");
  (await s.provider.answering("two")).complete("ok");
  await until(() => s.store.listThreads().every((th) => th.runState === "finished"), "both answers");
  assert.deepEqual((await s.work.repos.list()).local, []);
  const shell = s.store.getShellSnapshot();
  assert.deepEqual([shell.projects, shell.threads.length], [[], 2]);
  assert.equal(s.store.getProject(WITHOUT_REPO), null);
  assert.equal(await s.team.placeOf(one.threadId), null);
  assert.deepEqual(await s.ask("thread.delete", { threadId: one.threadId }), { kept: null });
  assert.deepEqual(s.folders(), [two.threadId]);
});

const putIn = (dir: string) => (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

test("without a repo the team answers with those of it that look things up; it can't change files", async (t) => {
  const s = setup(t);
  putIn(s.dir)("data/rules/words.md", "---\nread: always\n---\nUse plain words.");
  const { threadId } = await s.work.chats.start(s.chat("rules"));
  const { opts } = await s.provider.answering("rules");
  const skills = opts.skills!;
  assert.doesNotMatch(skills.instructions, /repos of the team|git status|outside of this copy/);
  assert.deepEqual([skills.plugin, skills.agent!.uses, skills.map, skills.fetches, skills.worksIn], [null, ["read", "web", "jira"], true, true, false]);
  assert.match(skills.instructions, /^# Agent: Team\nYou are "Team"[^]*\n# Mode: Auto\n[^]*# Tools \(MCP\)[^]*# Helpers \(sub-agents\) you can start[^]*# Rules[^]*# Where you work: no repo/, "who, the mode, what it can call on, then the rest");
  assert.doesNotMatch(skills.instructions, /\n- (code|ui): /, "ways that change something need a repo");
  assert.deepEqual(skills.agent!.helpers.map((h) => [h.name, h.uses]), [["planner", ["read", "jira"]], ["debugger", ["read", "web"]], ["reviewer", ["read"]], ["investigator", ["read", "web", "jira"]], ["specialist", ["read", "web", "jira"]], ["helper", ["read", "web", "jira"]]]);
  assert.deepEqual(s.team.given(threadId).items.filter((i) => i.kind !== "rule").map((i) => i.title), ["Planner", "Debugger", "Reviewer", "Investigator", "Specialist", "Explorer"]);
  assert.equal(s.team.pageTitle(WITHOUT_REPO, "/x/y.md"), null);
  for (const helper of [null, "helper"]) {
    const call = { cwd: opts.cwd, helper, callId: "1" };
    assert.equal((await s.team.check(opts, { ...call, tool: "Write", input: { file_path: join(s.dir, "a.txt"), content: "x" } })).decision, "block");
    assert.equal((await s.team.check(opts, { ...call, tool: "Bash", input: { command: "ls" } })).decision, "block");
    assert.equal((await s.team.check(opts, { ...call, tool: "WebSearch", input: { query: "x" } })).decision, "allow");
    assert.equal((await s.team.check(opts, { ...call, tool: "Agent", input: { subagent_type: "helper" } })).decision, helper === null ? "allow" : "block", "a helper starts none");
  }
  const about = (tool: string, input: Record<string, unknown>, blockedPath: string | null) => s.work.asks.look(threadId, { type: "approval.requested", requestId: "r", tool, input, blockedPath, cwd: opts.cwd, helper: null } as never, skills.agent);
  assert.equal(about("WebSearch", { query: "x" }, null), null, "nobody is asked");
  assert.ok(about("Read", { file_path: join(s.dir, "a.txt") }, join(s.dir, "a.txt")), "outside of its folder the user is asked");
  const made = buildQueryOptions(opts, { env: {}, managedMcp: false, canUseTool: async () => ({ behavior: "deny", message: "" }), spawn: (() => {}) as never });
  assert.doesNotMatch(JSON.stringify(made.systemPrompt), /CLAUDE\.md|switches the chat to Code/);
  assert.equal((made.tools as string[]).some((x) => ["Bash", "Write", "Edit"].includes(x)), false);
  assert.ok((made.tools as string[]).includes("Agent"));
});

test("with a skills repo it knows the skills for every repo, the start page, the map and where the code is", async (t) => {
  const s = setup(t);
  const put = putIn(s.dir);
  const team = join(s.dir, "team");
  put("team/index.md", "# All repos\nSTART-PAGE");
  put("team/global/rules/words.md", "---\nread: always\n---\nUse plain words.");
  put("team/global/rules/money.md", "---\nread: needed\nabout: payouts\n---\nRound down.");
  put("team/global/skills/release/SKILL.md", "---\nname: release\ndescription: How to release\n---\nSteps");
  put("team/repos/shop/rules.md", "Shop only.");
  put("team/repos/shop/skills/sell/SKILL.md", "---\nname: sell\ndescription: How to sell\n---\nSteps");
  put("team/repos/shop/repo.yml", "name: shop\ngithub: acme/shop\nsummary: Sells things.\nread_from: {tag: v1, date: 2026-11-17}\nconnections:\n  - id: postgres:app.asset\n    direction: out\n    what: All assets.\n");
  put("team/repos/till/repo.yml", "name: till\ngithub: acme/till\nsummary: Takes money.\nconnections:\n  - id: postgres:app.asset\n    direction: in\n    what: The names.\n");
  put("work/shop/.git/config", '[remote "origin"]\n\turl = git@github.com:acme/shop.git\n');
  put("work/shop/.code/guardrails.json", '{"never":["open private/**"],"ask":[]}');
  const { threadId } = await s.work.chats.start(s.chat("before"));
  const before = await s.provider.answering("before");
  before.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the answer");

  s.team.settings.update({ teamRepo: team, workingFolder: join(s.dir, "work") });
  const skills = s.team.skillsFor(s.store.getThread(threadId)!);
  const opts = { ...before.opts, skills };
  assert.notEqual(sessionKey(opts), sessionKey(before.opts), "a new process");
  assert.match(skills.instructions, /Use plain words[\s\S]*index\.md lists all repos/, "an open chat gets it with its next message");
  assert.doesNotMatch(skills.instructions, /Round down|Shop only|z7:sell|Sells things|there is no code/);
  assert.ok(skills.plugin !== null);
  assert.deepEqual([skills.map, skills.fetches, skills.worksIn, skills.notes], [true, true, false, false]);
  assert.deepEqual(skills.agent!.helpers.map((h) => h.name), ["planner", "debugger", "reviewer", "investigator", "specialist", "helper"], "one helper for all repos, not one for each");
  assert.doesNotMatch(skills.agent!.helpers.at(-1)!.prompt, /START-PAGE/);
  for (const f of [team, join(s.dir, "work/shop"), join(s.dir, "work/till")]) assert.ok(skills.readFolders.includes(f), f);
  assert.ok(!skills.readFolders.includes(join(s.dir, "work")));

  const said = await connectionsTool(s.team.repoMap, s.team.folderOf).run({ uses: "asset" });
  assert.match(String(said), /shop \(code: .*work\/shop; pages: .*repos\/shop, from 2026-11-17\)[\s\S]*till \(code: not on this computer[^)]*\(ToolSearch finds it\); pages: .*repos\/till\)/);

  const items = s.team.given(threadId).items.map((i) => `${i.kind}: ${i.title}`);
  assert.deepEqual(items, ["rule: Words", "skill: Release", "agent: Planner", "agent: Debugger", "agent: Reviewer", "agent: Investigator", "agent: Specialist", "agent: Explorer", "repo: shop", "repo: till", "page: Start page of the skills repo"]);
  const call = { cwd: opts.cwd, helper: "helper", callId: "1", tool: "Read" };
  assert.equal((await s.team.check(opts, { ...call, input: { file_path: join(s.dir, "work/shop/a.ts") } })).decision, "allow");
  assert.equal((await s.team.check(opts, { ...call, input: { file_path: join(s.dir, "work/shop/private/a.ts") } })).decision, "block", "the guardrails of the repo it looks in");
});

test("without a repo the mode and the agent that were picked count, and nobody can change files", async (t) => {
  const s = setup(t);
  const { threadId } = await s.work.chats.start(s.chat("Think", { mode: "brainstorm", agent: "coder" }));
  const first = await s.provider.answering("Think");
  const { agent, instructions } = first.opts.skills!;
  assert.deepEqual([agent!.name, agent!.uses, agent!.helpers.map((h) => h.name)], ["coder", ["read"], ["planner", "debugger", "reviewer", "investigator", "specialist", "helper"]]);
  assert.match(instructions, /^# Agent: Coder\n[\s\S]*You change code, from a plan or a task[\s\S]*# Mode: Brainstorm\n[\s\S]*# Where you work: no repo/);
  assert.equal((await s.team.check(first.opts, { cwd: first.opts.cwd, helper: null, callId: "1", tool: "Write", input: { file_path: join(first.opts.cwd, "a.txt"), content: "x" } })).decision, "block");
  first.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the first answer");

  // Picked in the middle of the chat: both are told, and what was before is over.
  s.work.chats.set(threadId, "auto", "lead");
  await s.runs.dispatch({ commandId: "auto", threadId, text: "Change it" });
  const auto = await s.provider.answering("Change it");
  assert.deepEqual(s.store.getSnapshot(threadId)!.runs.map((r) => r.mode), ["brainstorm", "auto"]);
  assert.match(s.team.skillsFor(s.store.getThread(threadId)!).instructions, /^# Agent: Team\n[^]*# Mode: Auto\n/);
  assert.match(auto.current!.text, /switched this chat from the agent Coder to Team[^]*from Brainstorm to Auto[^]*Change it/);
  auto.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the second answer");

  // The same in the repo.
  const repo = join(s.dir, "shop");
  await git(s.dir, ["init", "-b", "main", repo]);
  await git(repo, ["-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "--allow-empty", "-m", "first"]);
  s.work.chats.set(threadId, "debug", "coder");
  await s.work.chats.connect(threadId, s.store.createProject({ title: "shop", rootPath: repo }).id, { here: true });
  const there = s.store.getThread(threadId)!;
  assert.deepEqual([there.mode, there.agentType, there.interactionMode], ["debug", "coder", "default"]);
  await s.runs.dispatch({ commandId: "debug", threadId, text: "It is broken" });
  const debug = await s.provider.answering("It is broken");
  assert.match(debug.current!.text, /<mode>[\s\S]*It is broken/);
  debug.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the answer in the repo");
  await assert.rejects(s.work.chats.start(s.chat("gone", { agent: "nobody" })), /Pick another one/);
});

test("without a repo long rules are only named; and with everything allowed it may work here, unless its way only looks", async (t) => {
  const s = setup(t);
  putIn(s.dir)("data/rules/code.md", `---\nread: always\n---\nLONG-RULE ${"about code. ".repeat(200)}`);
  putIn(s.dir)("data/rules/words.md", "---\nread: always\n---\nUse plain words.");
  const { threadId } = await s.work.chats.start(s.chat("Hi"));
  const first = await s.provider.answering("Hi");
  const { agent, instructions, readFolders } = first.opts.skills!;
  assert.doesNotMatch(instructions, /LONG-RULE|# Checklist/);
  assert.match(instructions, /Use plain words[^]*only|for work on code[^]*code\.md/);
  assert.match(instructions, /You can't change files/);
  assert.ok(readFolders.some((f) => f.endsWith("data/rules")), "it may open them");
  assert.ok(!agent!.uses.includes("change"));
  assert.equal(first.opts.interactionMode, "plan");
  first.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the first answer");

  s.team.settings.update({ allowAll: true });
  await s.runs.dispatch({ commandId: "two", threadId, text: "Make a file" });
  const open = await s.provider.answering("Make a file");
  assert.equal(open.opts.interactionMode, "default");
  assert.ok(["change", "commands"].every((u) => open.opts.skills!.agent!.uses.includes(u as "change")));
  assert.doesNotMatch(open.opts.skills!.instructions, /can't change files|may not change files/);
  assert.doesNotMatch(open.opts.skills!.instructions, /You work in the user's own folder/);
  assert.equal((await s.team.check(open.opts, { cwd: open.opts.cwd, helper: null, callId: "1", tool: "Write", input: { file_path: join(s.dir, "a.txt"), content: "x" } })).decision, "allow");
  open.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the second answer");

  s.work.chats.set(threadId, "brainstorm", "lead");
  await s.runs.dispatch({ commandId: "three", threadId, text: "Think" });
  const looks = await s.provider.answering("Think");
  assert.equal(looks.opts.interactionMode, "plan");
  assert.match(looks.opts.skills!.instructions, /can't change files/);
  looks.complete("ok");
  await until(() => s.store.getThread(threadId)!.runState === "finished", "the third answer");
});
