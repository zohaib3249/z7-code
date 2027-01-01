import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatFrom } from "../../../shared/work.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import { Branches } from "./branches.ts";

async function setup(t: TestContext) {
  const s = fakeGitHub(t, { accounts: [{ login: "me", active: true, repos: [{ owner: "me", name: "shop" }] }] });
  await s.work.github.refresh();
  const bare = s.onHub("me", "shop", { "a.txt": "one\n" });
  s.pushTo(bare, "dev", { "d.txt": "one\n" });
  const { path, project } = s.clone(bare, "shop");
  runGit(path, "branch", "-q", "dev", "origin/dev");
  const branches = new Branches({ store: s.store, access: s.work.access, settings: s.team.settings, packages: s.work.packages, nameFor: async () => "idea" });
  const chat = async (from: ChatFrom) => {
    const r = await branches.reserve(project.id, from);
    const { id } = s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "auto-accept-edits", workspaceKind: r.kind, branch: r.branch, worktreePath: r.path, baseRef: r.base });
    const made = await branches.prepare(s.store.getThread(id)!, "Add it", new AbortController().signal);
    return { id, path: made.path };
  };
  const at = (ref: string, where = path) => runGit(where, "rev-parse", ref).trim();
  const read = (file: string) => (existsSync(join(path, file)) ? readFileSync(join(path, file), "utf8") : null);
  return { ...s, bare, path, project, branches, chat, at, read };
}

test("in the user's folder: the open branch and dev go forward, changes in other files stay", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "main", { "b.txt": "new\n" });
  s.pushTo(s.bare, "dev", { "d.txt": "two\n" });
  writeFileSync(join(s.path, "a.txt"), "mine\n");
  const c = await s.chat({ here: true });
  assert.deepEqual(await s.branches.freshen(c.id), ["Brought up to date from GitHub: main (1 newer commit), dev (1 newer commit)."]);
  assert.deepEqual([s.at("main"), s.at("dev")], [s.at("main", s.bare), s.at("dev", s.bare)]);
  assert.deepEqual([s.read("a.txt"), s.read("b.txt")], ["mine\n", "new\n"]);
  assert.equal(runGit(s.path, "status", "--porcelain").trim(), "M a.txt");
  assert.deepEqual(await s.branches.freshen(c.id), [], "nothing left to do");
});

test("the put-back runs into the new commits: the changes stay put away and the user is told", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "main", { "a.txt": "theirs\n" });
  writeFileSync(join(s.path, "a.txt"), "mine\n");
  const c = await s.chat({ here: true });
  const out = (await s.branches.freshen(c.id)).join();
  assert.match(out, /main \(1 newer commit\)/);
  assert.match(out, /stayed put away as "z7-code auto-stash before pulling main"/);
  assert.match(out, /git stash pop/);
  // main still moved to origin/main; the user's change stays in the stash, not the working tree.
  assert.equal(s.at("main"), s.at("main", s.bare));
  assert.match(runGit(s.path, "stash", "list"), /z7-code auto-stash before pulling main/);
});

test("commits only on this computer on the current branch: say so, name the command", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "main", { "a.txt": "theirs\n" });
  writeFileSync(join(s.path, "a.txt"), "mine\n");
  runGit(s.path, "commit", "-qam", "mine");
  const mine = s.at("main");
  const c = await s.chat({ here: true });
  assert.match((await s.branches.freshen(c.id)).join(), /main has a commit only on this computer, and 1 newer commit on GitHub.*git pull --rebase/);
  assert.deepEqual([s.at("main"), s.read("a.txt")], [mine, "mine\n"]);
});

test("a chat with its own copy brings the user's main forward too; not while another chat works there", async (t) => {
  const s = await setup(t);
  const here = await s.chat({ here: true });
  const { run } = s.store.sendMessage({ threadId: here.id, text: "x", commandId: "c1", status: "starting" });
  s.store.setRunStatus(run.id, "running");
  s.pushTo(s.bare, "main", { "b.txt": "new\n" });
  const before = s.at("main");
  const c = await s.chat({ new: null });
  await s.branches.freshen(c.id);
  assert.equal(s.at("main"), before, "somebody works in it");
  s.store.setRunStatus(run.id, "completed");
  assert.match((await s.branches.freshen(c.id)).join(), /main \(1 newer commit\)/);
  assert.equal(s.read("b.txt"), "new\n");
});

test("only before the first message; GitHub away or slow: said, and the chat goes on", async (t) => {
  const s = await setup(t);
  const c = await s.chat({ here: true });
  assert.match((await s.branches.freshen(c.id, undefined, 0)).join(), /could not be reached in time/);
  assert.deepEqual(await s.branches.freshen(c.id, AbortSignal.abort()), [], "stopped");
  for (const n of [1, 2]) s.store.setRunStatus(s.store.sendMessage({ threadId: c.id, text: "x", commandId: `c${n}`, status: "starting" }).run.id, "completed");
  s.pushTo(s.bare, "main", { "b.txt": "new\n" });
  assert.deepEqual(await s.branches.freshen(c.id), []);
  assert.equal(s.read("b.txt"), null);
});
