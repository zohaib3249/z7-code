import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { newStore } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { createTeam } from "../team.ts";
import { plainRemotes } from "./repos.ts";
import { createWork } from "./work.ts";

function setup(t: TestContext) {
  const home = tempHome();
  t.after(home.cleanup);
  const dir = realpathSync(home.dir);
  const { db, store } = newStore();
  const team = createTeam({ db, store, dataDir: join(dir, "data") });
  const { repos, github } = createWork({ db, store, team, dataDir: join(dir, "data"), ghPath: "/nope/gh" });
  const clone = (path: string, remote?: string) => {
    const full = join(dir, path);
    mkdirSync(full, { recursive: true });
    execFileSync("git", ["init", "-q", full]);
    if (remote) execFileSync("git", ["-C", full, "remote", "add", "origin", remote]);
    return full;
  };
  const add = (path: string) => store.createProject({ title: path.split("/").at(-1)!, rootPath: path });
  const onGitHub = (owner: string, name: string) => {
    db.prepare("INSERT OR IGNORE INTO github_accounts VALUES ('github.com', 'me', 'ok', '2026-01-01')").run();
    db.prepare("INSERT INTO github_repos VALUES ('github.com', 'me', ?, ?, 0, 0, 0, 'main', NULL, NULL)").run(owner, name);
  };
  return { dir, db, store, team, repos, github, clone, add, onGitHub };
}
const refused = (code: string, words: RegExp) => (e: unknown) => e instanceof AppError && e.code === code && words.test(e.message);

test("a repo here is not listed as on GitHub only, also with two clones; same name of another owner is", async (t) => {
  const { repos, clone, add, onGitHub } = setup(t);
  const a = add(clone("a/web", "git@github.com:Acme/web.git"));
  const b = add(clone("b/web", "https://github.com/acme/web"));
  const c = add(clone("notes"));
  onGitHub("acme", "web");
  onGitHub("me", "web");
  const list = await repos.list();
  const seen = (id: string) => {
    const l = list.local.find((x) => x.projectId === id)!;
    return [l.github && `${l.github.owner}/${l.github.name}`, l.missing, l.accounts.join()];
  };
  assert.deepEqual([a.id, b.id, c.id].map(seen), [["Acme/web", false, "me"], ["acme/web", false, "me"], [null, false, ""]]);
  assert.deepEqual(list.remote.map((r) => r.owner), ["me"]);
});

test("folder gone: said, still known by its GitHub name, chats kept; found again elsewhere", async (t) => {
  const { dir, db, store, repos, clone, add, onGitHub } = setup(t);
  const path = clone("web", "git@github.com:acme/web.git");
  const p = add(path);
  const chat = store.createThread({ projectId: p.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: path });
  onGitHub("acme", "web");
  await repos.list();
  renameSync(path, join(dir, "moved"));
  // A new start of the app knows the name only from the database.
  const fresh = createWork({ db, store, team: createTeam({ db, store, dataDir: join(dir, "data") }), dataDir: join(dir, "data"), ghPath: "/nope/gh" }).repos;
  const list = await fresh.list();
  assert.deepEqual([list.local[0]!.missing, list.local[0]!.github?.name, list.remote.length], [true, "web", 0]);

  await assert.rejects(fresh.moved(p.id, clone("other", "git@github.com:acme/other.git")), refused("conflict", /different repo, not acme\/web/));
  await assert.rejects(fresh.moved(p.id, join(dir, "nowhere")), refused("not_found", /no folder/));
  const taken = add(clone("taken", "git@github.com:acme/web.git"));
  store.createThread({ projectId: taken.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing" });
  await assert.rejects(fresh.moved(p.id, taken.rootPath), refused("conflict", /already in the list/));
  // The working folder is looked through all the time, so the moved one is in the list as a new repo by now.
  const twin = add(join(dir, "moved"));
  await fresh.moved(p.id, join(dir, "moved"));
  assert.equal(store.getProject(twin.id), null);
  assert.deepEqual([store.getProject(p.id)!.rootPath, store.getThread(chat.id)!.worktreePath], [join(dir, "moved"), join(dir, "moved")]);
  assert.ok((await fresh.list()).local.every((l) => !l.missing));
});

test("removed from the list: folder and chats stay, and opening it brings them back", (t) => {
  const { store, repos, clone, add } = setup(t);
  const p = add(clone("web"));
  const chat = store.createThread({ projectId: p.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing" });
  const { run } = store.sendMessage({ commandId: "c", threadId: chat.id, text: "hi", status: "starting" });
  assert.throws(() => repos.remove(p.id), refused("conflict", /still working/));
  const line = store.createThread({ projectId: add(clone("line")).id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing" });
  const waits = store.sendMessage({ commandId: "q", threadId: line.id, text: "hi", status: "queued" });
  assert.throws(() => repos.remove(line.projectId), refused("conflict", /still working/), "one that waits its turn would start in a repo that is not in the list");
  store.setRunStatus(waits.run.id, "interrupted");
  repos.remove(line.projectId);
  store.setRunStatus(run.id, "completed");
  repos.remove(p.id);
  repos.remove(p.id);
  assert.deepEqual([store.listProjects().length, store.getThread(chat.id)?.id], [0, chat.id]);
  assert.equal(store.reviveProject(p.rootPath)?.id, p.id);
  assert.equal(store.reviveProject(p.rootPath), null);
});

test("repos in the working folder are found; a removed one, a hidden folder and a plain one are not", async (t) => {
  const { dir, store, team, repos, clone } = setup(t);
  mkdirSync(join(dir, "code/plain"), { recursive: true });
  clone("code/web");
  clone("code/.half-cloned");
  team.settings.update({ workingFolder: join(dir, "code") });
  await repos.list();
  assert.deepEqual(store.listProjects().map((p) => p.title), ["web"]);
  repos.remove(store.listProjects()[0]!.id);
  clone("code/api");
  await repos.list();
  assert.deepEqual(store.listProjects().map((p) => p.title), ["api"]);
  rmSync(join(dir, "code"), { recursive: true });
  assert.equal((await repos.list()).local[0]!.missing, true);
});

test("a new remote is seen without a restart", async (t) => {
  const { repos, clone, add } = setup(t);
  const path = clone("web");
  add(path);
  assert.equal((await repos.list()).local[0]!.github, null);
  await new Promise((r) => setTimeout(r, 5));
  execFileSync("git", ["-C", path, "remote", "add", "origin", "git@github.com:acme/web.git"]);
  assert.equal((await repos.list()).local[0]!.github?.owner, "acme");
});

test("where a repo is on GitHub is read from its settings of git; what only git itself understands is left to it", () => {
  const origin = '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:me/shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n';
  assert.deepEqual(plainRemotes(origin), [{ origin: true, url: "git@github.com:me/shop.git" }]);
  assert.deepEqual(plainRemotes(`${origin}[remote "fork"]\r\n  URL=https://github.com/you/shop\r\n`)?.map((r) => [r.origin, r.url]), [[true, "git@github.com:me/shop.git"], [false, "https://github.com/you/shop"]]);
  assert.deepEqual(plainRemotes("[core]\n\turl = nothing\n"), []);
  for (const odd of [null, `${origin}[include]\n\tpath = more\n`, `[includeIf "gitdir:~/x/"]\n\tpath = more\n${origin}`, '[remote "origin"]\n\turl = "git@github.com:me/shop.git"\n', '[remote "origin"]\n\turl = git@github.com:me/shop.git # mine\n', '[remote "origin"] url = x\n', '[remote.origin]\n\turl = x\n']) assert.equal(plainRemotes(odd), null, String(odd));
});
