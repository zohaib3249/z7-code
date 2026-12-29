import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { GET_REPO } from "../rules/mapTool.ts";
import { HelperDesk } from "../runs/helpers.ts";
import { agentRefusal } from "../skills/forClaude.ts";
import { autoHome, REPO } from "../test/autoHome.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { ADD_FOLDER } from "./folders.ts";

async function setup(t: TestContext) {
  const h = await autoHome(t);
  const { store, team, work } = h;
  const api = h.clone(h.onHub(REPO.owner, "web-api", { "README.md": "api\n", ".claude/rules/names.md": "API-RULE\n" }), "web-api");
  team.guard.asksFirst = (id, call) => work.folders.asksFirst(id, call);
  const { threadId } = await work.chats.start({ commandId: randomUUID(), projectId: h.project.id, mode: "auto", agent: null, from: { new: "add-colour" }, text: "main job", attachments: [] });
  const main = await h.provider.answering("main job");
  const add = (folder: string, branch?: string, id = threadId) => work.folders.tool(id).run({ folder, ...(branch === undefined ? {} : { branch }) }) as Promise<string>;
  const list = () => store.partsOf(threadId).map((id) => store.getThread(id)!);
  const asks = (input: Record<string, unknown>, tool = ADD_FOLDER, id = threadId) => work.folders.asksFirst(id, { tool, input });
  const verdict = (path: string, helper: string | null = null) => team.guard.check(threadId, { tool: "Write", input: { file_path: path, content: "x" }, cwd: main.opts.cwd, helper }, null).decision;
  const plain = (name: string) => {
    const at = join(h.dir, name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "notes.md"), "notes\n");
    return at;
  };
  return { ...h, api, threadId, main, add, list, asks, verdict, plain };
}

test("a repo by name gets a folder of its own on the same branch name; the agent and its helpers may write there from then on", async (t) => {
  const h = await setup(t);
  const skills = h.team.skillsFor(h.store.getThread(h.threadId)!);
  assert.equal(skills.worksIn, true);
  assert.match(skills.instructions, /To change another repo or branch: mcp__user__add_folder/);
  for (const helper of [null, "coder"]) assert.equal(agentRefusal(skills.agent, { tool: ADD_FOLDER, input: {}, helper }), null);
  assert.equal(h.asks({ folder: "web-api" }), null, "a repo of the list needs no question");

  const said = await h.add("Web-API");
  const [there] = h.list();
  const folder = there!.worktreePath!;
  assert.match(said, /^web-api is on the list of this chat, on the branch add-colour/);
  assert.ok(said.includes(folder));
  assert.match(said, /API-RULE|names\.md/, "its own rules come along");
  assert.deepEqual([there!.partOf, there!.branch, there!.projectId, h.store.startedBy(there!.id)], [h.threadId, "add-colour", h.api.project.id, null], "no agent of its own");
  assert.ok(existsSync(join(folder, "README.md")));
  assert.equal(runGit(h.api.path, "rev-parse", "--abbrev-ref", "HEAD").trim(), "main", "the user's own folder stays");
  assert.deepEqual([h.verdict(join(folder, "a.ts")), h.verdict(join(folder, "a.ts"), "coder")], ["allow", "allow"]);
  assert.match(h.team.skillsFor(h.store.getThread(h.threadId)!).instructions, new RegExp(`web-api \\(branch add-colour\\): ${folder}`));

  assert.ok((await h.add("web-api")).includes(folder), "twice is once");
  assert.ok((await h.add(folder)).includes(folder), "also by its path");
  assert.equal(h.list().length, 1);
  // Another branch, of the other repo and of the chat's own.
  await h.add("web-api", "second");
  await h.add("web-shop", "second");
  assert.deepEqual(h.list().map((p) => [p.title, p.branch]), [["web-api", "add-colour"], ["web-api", "second"], ["web-shop", "second"]]);
});

test("what is not on the list of this chat stays closed: another chat's folder, the app's own files; keys stay closed on it", async (t) => {
  const h = await setup(t);
  const other = await h.work.chats.start({ commandId: randomUUID(), projectId: h.api.project.id, mode: "auto", agent: null, from: { new: "theirs" }, text: "other job", attachments: [] });
  await h.provider.answering("other job");
  const theirs = h.store.getThread(other.threadId)!.worktreePath!;
  assert.equal(h.verdict(join(theirs, "a.ts")), "block");
  assert.equal(h.verdict(join(h.dir, "data", "app.db")), "block");
  await assert.rejects(h.add("web-api", "theirs"), /Another chat works in this folder right now/);
  assert.equal(h.list().length, 0, "nothing is left on the list");
  await h.add("web-api");
  assert.equal(h.verdict(join(h.list()[0]!.worktreePath!, ".env")), "block");
});

test("a folder of this computer: asked once, taken as it is, also without git; keys, the home folder and the app's own are refused", async (t) => {
  const h = await setup(t);
  const notes = h.plain("notes");
  assert.match(h.asks({ folder: notes })!.reason, /not in your list[^]*“Undo” does not cover it/);
  const said = await h.add(notes);
  assert.match(said, /no git, so there is nothing to commit/);
  const [there] = h.list();
  assert.deepEqual([there!.projectId, there!.title, there!.branch, readFileSync(join(there!.worktreePath!, "notes.md"), "utf8")], [WITHOUT_REPO, "notes", null, "notes\n"]);
  assert.equal(h.asks({ folder: notes }), null, "it is on the list now");
  assert.equal(h.verdict(join(there!.worktreePath!, "more.md")), "allow");
  assert.equal((await h.work.snapshots.list(there!.id)).state, "plain");

  for (const folder of [homedir(), "/", join(homedir(), ".ssh"), "/etc", join(h.dir, "data")]) {
    if (!existsSync(folder)) continue;
    assert.equal(h.asks({ folder }), null, "not asked, because it is refused");
    await assert.rejects(h.add(folder), /holds everything|belongs to Z7 Code|can hold keys/, folder);
  }
  await assert.rejects(h.add(join(h.dir, "nowhere")));
  // The user's own folder of a repo in the list.
  assert.equal(h.asks({ folder: h.api.path }), null);
  assert.match(await h.add(h.api.path), /user's own folder[^]*make no commit/);
  assert.deepEqual([h.list()[1]!.workspaceKind, h.list()[1]!.projectId], ["existing", h.api.project.id]);
});

test("taken off by the user: the files stay, and it can come back", async (t) => {
  const h = await setup(t);
  await h.add("web-api");
  const [there] = h.list();
  const folder = there!.worktreePath!;
  writeFileSync(join(folder, "new.ts"), "1\n");
  await h.work.chats.disconnect(there!.id, { changed: async () => 0, off: (id) => h.work.chats.takeOff(id) });
  assert.deepEqual([h.list(), existsSync(join(folder, "new.ts"))], [[], true]);
  assert.equal(h.verdict(join(folder, "a.ts")), "block");
  assert.ok((await h.add("web-api", "add-colour")).includes(folder), "the same folder when it is added again");
  assert.ok(existsSync(join(folder, "new.ts")));

  const notes = h.plain("notes");
  const { threadId } = await h.work.folders.take(h.threadId, notes);
  assert.equal(h.store.getThread(threadId)!.worktreePath, h.list()[1]!.worktreePath);
  await assert.rejects(h.work.folders.take(h.threadId, homedir()), /holds everything/);
});

test("refused in plain words: the main branch, its own branch, somebody else's fork, a chat that only looks, a repo nobody knows", async (t) => {
  const h = await setup(t);
  await assert.rejects(h.add("web-api", "main"), /Nothing is changed on main itself/);
  await assert.rejects(h.add("web-shop"), /works in web-shop already/);
  await assert.rejects(h.add("telegram"), /No repo called "telegram"/);
  h.store.setWay(h.threadId, { ...h.store.getThread(h.threadId)!, interactionMode: "plan", mode: "plan", runtimeMode: "approval-required" });
  await assert.rejects(h.add("web-api"), /only looks now/);
  assert.equal(h.team.skillsFor(h.store.getThread(h.threadId)!).worksIn, false);
  assert.equal(h.list().length, 0);
});

test("a repo that is only on GitHub is fetched; getting one to read is asked as before", async (t) => {
  const h = await setup(t);
  h.onHub(REPO.owner, "web-mail", { "README.md": "mail\n" });
  h.change((w) => w.accounts![0]!.repos!.push({ owner: REPO.owner, name: "web-mail" }));
  await h.work.github.refresh();
  assert.equal(h.asks({ folder: "web-mail" }), null);
  await h.add(`${REPO.owner}/web-mail`);
  assert.equal(readFileSync(join(h.list()[0]!.worktreePath!, "README.md"), "utf8"), "mail\n");
  assert.equal(h.asks({ repo: "web-api" }, GET_REPO), null);
});

test("in a chat an automation began the user is asked first, and its helpers can't", async (t) => {
  const h = await setup(t);
  const { threadId } = await h.work.chats.start({ commandId: randomUUID(), projectId: h.project.id, mode: "auto", agent: null, from: { new: "by-itself" }, text: "alone", attachments: [], source: "schedule" });
  assert.match(h.asks({ folder: "web-api" }, ADD_FOLDER, threadId)!.words, /^work in web-api/);
  const { agent } = h.team.skillsFor(h.store.getThread(threadId)!);
  assert.ok(agentRefusal(agent, { tool: ADD_FOLDER, input: {}, helper: "coder" }));
});

test("what the user asks for beside a folder of the list goes to the chat's own agent, with the path", async (t) => {
  const h = await setup(t);
  await h.add("web-api");
  const [there] = h.list();
  h.main.complete("ok");
  await h.runs.dispatch({ commandId: randomUUID(), threadId: there!.id, text: "Commit this" });
  const next = await h.provider.answering("Commit this");
  assert.equal(next.opts.threadId, h.threadId);
  assert.ok(next.current!.text.includes(`web-api, in ${there!.worktreePath}`));
  // So does a comment on one of its lines.
  h.work.comments.save(there!.id, { id: "c1", path: "README.md", side: "now", line: 1, code: "api", text: "Say more" });
  assert.deepEqual([h.work.comments.list(h.threadId), h.work.comments.take(h.threadId, ["c1"])[0]!.path], [[], join(there!.worktreePath!, "README.md")]);
  h.work.comments.remove(h.threadId, "c1");
  assert.deepEqual(h.work.comments.beside(h.threadId), []);
  const parts = new HelperDesk({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, rulesOf: () => 0, runs: () => h.runs }).overview(h.threadId).parts;
  assert.deepEqual(parts.map((p) => [p.repo, p.agent, p.given, p.runState]), [["web-api", false, [], "idle"]]);
});

test("a worktree an agent made by hand comes on the list with its branch, and goes when it is taken away; older ones and another chat's stay out", async (t) => {
  const h = await setup(t);
  const cwd = h.main.opts.cwd;
  const old = join(h.dir, "old-one");
  runGit(cwd, "worktree", "add", "-b", "old", old);
  await new Promise((r) => setTimeout(r, 1200));
  const since = new Date(Date.now() + 1000).toISOString();
  await new Promise((r) => setTimeout(r, 1100));
  const [beside, inside] = [join(h.dir, "by-hand"), join(cwd, ".worktrees", "in")];
  runGit(cwd, "worktree", "add", "-b", "by-hand", beside);
  runGit(cwd, "worktree", "add", "-b", "in", inside);
  await Promise.all([h.work.folders.followWorktrees(h.threadId, since), h.work.folders.followWorktrees(h.threadId, since)]);
  assert.deepEqual(h.list().map((p) => [p.branch, p.projectId]).sort(), [["by-hand", h.project.id], ["in", h.project.id]]);
  runGit(cwd, "worktree", "remove", "--force", beside);
  await h.work.folders.followWorktrees(h.threadId, new Date().toISOString());
  assert.deepEqual(h.list().map((p) => p.branch), ["in"]);
});
