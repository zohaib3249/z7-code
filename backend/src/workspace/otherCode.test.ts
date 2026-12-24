import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ToolCall } from "../providers/types.ts";
import { CONNECTIONS, connectionsTool, GET_REPO, getRepoTool } from "../rules/mapTool.ts";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import { ask } from "../test/fakeClaude.ts";
import { type ApiBlock, type ApiRequest, wordsOf } from "../test/fakeClaudeApi.ts";
import { realClaude } from "../test/realClaude.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import { PLAN } from "../tools/planTool.ts";
import { OtherCode } from "./otherCode.ts";
import { WORK_IN } from "./repoWork.ts";

const yml = (name: string, files = "") => `name: ${name}\ngithub: acme/${name}\nsummary: The ${name}.\nconnections:\n  - id: kinesis:orders-{env}\n    direction: both\n    what: Orders.\n${files}`;

/** A chat in web; api and till use the same stream and are only on GitHub. */
async function setup(t: TestContext) {
  const s = fakeGitHub(t, { accounts: [{ login: "me", active: true, repos: [{ owner: "acme", name: "web" }, { owner: "acme", name: "api" }, { owner: "acme", name: "till" }] }] });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(s.dir, path)), { recursive: true });
    writeFileSync(join(s.dir, path), text);
  };
  put("skills/team/repos/web/repo.yml", yml("web", "    evidence: ['src/orders.ts:1']\n"));
  for (const name of ["api", "till"]) put(`skills/team/repos/${name}/repo.yml`, yml(name));
  const web = s.clone(s.onHub("acme", "web", { "src/orders.ts": "x\n", "src/page.ts": "x\n" }), "web");
  const api = s.onHub("acme", "api", { "src/a.ts": "a\n" });
  s.team.settings.update({ teamRepo: join(s.dir, "skills/team"), workingFolder: s.working });
  await s.work.github.refresh();
  const thread = s.store.createThread({ projectId: web.project.id, model: "m", runtimeMode: "full-access", workspaceKind: "existing", worktreePath: web.path });
  let last: string | null = null;
  const run = (text: string) => {
    if (last !== null) s.store.setRunStatus(last, "completed");
    last = s.store.sendMessage({ commandId: text, threadId: thread.id, text, status: "queued" }).run.id;
    s.store.setRunStatus(last!, "running");
  };
  const brought: string[] = [];
  const code = new OtherCode({ store: s.store, elsewhere: s.work.elsewhere, map: s.team.repoMap, folderOf: s.team.folderOf, bring: (github, step) => (brought.push(github), s.work.getRepo(github, step)) });
  const { agent } = s.team.skillsFor(thread);
  const call = (tool: string, input: Record<string, unknown>, helper: string | null = null): Promise<{ decision: string; reason?: string; note?: string }> => code.check(thread.id, agent, { tool, input, cwd: web.path, helper, callId: "1" } as ToolCall, () => ({ decision: "allow" }));
  const uses = (words: string) => connectionsTool(s.team.repoMap, s.team.folderOf, { elsewhere: s.work.elsewhere, threadId: thread.id, named: (repos) => code.named(thread.id, repos) }).run({ uses: words }) as Promise<string>;
  const notices = () => s.store.getSnapshot(thread.id, { window: false })!.items.filter((i) => i.type === "notice").map((i) => i.text!);
  return { ...s, put, web, api, thread, run, code, brought, call, uses, notices, agent };
}

test("the code of a connected repo is here before its helper starts; the helper, the main agent and the user are told", async (t) => {
  const s = await setup(t);
  s.run("why");
  assert.equal(s.team.folderOf("api"), null);
  const { decision, note } = await s.call("Agent", { subagent_type: "api-guide", prompt: "x" });
  const root = join(s.working, "api");
  assert.deepEqual([decision, s.brought, existsSync(join(root, "src/a.ts"))], ["allow", ["acme/api"], true]);
  assert.match(note!, new RegExp(`The code of api is in ${root}, fetched just now; its helper knows that\\. It is on the branch main, last commit \\d{4}-\\d\\d-\\d\\d`));
  assert.match(s.code.told(s.thread.id, "api-guide")!, new RegExp(`is in ${root}\\. It is on the branch main.*Only read there`));
  assert.equal(s.code.told(s.thread.id, "planner"), null);
  assert.deepEqual(s.notices(), ["Got the code of api from GitHub."], "one line, which was the progress before");
  assert.equal(s.work.elsewhere.readable(s.thread.id, join(root, "src/a.ts")), true, "in the same answer");
  await s.call("Agent", { subagent_type: "api-guide", prompt: "again" });
  assert.equal(s.brought.length, 1);
  await s.call("Agent", { subagent_type: "planner", prompt: "x" });
  assert.equal(s.brought.length, 1, "nothing for a helper of this repo");
});

test("a repo that can't be fetched: everybody hears why, and the helper still starts with its pages", async (t) => {
  const s = await setup(t);
  s.run("why");
  const { decision, note } = await s.call("Agent", { subagent_type: "till-guide", prompt: "x" });
  assert.equal(decision, "allow");
  assert.match(note!, /The code of till could not be fetched: .*Say in your answer to the user that the code of till was not checked, and why/);
  assert.match(s.code.told(s.thread.id, "till-guide")!, /not on this computer and could not be fetched: .*Work from its pages/);
  assert.match(s.notices().at(-1)!, /^The code of till could not be fetched\. \S/);
  assert.doesNotMatch(s.notices().at(-1)!, /Work from its pages|OwnToolError/);
});

test("a folder of last year: the helper is told its branch, how old it is, and how to read what is on GitHub now", async (t) => {
  const s = await setup(t);
  s.run("why");
  // Beside the skills repo, under another name, and not in the list.
  const old = join(s.dir, "skills/api-old");
  runGit(s.dir, "clone", "-q", s.api, old);
  runGit(old, "remote", "set-url", "origin", "https://github.com/acme/api.git");
  runGit(old, "checkout", "-q", "-b", "prices");
  s.pushTo(s.api, "main", { "src/new.ts": "NEW\n" });
  const files = runGit(old, "rev-parse", "HEAD");
  const { note } = await s.call("Agent", { subagent_type: "api-guide", prompt: "x" });
  assert.deepEqual(s.brought, []);
  assert.match(note!, /on the branch prices, last commit \S+: 1 commits behind origin\/main \(last commit \S+, asked GitHub just now\).*So its files are not how the repo is now\. Read that with `git -C \S+api-old show origin\/main:<file>`/);
  assert.equal(runGit(old, "show", "origin/main:src/new.ts"), "NEW\n");
  assert.deepEqual([runGit(old, "rev-parse", "HEAD"), runGit(old, "branch", "--show-current").trim(), runGit(old, "status", "--porcelain")], [files, "prices", ""], "the user's files are as they were");
  assert.match(await s.uses("orders"), /api: It is on the branch prices/);
});

test("repos that use the same are looked at or named: said once before the work, once before the end, never in a loop", async (t) => {
  const s = await setup(t);
  s.run("change it");
  assert.equal((await s.call("Edit", { file_path: join(s.web.path, "src/page.ts"), old_string: "x", new_string: "y" })).decision, "allow", "nothing shared");
  assert.match(await s.uses("orders"), /3 repos use it/);
  const plan = await s.call(PLAN, { plan: "x" });
  assert.equal(plan.decision, "block");
  assert.match(plan.reason!, /- api: not on this computer; its helper gets it[^]*- till: [^]*not stopped a second time/);
  assert.doesNotMatch(plan.reason!, /- web:/, "its own repo");
  assert.equal((await s.call(PLAN, { plan: "x" })).decision, "allow");
  assert.equal(s.code.ending(s.thread.id, "Done."), null, "it was told in this answer already");

  s.run("and now?");
  await s.uses("orders");
  assert.match(s.code.ending(s.thread.id, "api still works.")!, /- till: /);
  assert.doesNotMatch(s.code.ending(s.thread.id, "api still works.") ?? "", /- /, "once");
  await s.uses("orders");
  assert.equal(s.code.ending(s.thread.id, "api still works. till: not checked, its code can't be fetched."), null, "named with the reason");
});

test("started helpers, reading there and a part there count as looked at; listing a folder does not", async (t) => {
  const s = await setup(t);
  s.run("change it");
  await s.uses("orders");
  await s.call("Agent", { subagent_type: "api-guide", prompt: "x" });
  await s.call("Bash", { command: `ls ${join(s.working, "api")}` }, "api-guide");
  assert.match(s.code.ending(s.thread.id, "Done.")!, /- api: \S*work\/api[^]*- till: /, "a helper that only listed the folder looked at no code");

  await s.uses("orders");
  await s.call("Grep", { pattern: "a", path: join(s.working, "api/src") }, "api-guide");
  await s.call(WORK_IN, { repo: "till", task: "x" });
  await s.call(WORK_IN, { repo: "till", task: "x" });
  assert.equal(s.code.ending(s.thread.id, "Done."), null);
});

test("a change of a file in which something shared is used counts, also when nobody asked who uses it", async (t) => {
  const s = await setup(t);
  s.run("change it");
  await s.call("Edit", { file_path: join(s.web.path, "src/orders.ts"), old_string: "x", new_string: "y" });
  assert.match(s.code.ending(s.thread.id, "Done.")!, /- api: [^]*- till: /);
});

test("some files come in one go, one line says so, and what is there is not asked for again", async (t) => {
  const s = await setup(t);
  s.run("look");
  runGit(s.api, "config", "uploadpack.allowAnySHA1InWant", "true");
  s.pushTo(s.api, "main", Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`notebooks/${i}.sql`, `select ${i}\n`])));
  const log = join(s.dir, "trace");
  process.env.GIT_TRACE = log;
  t.after(() => delete process.env.GIT_TRACE);
  const { elsewhere } = s.work;
  const get = (...files: string[]) => s.code.files(s.thread.id, { name: "api" }, () => elsewhere.someFiles(elsewhere.find("api"), s.thread.id, files));
  const got = await get("notebooks");
  assert.equal(got.files.length, 30);
  const asked = () => readFileSync(log, "utf8").split("\n").filter((l) => /built-in: git fetch/.test(l)).length;
  const first = asked();
  assert.ok(first <= 2, `${first} times`);
  assert.deepEqual(s.notices(), ["Got 30 files of api from GitHub."]);
  // Cut off half way, or asked again: only what is missing.
  renameSync(join(got.folder, "notebooks/3.sql"), join(s.dir, "gone.sql"));
  const both = await Promise.all([get("notebooks"), get("notebooks")]);
  assert.deepEqual(both.map((b) => b.files.length), [30, 30]);
  assert.ok(existsSync(join(got.folder, "notebooks/3.sql")));
  await assert.rejects(elsewhere.someFiles(elsewhere.find("till"), s.thread.id, ["x"], 1), /took too long/);
});

// The real Claude Code program with a stand-in for the service behind it. Nothing here calls Claude.
test("in Claude Code itself: a helper finds get_repo and gets a repo, is told its folder, and the end is held once", { timeout: 90_000 }, async (t) => {
  const claude = realClaude(t);
  const s = await setup(t);
  s.onHub("acme", "till", { "src/t.ts": "till\n" });
  s.run("Who uses orders?");
  const lead: ApiBlock[] = [{ tool: CONNECTIONS, input: { uses: "orders" } }, { tool: "Agent", input: { subagent_type: "api-guide", description: "Look", prompt: "Who reads it?" } }, { text: "The guide looks." }, { text: "It is used." }, { text: "till: not checked, nobody asked for it." }];
  const guide: ApiBlock[] = [{ tool: "ToolSearch", input: { query: `select:${GET_REPO}`, max_results: 5 } }, { tool: GET_REPO, input: { repo: "till" } }, { text: "HELPER-DONE" }];
  const isGuide = (r: ApiRequest) => wordsOf(r.system).includes('You are "Guide');
  const isLead = (r: ApiRequest) => wordsOf(r.system).includes(`You are "${s.agent!.title}"`);
  const api = await claude.api((r) => [(isGuide(r) ? guide.shift() : isLead(r) ? lead.shift() : null) ?? { text: "ok" }]);
  const home = join(s.dir, "home");
  const { elsewhere } = s.work;
  const provider = new ClaudeProvider({
    env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    check: (opts, call) => s.code.check(s.thread.id, opts.skills?.agent ?? null, call, () => s.team.check(opts, call)),
    reminder: (id, why, helper) => (why === "helper" ? s.code.told(id, helper) : null),
    // As the app does it: while a helper works, the main agent only pauses.
    ending: (id, text, working) => (working ? null : s.code.ending(id, text)),
    tools: createToolbox(s.team.tools, s.team.jira, undefined, undefined, (threadId) => [connectionsTool(s.team.repoMap, s.team.folderOf, { elsewhere, threadId, named: (repos) => s.code.named(threadId, repos) }), getRepoTool((repo) => elsewhere.find(repo), (github) => s.code.bring(threadId, github), () => assert.fail())]),
  });
  const session = await claude.open(provider, { threadId: s.thread.id, nativeSessionId: crypto.randomUUID(), resume: false, cwd: s.web.path, title: "Test", model: { model: "claude-sonnet-4-5", effort: null }, mode: "full-access", interactionMode: "default", repoSettings: false, skills: s.team.skillsFor(s.thread) });
  session.on("event", (e) => e.type === "approval.requested" && session.answer(e.requestId, true));
  const events = await ask(session, "Who uses orders?");
  const of = (is: (r: ApiRequest) => boolean) => api.requests.filter(is);
  const helper = of(isGuide);
  assert.match(wordsOf(helper[0]!.messages), new RegExp(`The code of api is in ${join(s.working, "api")}`));
  assert.match(JSON.stringify(helper[1]!.messages.at(-1)), new RegExp(`tool_reference[^]*${GET_REPO}`), "ToolSearch finds it for a helper");
  assert.match(wordsOf(helper[2]!.messages.at(-1)), new RegExp(`The code of till is in ${join(s.working, "till")}`));
  assert.ok(existsSync(join(s.working, "till/src/t.ts")));
  const last = of(isLead).at(-1)!;
  assert.match(wordsOf(last.messages.at(-1)), /Before you end: [^]*- till: /);
  assert.equal(lead.length, 0, "it went on in the same answer, and ended the next time");
  assert.equal(events.filter((e) => e.type === "turn.done").length, 1);
});
