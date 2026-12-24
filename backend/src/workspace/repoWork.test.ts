import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { autoHome, REPO } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { agentRefusal } from "../skills/forClaude.ts";
import { GET_REPO } from "../rules/mapTool.ts";
import { Kept } from "../auto/kept.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { asksFirst, RepoWork, WORK_IN } from "./repoWork.ts";

const yml = (name: string, github = `github: acme/${name}\n`) => `name: ${name}\n${github}summary: The ${name}.\nconnections:\n  - id: kinesis:orders-{env}\n    direction: both\n    what: Orders.\n`;

async function setup(t: TestContext, byItself = false) {
  const h = await autoHome(t, { byItself });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(h.dir, path)), { recursive: true });
    writeFileSync(join(h.dir, path), text);
  };
  put("rules/repos/web-shop/repo.yml", yml("web-shop"));
  put("rules/repos/web-api/repo.yml", yml("web-api"));
  put("rules/repos/no-address/repo.yml", yml("no-address", ""));
  h.team.settings.update({ teamRepo: join(h.dir, "rules"), agentsAtOnce: 5 });
  const api = h.clone(h.onHub(REPO.owner, "web-api", { "README.md": "api\n", "CLAUDE.md": "API-CLAUDE\n", ".claude/rules/names.md": "API-RULE\n" }), "web-api");
  const make = () => {
    const w = new RepoWork({ db: h.db, store: h.store, bus: h.bus, chats: h.work.chats, elsewhere: h.work.elsewhere, branches: h.work.branches, branchOf: (id) => h.work.branches.follow(id), repoMap: h.team.repoMap, runs: () => h.runs });
    t.after(() => w.stop());
    return w;
  };
  const work = make();
  work.start();
  const { threadId } = await h.work.chats.start({ commandId: randomUUID(), projectId: h.project.id, mode: "auto", agent: null, from: { new: "add-colour" }, text: "main job", attachments: [] });
  const main = await h.provider.answering("main job");
  const give = (repo: string, task: string, more: Record<string, string> = {}, from = threadId) => work.tool(from).run({ repo, task, ...more });
  const there = () => h.store.listThreads({ projectId: api.project.id });
  const messages = (id: string) => h.store.getSnapshot(id, { window: false })!.items.filter((i) => i.type === "user_message").map((i) => i.text!);
  return { ...h, home: h.work, api, make, work, threadId, main, give, there, messages };
}

test("a connected repo gets its part as a chat of its own, on the same branch name, and its result comes back once", async (t) => {
  const h = await setup(t);
  const skills = h.team.skillsFor(h.store.getThread(h.threadId)!);
  assert.equal(skills.worksIn, true);
  assert.match(skills.instructions, /same data as this repo: no-address, web-api\.[^]*# Work in other repos[^]*mcp__user__work_in/);
  assert.equal(agentRefusal(skills.agent, { tool: WORK_IN, input: {}, helper: null }), null);
  assert.equal(agentRefusal(skills.agent, { tool: WORK_IN, input: {}, helper: "coder" }), null, "a helper may too");

  assert.match(String(await h.give("Web-API", "Send the colour too")), /^Started in web-api/);
  const [chat] = h.there();
  assert.equal(chat!.branch, "add-colour");
  assert.equal(chat!.agentType, "lead");
  const part = await h.provider.answering(h.messages(chat!.id)[0]!);
  assert.match(h.messages(chat!.id)[0]!, /^Send the colour too\n\nThis is the part for web-api/);
  const partSkills = h.team.skillsFor(h.store.getThread(chat!.id)!);
  assert.equal(partSkills.worksIn, true, "a part may have work done elsewhere too");

  h.main.complete("I did my side");
  part.complete("Colour is sent as `colour`, a string");
  await until(() => h.messages(h.threadId).length === 2, "the result comes back", 5000);
  assert.match(h.messages(h.threadId)[1]!, /part in web-api is done\. Its branch there is add-colour\.[\s\S]*Colour is sent as `colour`/);

  // The same repo again: the same chat goes on.
  await h.give("web-api", "Also the size");
  assert.equal(h.there().length, 1);
  await until(() => h.messages(chat!.id).length === 2, "the second part", 5000);
  h.make().start();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(h.messages(h.threadId).length, 2, "nothing is told twice, also after a restart");
});

test("a branch of that name there is somebody's own work; a stopped part is told; a repo nobody knows is refused", async (t) => {
  const h = await setup(t);
  runGit(h.api.path, "branch", "add-colour");
  await h.give("web-api", "Send the colour too");
  const [chat] = h.there();
  assert.notEqual(chat!.branch, "add-colour");
  await h.provider.answering(h.messages(chat!.id)[0]!);
  await h.runs.stop(chat!.id);
  h.main.complete("done here");
  await until(() => h.messages(h.threadId).length === 2, "it is told", 5000);
  assert.match(h.messages(h.threadId)[1]!, /not done: the user stopped it.*Don't start it again/);
  await assert.rejects(h.give("telegram", "x"), /No repo called "telegram"/);
});

test("what ended while the app was closed is told at the next start", async (t) => {
  const h = await setup(t);
  await h.give("web-api", "Send the colour too");
  const [chat] = h.there();
  const part = await h.provider.answering(h.messages(chat!.id)[0]!);
  h.work.stop();
  h.main.complete("done here");
  part.complete("Done there");
  await until(() => h.store.getSnapshot(chat!.id, { window: false })!.runs.every((r) => r.status === "completed"), "it ended", 5000);
  assert.equal(h.messages(h.threadId).length, 1);
  h.make().start();
  await until(() => h.messages(h.threadId).length === 2, "it is told", 5000);
});

const words = (h: Awaited<ReturnType<typeof setup>>, input: Record<string, unknown>, tool = WORK_IN, threadId = h.threadId) => asksFirst({ tool, input }, { repoWork: h.work, elsewhere: h.home.elsewhere, map: h.team.repoMap, threadId })?.words ?? null;

const notices = (h: Awaited<ReturnType<typeof setup>>) => h.store.getSnapshot(h.threadId, { window: false })!.items.filter((i) => i.type === "notice").map((i) => i.text!);
const running = async (h: Awaited<ReturnType<typeof setup>>, id: string, nth = 0) => {
  await until(() => h.messages(id).length > nth, "its message", 5000);
  return h.provider.answering(h.messages(id)[nth]!);
};
const partIn = (h: Awaited<ReturnType<typeof setup>>, repo: string) => h.store.partsOf(h.threadId).map((id) => h.store.getThread(id)!).find((x) => h.store.getProject(x.projectId)!.title === repo)!;

test("every repo of the user without a question, also one nobody named; its line in the chat; the user's own folder stays", async (t) => {
  const h = await setup(t);
  const other = h.clone(h.onHub("acme", "billing", { "a.md": "a\n" }), "billing");
  await h.home.repos.list();
  for (const input of [{ repo: "web-api" }, { repo: "billing" }, { repo: "billing", branch: "old-work" }]) assert.equal(words(h, { ...input, task: "x" }), null);
  // Nobody watches a chat that an automation began: there it is asked as before.
  h.db.prepare("UPDATE runs SET source = 'automation' WHERE thread_id = ?").run(h.threadId);
  assert.equal(words(h, { repo: "web-api", task: "x" }), null, "a connected one");
  assert.equal(words(h, { repo: "billing", task: "x" }), "work in billing");
  const skills = h.team.skillsFor(h.store.getThread(h.threadId)!);
  assert.equal(skills.worksIn, true);
  assert.match(agentRefusal(skills.agent, { tool: WORK_IN, input: {}, helper: "coder" })!, /only the main agent/);
  h.db.prepare("UPDATE runs SET source = 'user' WHERE thread_id = ?").run(h.threadId);

  const before = [runGit(other.path, "status", "--porcelain"), runGit(other.path, "rev-parse", "HEAD"), runGit(other.path, "branch", "--show-current")];
  assert.match(String(await h.give("billing", "Send it", { merge: "first", why: "web-shop calls it" })), /^Started in billing\. The user sees it in the chat/);
  assert.deepEqual(notices(h), ["Work started in billing, in a copy of its own."]);
  const part = partIn(h, "billing");
  assert.equal(part.partOf, h.threadId);
  await until(() => (h.store.getThread(part.id)!.worktreeState as string) === "ready", "its copy", 5000);
  assert.notEqual(h.store.getThread(part.id)!.worktreePath, other.path);
  assert.deepEqual([runGit(other.path, "status", "--porcelain"), runGit(other.path, "rev-parse", "HEAD"), runGit(other.path, "branch", "--show-current")], before, "the user's own folder is as it was");
  const line = h.helpers.overview(h.threadId).parts[0]!;
  assert.deepEqual([line.repo, line.branch, line.order], ["billing", "add-colour", { first: "part", why: "web-shop calls it" }]);
  await h.give("web-shop", "x", { branch: "side" });
  assert.equal(h.store.getThread(h.store.partsOf(h.threadId)[1]!)!.branch, "side");
});

test("a repo that is only on GitHub is fetched; the main chat works in the user's own folder and nothing changes there", async (t) => {
  const h = await setup(t);
  h.change((w) => w.accounts[0]!.repos!.push({ owner: "acme", name: "mailer" }));
  h.onHub("acme", "mailer", { "m.md": "m\n" });
  await h.home.github.refresh();
  assert.equal(h.home.elsewhere.find("mailer").root, null);
  const { threadId: own } = await h.home.chats.start({ commandId: randomUUID(), projectId: h.project.id, mode: "auto", agent: null, from: { here: true }, text: "in my folder", attachments: [] });
  await h.provider.answering("in my folder");
  const state = () => [h.path, h.api.path].map((p) => [runGit(p, "status", "--porcelain"), runGit(p, "rev-parse", "HEAD"), runGit(p, "branch", "--show-current")]);
  const before = state();
  assert.deepEqual([words(h, { repo: "mailer", task: "x" }, WORK_IN, own), words(h, { repo: "mailer" }, GET_REPO, own)], [null, null], "no question for a repo of theirs");
  await Promise.all([h.give("mailer", "a", {}, own), h.give("web-api", "b", {}, own)]);
  const parts = h.store.partsOf(own).map((id) => h.store.getThread(id)!);
  await until(() => parts.every((p) => (h.store.getThread(p.id)!.worktreeState as string) === "ready"), "both copies", 10000);
  const at = parts.map((p) => h.store.getThread(p.id)!);
  assert.equal(new Set(at.map((p) => p.worktreePath)).size, 2);
  for (const p of at) assert.ok(p.branch !== null && p.branch !== "main" && p.workspaceKind === "new");
  assert.equal(h.home.elsewhere.find("mailer").root !== null, true, "it is here now");
  assert.deepEqual(state(), before);
});

test("a part asks for a repo: one more part of the same chat, whose main agent gets the result; asked twice at once it is one", async (t) => {
  const h = await setup(t);
  h.clone(h.onHub("acme", "billing", { "a.md": "a\n" }), "billing");
  await h.home.repos.list();
  await h.give("web-api", "Send the colour");
  const api = partIn(h, "web-api");
  const there = await running(h, api.id);
  assert.equal(words(h, { repo: "billing", task: "x" }, WORK_IN, api.id), null);
  h.main.busy = true;
  await Promise.all([h.give("billing", "Take the colour", {}, api.id), h.give("billing", "Take the size")]);
  assert.equal(h.store.partsOf(h.threadId).length, 2, "one agent in billing, whoever asked");
  const billing = partIn(h, "billing");
  assert.equal(billing.partOf, h.threadId, "no part of a part");
  assert.match(h.messages(billing.id)[0]!, /led from a chat in web-shop\. The agent in web-api asked for it/);
  assert.match(h.main.added.at(-1)!.text, /The agent in web-api asked for work in billing/, "the main agent hears of it at once");
  assert.ok(notices(h).includes("The agent in web-api had work started in billing, in a copy of its own."));
  const first = await running(h, billing.id);
  h.main.busy = false;
  h.main.complete("ok");
  first.complete("Billing takes the colour");
  await until(() => h.messages(h.threadId).length === 2, "the main agent is told", 5000);
  assert.match(h.messages(h.threadId)[1]!, /The part in billing is done\.[^]*The agent in web-api asked for it[^]*Billing takes the colour/);
  assert.equal(h.messages(api.id).length, 1, "the part itself is not woken");
  there.complete("done");
});

test("two that give each other work come to an end; a chat that only looks starts nothing", async (t) => {
  const h = await setup(t);
  h.clone(h.onHub("acme", "billing", { "a.md": "a\n" }), "billing");
  await h.home.repos.list();
  await h.give("web-api", "a");
  const api = partIn(h, "web-api");
  await assert.rejects(h.give("web-shop", "back to you", {}, api.id), /main agent of this chat works in web-shop itself/, "back to the one it came from");
  await assert.rejects(h.give("web-shop", "back to you", { branch: "add-colour" }, api.id), /works in web-shop itself/);
  await h.give("billing", "b", {}, api.id);
  const billing = partIn(h, "billing");
  await h.give("web-api", "c", {}, billing.id);
  await assert.rejects(h.give("billing", "d", {}, api.id), /goes no further/);
  // The main agent can't go on without an end either.
  let n = 3;
  await assert.rejects(async () => {
    for (; n < 40; n++) await h.give("billing", `more ${n}`);
  }, /20 times since the user last wrote/);
  assert.equal(n, 20);
  await h.runs.dispatch({ commandId: "go-on", threadId: h.threadId, text: "Go on" });
  await h.give("billing", "after the user wrote");
  h.db.prepare("UPDATE threads SET interaction_mode = 'plan' WHERE id = ?").run(h.threadId);
  for (const from of [h.threadId, api.id]) await assert.rejects(h.give("billing", "x", {}, from), /only looks now/);
});

test("five at the same time; the sixth waits in line, also over a restart, and starts when one is done", async (t) => {
  const h = await setup(t);
  h.team.settings.update({ agentsAtOnce: 10 });
  const names = ["r1", "r2", "r3", "r4", "r5"];
  for (const name of names) h.clone(h.onHub("acme", name, { "a.md": "a\n" }), name);
  await h.home.repos.list();
  for (const name of names) await h.give(name, `in ${name}`);
  const said = String(await h.give("web-api", "the sixth"));
  assert.match(said, /^Started in web-api\. It waits in line/);
  assert.match(notices(h).at(-1)!, /It waits in line: 5 others/);
  const last = partIn(h, "web-api");
  await new Promise((r) => setTimeout(r, 200));
  h.runs.startWaiting();
  assert.deepEqual([h.store.getThread(last.id)!.runState, h.helpers.overview(h.threadId).parts.at(-1)!.runState], ["queued", "queued"]);
  (await running(h, partIn(h, "r2").id)).complete("done");
  await running(h, last.id);
  assert.equal(h.store.getThread(last.id)!.runState, "running");
});

test("refused in plain words: the main branch, its own branch, somebody else's fork; no rights is said before the yes", async (t) => {
  const h = await setup(t);
  h.change((w) => w.accounts[0]!.repos!.push({ owner: "stranger", name: "tool", fork: true }, { owner: "acme", name: "ancient", archived: true }, { owner: "acme", name: "readonly", push: false }));
  h.onHub("acme", "readonly");
  await h.home.github.refresh();
  await assert.rejects(h.give("web-api", "x", { branch: "main" }), /Nothing is changed on main itself/);
  await assert.rejects(h.give("web-shop", "x"), /repo you are in.*other `branch`/);
  await assert.rejects(h.give("web-shop", "x", { branch: "add-colour" }), /You are on add-colour yourself/);
  await assert.rejects(h.give("tool", "x"), /fork of somebody else/);
  const why = (repo: string) => asksFirst({ tool: WORK_IN, input: { repo, task: "x" } }, { repoWork: h.work, elsewhere: h.home.elsewhere, map: h.team.repoMap, threadId: h.threadId })!.reason;
  assert.match(why("ancient"), /archived on GitHub\. The change can be prepared on this computer, but not sent there/);
  assert.match(why("readonly"), /only be read with your GitHub accounts\. The change can be prepared/);
  assert.equal(words(h, { repo: "readonly" }, GET_REPO), "get acme/readonly from GitHub", "not one they may change");
  assert.equal(words(h, { repo: "stranger/unknown", task: "x" }), "work in unknown");
  assert.equal(words(h, { repo: "web-api" }, GET_REPO), null, "it is here");
});

test("a branch that another chat is on: the same copy, one after the other", async (t) => {
  const h = await setup(t);
  const { threadId: other } = await h.home.chats.start({ commandId: randomUUID(), projectId: h.api.project.id, mode: "auto", agent: null, from: { new: "orders" }, text: "other job", attachments: [] });
  const busy = await h.provider.answering("other job");
  await h.give("web-api", "Add the total", { branch: "orders" });
  const part = h.store.getThread(h.store.partsOf(h.threadId)[0]!)!;
  assert.equal(part.worktreePath, h.store.getThread(other)!.worktreePath);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(h.store.getThread(part.id)!.runState, "queued", "it waits for its turn");
  busy.complete("ok");
  await h.provider.answering(h.messages(part.id)[0]!);
});

test("stop with its parts: they stop, and nothing starts the chat again; the money is one sum", async (t) => {
  const h = await setup(t);
  await h.give("web-api", "Send the colour too");
  const [chat] = h.there();
  await h.provider.answering(h.messages(chat!.id)[0]!);
  h.db.prepare("UPDATE runs SET cost_usd = 2 WHERE thread_id = ?").run(chat!.id);
  h.db.prepare("UPDATE runs SET cost_usd = 1 WHERE thread_id = ?").run(h.threadId);
  const { limits } = h.team.guard;
  assert.deepEqual([limits.used(h.threadId).dollars, limits.used(chat!.id).dollars], [3, 3]);
  await h.runs.stop(h.threadId);
  await h.work.stopParts(h.threadId);
  await until(() => !["running", "waiting", "queued"].includes(h.store.getThread(chat!.id)!.runState), "the part stopped", 5000);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(h.messages(h.threadId).length, 1);
});

test("Stop on the card about a limit of a part: the chat it belongs to hears that the user stopped it", async (t) => {
  const h = await setup(t, true);
  await h.give("web-api", "x");
  const [chat] = h.there();
  const part = await h.provider.answering(h.messages(chat!.id)[0]!);
  h.db.prepare("UPDATE runs SET started_at = ? WHERE thread_id = ?").run(new Date(Date.now() - 10 * 3_600_000).toISOString(), chat!.id);
  part.askFor("t1", "Bash", { command: "pnpm test" });
  await h.runs.answerApproval(chat!.id, (await h.waits("limit")).key, { choice: "stop" });
  h.main.complete("I did my side");
  await until(() => h.messages(h.threadId).length === 2, "the chat is told", 5000);
  assert.match(h.messages(h.threadId)[1]!, /stopped/);
});

test("two connected repos, one of them only beside the skills repo, and another branch of its own repo: each in a copy of its own", async (t) => {
  const h = await setup(t);
  const bare = h.onHub(REPO.owner, "billing", { "a.md": "a\n" });
  const lies = join(h.dir, "DSF/billing");
  mkdirSync(dirname(lies));
  runGit(h.dir, "clone", "-q", bare, lies);
  runGit(lies, "remote", "set-url", "origin", `https://github.com/${REPO.owner}/billing.git`);
  mkdirSync(join(h.dir, "DSF/rules/repos"), { recursive: true });
  for (const name of ["web-shop", "web-api", "billing"]) {
    mkdirSync(join(h.dir, "DSF/rules/repos", name));
    writeFileSync(join(h.dir, "DSF/rules/repos", name, "repo.yml"), yml(name));
  }
  h.change((w) => w.accounts[0]!.repos!.push({ owner: REPO.owner, name: "billing" }, { owner: REPO.owner, name: "web-api" }));
  await h.home.github.refresh();
  h.team.settings.update({ teamRepo: join(h.dir, "DSF/rules") });
  assert.equal(h.home.elsewhere.find("billing").root, lies);
  for (const repo of ["web-api", "billing"]) assert.equal(words(h, { repo, task: "x" }), null, `${repo} is connected`);
  const before = [runGit(lies, "status", "--porcelain"), runGit(lies, "rev-parse", "HEAD"), runGit(lies, "branch", "--show-current")];
  await h.give("web-api", "x");
  await h.give("billing", "x");
  await h.give("web-shop", "x", { branch: "side" });
  const parts = h.store.partsOf(h.threadId).map((id) => h.store.getThread(id)!);
  await until(() => parts.every((p) => (h.store.getThread(p.id)!.worktreeState as string) === "ready"), "the copies", 8000);
  const at = parts.map((p) => h.store.getThread(p.id)!);
  assert.deepEqual(at.map((p) => p.branch), ["add-colour", "add-colour", "side"]);
  assert.equal(new Set(at.map((p) => p.worktreePath)).size, 3);
  assert.deepEqual([runGit(lies, "status", "--porcelain"), runGit(lies, "rev-parse", "HEAD"), runGit(lies, "branch", "--show-current")], before, "what the user has there is as it was");
  // The chat that leads reads in all of them without a card.
  for (const p of at) assert.equal(h.home.elsewhere.readable(h.threadId, join(p.worktreePath!, "a.md")), true);
});

const change = async (h: Awaited<ReturnType<typeof setup>>, id: string, at: Awaited<ReturnType<typeof h.provider.answering>>) => {
  await h.rounds().took(id, "code");
  h.commit(at, "a.ts", "1\n", "Change");
  const report = (step: string, outcome: string) => h.rounds().tool(id).run({ step, outcome, line: "x", short: "x", title: "T", text: "B" } as Record<string, string>);
  await report("code", "done");
  await report("test", "none");
  await report("review", "clean");
  return report;
};

test("nothing is sent from a part either: said with it, kept over a restart, and lifted only by the user", async (t) => {
  const h = await setup(t, true);
  await h.give("web-api", "Send the colour too", { send: "no" });
  const [chat] = h.there();
  assert.match(h.messages(chat!.id)[0]!, /The user wants nothing sent: only commit/);
  const part = await h.provider.answering(h.messages(chat!.id)[0]!);
  h.restart();
  const report = await change(h, chat!.id, part);
  assert.match(String(await report("pull", "done")), /^Nothing was sent/, "whatever the agent there reports");
  assert.equal((h.now().pulls ?? []).length, 0);
  await assert.rejects(h.give("web-api", "Open the pull request", { send: "ask" }), /has not said otherwise/);

  part.complete("Done, not sent.");
  h.main.complete("ok");
  await new Promise((r) => setTimeout(r, 5));
  await h.runs.dispatch({ commandId: "after-all", threadId: h.threadId, text: "Open the pull requests now" });
  await h.give("web-api", "Open the pull request now", { send: "ask" });
  await until(() => h.messages(chat!.id).length === 2, "it is told", 5000);
  assert.match(String(await report("pull", "done")), /looks at it first/);
  assert.equal((h.now().pulls ?? []).length, 0, "and then the user is asked");
});

test("what the user said in the chat holds for its parts and for parts of those, also when the lead does not pass it on", async (t) => {
  const h = await setup(t, true);
  await h.rounds().took(h.threadId, "code", "no");
  await h.give("web-api", "Send the colour too");
  const [chat] = h.there();
  assert.match(h.messages(chat!.id)[0]!, /The user wants nothing sent/);
  const part = await h.provider.answering(h.messages(chat!.id)[0]!);
  const kept = new Kept(h.db);
  // A part gives no parts away today. If one ever does, it holds there too.
  const deep = h.store.createThread({ projectId: h.api.project.id, model: "m", runtimeMode: "full-access", workspaceKind: "new" });
  h.db.prepare("INSERT INTO repo_work (id, from_thread, to_thread, repo, run_id) VALUES ('d', ?, ?, 'web-api', 'r')").run(chat!.id, deep.id);
  assert.deepEqual([kept.of(chat!.id), kept.of(deep.id)], ["no", "no"]);
  // Another message to the lead is no yes for the part.
  await h.runs.dispatch({ commandId: "more", threadId: h.threadId, text: "Make it blue" });
  assert.deepEqual([kept.of(chat!.id), kept.of(deep.id)], ["no", "no"]);
  h.db.prepare("UPDATE repo_work SET told_at = 'x' WHERE id = 'd'").run();
  const report = await change(h, chat!.id, part);
  assert.match(String(await report("pull", "done")), /^Nothing was sent/);
  assert.equal((h.now().pulls ?? []).length, 0);
});

test("the lead wrote it only in the task: the user is asked before the part is sent", async (t) => {
  const h = await setup(t, true);
  await h.give("web-api", "Send the colour too. Do not open a pull request.");
  const [chat] = h.there();
  const part = await h.provider.answering(h.messages(chat!.id)[0]!);
  const report = await change(h, chat!.id, part);
  assert.match(String(await report("pull", "done")), /looks at it first/);
});

test("a part gets what its own repo has for Claude Code", async (t) => {
  const h = await setup(t);
  await h.give("web-api", "x");
  const [chat] = h.there();
  await until(() => (h.store.getThread(chat!.id)!.worktreeState as string) === "ready", "its copy", 5000);
  const told = h.team.skillsFor(h.store.getThread(chat!.id)!);
  for (const text of [told.instructions, told.agent!.helpers.find((x) => x.name === "coder")!.prompt, told.agent!.helpers.find((x) => x.name === "reviewer")!.prompt]) assert.match(text, /API-CLAUDE[^]*API-RULE/);
  assert.doesNotMatch(h.team.skillsFor(h.store.getThread(h.threadId)!).instructions, /API-RULE/);
});

test("a chat without a repo has work done in several repos too, and stays one that changes nothing itself", async (t) => {
  const { work, store, team, provider, api, home, messages } = await setup(t);
  const { threadId } = await home.chats.start({ commandId: randomUUID(), projectId: WITHOUT_REPO, mode: "auto", agent: null, from: { new: null }, text: "plain job", attachments: [] });
  const plain = await provider.answering("plain job");
  const skills = team.skillsFor(store.getThread(threadId)!);
  assert.equal(skills.worksIn, true);
  assert.match(skills.instructions, /# Work in other repos/);
  const call = { tool: WORK_IN, input: { repo: "web-api", task: "Rename it" } };
  assert.equal(agentRefusal(skills.agent, { ...call, cwd: "/", helper: null, callId: "1" } as never), null);
  assert.equal(work.asksFirst(threadId, call.input), null, "nobody is asked");
  assert.match(await work.tool(threadId).run(call.input) as string, /^Started in web-api/);
  const [part] = store.partsOf(threadId).map((id) => store.getThread(id)!);
  assert.deepEqual([part!.projectId, part!.partOf], [api.project.id, threadId]);
  await provider.answering(messages(part!.id)[0]!);
  assert.notEqual(store.getThread(part!.id)!.branch, null, "on a branch of its own, named after the work");
  assert.match(messages(part!.id)[0]!, /led from a chat without a repo\. Do only this part\. You are/);
  assert.equal((await team.check({ ...plain.opts, skills }, { cwd: plain.opts.cwd, helper: null, callId: "2", tool: "Write", input: { file_path: "a.txt", content: "x" } })).decision, "block");
});
