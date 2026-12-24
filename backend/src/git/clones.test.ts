import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { fakeGitHub, runGit, type FakeWorld } from "../test/fakeGitHub.ts";
import { gitProblem } from "./access.ts";

const WEB = { host: "github.com", owner: "acme", name: "web" };
function setup(t: TestContext, world?: FakeWorld) {
  const f = fakeGitHub(t, world);
  f.team.settings.update({ workingFolder: f.working });
  return f;
}
const refused = (words: RegExp) => (e: unknown) => e instanceof AppError && words.test(e.message);

const go = () => new AbortController().signal;
/** Put the repo in the list and get it. */
async function get(f: ReturnType<typeof setup>, repo = WEB) {
  const id = await f.work.clones.use(repo, (projectId) => projectId);
  const notes = await f.work.clones.bring(id, go());
  return { id, notes, path: f.store.getProject(id)!.rootPath };
}

test("a clone lands in the working folder under its name and is in the list once, however many ask", async (t) => {
  const f = setup(t);
  f.onHub("acme", "web");
  const [a, b] = await Promise.all([f.work.clones.use(WEB, (id) => id), f.work.clones.use({ ...WEB, owner: "Acme" }, (id) => id)]);
  assert.equal(a, b);
  assert.deepEqual([f.work.clones.view(a)?.state, f.work.clones.coming(a), readdirSync(f.working)], ["waiting", WEB, []]);
  const [row] = (await f.work.repos.list()).local;
  assert.deepEqual([row!.coming, row!.missing, row!.github], [true, false, WEB]);
  const both = Promise.all([f.work.clones.bring(a, go()), f.work.clones.bring(a, go())]);
  assert.equal(f.work.clones.view(a)!.state, "cloning");
  // Half of it is not a repo for anyone.
  assert.equal((await f.work.repos.list()).local.length, 1);
  assert.match((await both)[1].join(), /^Got web from GitHub into .*work\/web\.$/);
  assert.deepEqual([f.work.clones.view(a), f.work.clones.coming(a)], [null, null]);
  assert.deepEqual(f.store.listProjects().map((p) => [p.id, p.rootPath]), [[a, join(f.working, "web")]]);
  assert.equal(readFileSync(join(f.working, "web/README.md"), "utf8"), "hi\n");
  assert.deepEqual(readdirSync(f.working), ["web"]);
  assert.equal(runGit(join(f.working, "web"), "remote", "get-url", "origin").trim(), "https://github.com/acme/web.git");
  assert.equal((await f.work.repos.list()).local.length, 1);
  assert.equal(await f.work.clones.use(WEB, (id) => id), a, "now it is here");
});

test("the user's git talks to GitHub over ssh: the clone does too", async (t) => {
  const f = setup(t, { protocol: "ssh", accounts: [{ login: "me" }] });
  f.onHub("acme", "web");
  const { path } = await get(f);
  assert.equal(runGit(path, "remote", "get-url", "origin").trim(), "git@github.com:acme/web.git");
});

test("no access: said, nothing is left behind, and it can be tried again", async (t) => {
  const f = setup(t);
  await assert.rejects(get(f), refused(/None of your accounts can open acme\/web/));
  const [{ id }] = f.store.listProjects() as unknown as [{ id: string }];
  assert.deepEqual([f.work.clones.view(id)!.state, f.work.clones.view(id)!.problem!.kind, readdirSync(f.working)], ["failed", "denied", []]);
  f.onHub("acme", "web");
  assert.equal((await get(f)).id, id);
});

test("no working folder was chosen, or it is gone: one is made and said; one that can't be made is a reason", async (t) => {
  const f = setup(t);
  f.onHub("acme", "web");
  f.onHub("acme", "api");
  f.store.createProject({ title: "x", rootPath: join(f.dir, "code/x") });
  f.team.settings.update({ workingFolder: null });
  const { path, notes } = await get(f);
  assert.equal(path, join(f.dir, "code/web"));
  assert.equal(f.team.settings.get().workingFolder, join(f.dir, "code"));
  rmSync(join(f.dir, "code"), { recursive: true });
  writeFileSync(join(f.dir, "code"), "a file");
  await assert.rejects(get(f, { ...WEB, name: "api" }), refused(/can't be made/));
  rmSync(join(f.dir, "code"));
  assert.equal((await get(f, { ...WEB, name: "api" })).path, join(f.dir, "code/api"));
  assert.match(notes.join(), /Your repos go into .*code from now on/);
});

test("the folder exists: the same repo is used as it is; beside something else it gets a number", async (t) => {
  const f = setup(t);
  f.onHub("acme", "web");
  mkdirSync(join(f.working, "web"));
  writeFileSync(join(f.working, "web/mine.txt"), "mine");
  const { path, notes } = await get(f);
  assert.deepEqual([path, readFileSync(join(f.working, "web/mine.txt"), "utf8")], [join(f.working, "web-2"), "mine"]);
  assert.match(notes[0]!, /something else in .*work\/web\./);

  mkdirSync(join(f.working, "api"));
  runGit(join(f.working, "api"), "init", "-q");
  runGit(join(f.working, "api"), "remote", "add", "origin", "git@github.com:Acme/API.git");
  writeFileSync(join(f.working, "api/unsaved.txt"), "x");
  assert.equal((await get(f, { ...WEB, name: "api" })).path, join(f.working, "api"));
  assert.ok(existsSync(join(f.working, "api/unsaved.txt")));
});

test("called off by one of two: it goes on; by both: nothing is left; the app closed in the middle: nobody is told it failed", async (t) => {
  const f = setup(t);
  f.onHub("acme", "web");
  const id = await f.work.clones.use(WEB, (projectId) => projectId);
  const [one, two] = [new AbortController(), new AbortController()];
  const asks = [one, two].map((c) => f.work.clones.bring(id, c.signal));
  one.abort();
  await assert.rejects(asks[0]!);
  assert.equal(f.work.clones.view(id)!.state, "cloning");
  two.abort();
  await assert.rejects(asks[1]!);
  assert.deepEqual([f.work.clones.view(id)!.state, readdirSync(f.working)], ["waiting", []]);

  const chat = new AbortController();
  let told = false;
  const third = f.work.clones.bring(id, chat.signal).finally(() => (told = true));
  await f.work.clones.stop();
  assert.deepEqual([told, readdirSync(f.working)], [false, []]);
  chat.abort();
  await assert.rejects(third);
  // No chat wants it: gone after the restart.
  const next = f.newWork();
  await next.clones.recover();
  assert.deepEqual([f.store.listProjects(), f.db.prepare("SELECT * FROM clones").all()], [[], []]);
});

test("the account that can open the repo is used, and its token is in no command line and no file", async (t) => {
  const f = setup(t, { accounts: [{ login: "me" }, { login: "work", repos: [{ owner: "acme", name: "web", private: true }] }] });
  await f.work.github.refresh();
  f.onHub("acme", "web");
  const { path } = await get(f);
  assert.deepEqual(f.calls().filter((c) => c.args[1] === "token").map((c) => c.args.at(-1)).sort(), ["me", "work", "work"]);
  assert.doesNotMatch(readFileSync(join(path, ".git/config"), "utf8"), /token-of/);
});

test("an empty repo can be cloned; a name that is an option or a path is refused", async (t) => {
  const f = setup(t);
  f.onHub("acme", "web", null);
  await get(f);
  for (const bad of [{ owner: "-x" }, { name: "../x" }, { host: "a b" }, { name: ".." }]) await assert.rejects(get(f, { ...WEB, ...bad }), refused(/not the address/));
});

test("branches of a repo that is not here come from GitHub, and nothing is written", async (t) => {
  const f = setup(t);
  const bare = f.onHub("acme", "web", { "a.txt": "a" }, "develop");
  f.pushTo(bare, "feature/x", { "a.txt": "b" });
  await f.work.github.refresh();
  const list = await f.work.branches.listAway(WEB, null);
  assert.deepEqual([list.main, list.rows, list.problem, list.account], ["develop", [{ name: "feature/x", where: "github", chats: 0 }], null, "me"]);
  assert.equal((await f.work.branches.listAway(WEB, null, "nope")).rows.length, 0);
  f.onHub("acme", "empty", null);
  assert.deepEqual([(await f.work.branches.listAway({ ...WEB, name: "empty" }, null)).main], [null]);
  const none = await f.work.branches.listAway({ ...WEB, name: "secret" }, null);
  assert.match(none.problem!, /None of your accounts can open acme\/secret/);
  assert.equal(none.main, "main", "not taken for an empty repo");
  assert.deepEqual([readdirSync(f.working), f.store.listProjects()], [[], []]);
});

test("what git says is sorted into what the user can do", () => {
  const kind = (stderr: string) => gitProblem({ code: 128, stdout: "", stderr, missing: false, timedOut: false });
  assert.equal(kind("fatal: write error: No space left on device"), "space");
  assert.equal(kind("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found"), "denied");
  assert.equal(kind("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), "denied");
  assert.equal(kind("fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403"), "denied");
  assert.equal(kind("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com"), "network");
  assert.equal(kind("error: RPC failed; curl 56\nfatal: early EOF"), "network");
  assert.equal(kind("fatal: weird"), "other");
});
