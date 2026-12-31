// Repos inside a repo: a chat's copy has their code too, the user's own folders stay as they are, and no work is lost.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ChatFrom } from "../../../shared/work.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import { put, withInner } from "../test/innerRepo.ts";
import { isSomething } from "./branches.ts";
import { branchAt, emptyInner, innerHere, innerRepos, remotesIn, submodulesOf } from "./inner.ts";

const ok = new AbortController().signal;
const REPOS = ["", "fe", "be", "tool"];

async function setup(t: TestContext) {
  const s = fakeGitHub(t, { accounts: [{ login: "me", active: true, repos: [{ owner: "me", name: "shop" }, { owner: "me", name: "fe" }] }] });
  await s.work.github.refresh();
  const hub = s.onHub("me", "shop", { "a.txt": "one\n" });
  const { path: root, project } = s.clone(hub, "shop");
  withInner(root, join(s.dir, "hubs"));
  // Its address is one of GitHub: only ever by the folder.
  runGit(root, "push", "-q", hub, "main:main");
  runGit(root, "update-ref", "refs/remotes/origin/main", "main");
  const { branches } = s.work;
  const chat = async (from: ChatFrom) => {
    const r = await branches.reserve(project.id, from);
    return s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "auto-accept-edits", workspaceKind: r.kind, branch: r.branch, worktreePath: r.path, baseRef: r.base });
  };
  const go = async (id: string) => ({ id, ...(await branches.prepare(s.store.getThread(id)!, "x", ok)) });
  const start = async (from: ChatFrom) => go((await chat(from)).id);
  /** What must stay as it is in the user's folder. `chats` = with the branches and folders of chats. */
  const own = ({ chats = true } = {}) =>
    REPOS.map((rel) => {
      const at = join(root, rel);
      const config = readFileSync(join(runGit(at, "rev-parse", "--absolute-git-dir").trim(), "config"), "utf8").replace(/\[branch "(one|two)"\]\n(\t.*\n)*/g, "");
      return [rel, config, runGit(at, "symbolic-ref", "HEAD"), runGit(at, "status", "--porcelain", "--ignored"), runGit(at, "for-each-ref").split("\n").filter((l) => chats || !/refs\/heads\/(one|two)$|refs\/z7/.test(l)).join("\n"), chats ? runGit(at, "worktree", "list", "--porcelain") : ""];
    });
  const remove = async (id: string) => {
    const path = s.store.getThread(id)!.worktreePath!;
    await s.work.snapshots.forget(id, path);
    const left = await branches.leftover(path, id);
    s.store.deleteThread(id);
    await branches.release(path, left);
    return left;
  };
  /** As the copies made before there was code in them. */
  const emptied = async (id: string) => {
    const { path } = await go(id);
    for (const rel of ["fe", "be", "tool"]) {
      runGit(join(root, rel), "worktree", "remove", "--force", join(path, rel));
      runGit(join(root, rel), "branch", "-qD", s.store.getThread(id)!.branch!);
      if (rel !== "tool") mkdirSync(join(path, rel));
    }
    s.db.prepare("UPDATE copies SET inner_json = NULL").run();
    return path;
  };
  return { ...s, root, project, branches, chat, go, start, own, remove, emptied };
}
const head = (path: string) => runGit(path, "rev-parse", "--abbrev-ref", "HEAD").trim();
const status = (path: string) => runGit(path, "status", "--porcelain");

test("a copy has the code of every repo inside, each on the chat's branch from what the user has open; nothing of the user's changes", async (t) => {
  const s = await setup(t);
  assert.deepEqual(await innerRepos(s.root), ["be", "fe", "tool"]);
  const before = s.own();
  const { id, path, notes } = await s.start({ new: "one" });
  assert.deepEqual(REPOS.map((r) => head(join(path, r))), ["one", "one", "one", "one"]);
  assert.equal(readFileSync(join(path, "fe/newer.txt"), "utf8"), "on dev\n", "not from the older commit the outer repo names");
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /^fe starts from what is open in your folder \(dev\)/);
  assert.deepEqual(REPOS.map((r) => status(join(path, r))), ["", "", "", ""]);
  assert.deepEqual(s.own({ chats: false }), before.map((r) => [...r.slice(0, 5), ""]), "only branches and folders of the chat were added");
  assert.deepEqual((await s.go(id)).notes, []);

  // An agent that commits everything doesn't move what the outer repo points to.
  put(path, { "fe/app.txt": "changed\n", "b.txt": "b\n" });
  runGit(join(path, "fe"), "commit", "-qam", "in fe");
  runGit(path, "add", "-A");
  runGit(path, "commit", "-qam", "outside");
  assert.equal(runGit(path, "show", "--name-only", "--format=", "HEAD").trim(), "b.txt");
  runGit(path, "reset", "-q", "--hard", "HEAD~1");
  runGit(join(path, "fe"), "reset", "-q", "--hard", "HEAD~1");
  assert.equal(isSomething((await s.remove(id))!), false);
  assert.equal(existsSync(path), false);
  assert.deepEqual(s.own({ chats: false }), before.map((r) => [...r.slice(0, 5), ""]));
  for (const rel of ["fe", "be", "tool"]) assert.deepEqual([runGit(join(s.root, rel), "worktree", "list", "--porcelain").match(/^worktree/gm)?.length, runGit(join(s.root, rel), "branch", "--list", "one")], [1, ""], "no leftovers, no empty branch");
});

test("a branch that is there is used; one that is open in the user's folder is left alone", async (t) => {
  const s = await setup(t);
  runGit(join(s.root, "fe"), "branch", "one", "main");
  runGit(s.root, "branch", "one");
  runGit(s.root, "branch", "dev");
  const one = await s.start({ branch: "one" });
  assert.deepEqual([head(join(one.path, "fe")), existsSync(join(one.path, "fe/newer.txt")), head(join(one.path, "be"))], ["one", false, "one"]);
  const at = runGit(join(s.root, "fe"), "rev-parse", "dev");
  const dev = await s.start({ branch: "dev" });
  assert.deepEqual([head(join(dev.path, "fe")), existsSync(join(dev.path, "fe/newer.txt"))], ["dev-2", true]);
  assert.match(dev.notes.join("\n"), /In fe the branch of this chat is called dev-2: dev itself is open in another folder of yours/);
  runGit(join(dev.path, "fe"), "commit", "-q", "--allow-empty", "-m", "x");
  assert.equal(runGit(join(s.root, "fe"), "rev-parse", "dev"), at);
  await s.remove(one.id);
  assert.notEqual(runGit(join(s.root, "fe"), "branch", "--list", "one"), "", "a branch of the user's stays");
});

test("work inside keeps the copy, whichever way it is about to go", async (t) => {
  const s = await setup(t);
  const works: [string, (path: string) => void, string][] = [
    ["not committed", (p) => put(p, { "fe/app.txt": "mine\n" }), "changes"],
    ["new", (p) => put(p, { "tool/new.txt": "mine\n" }), "changes"],
    ["committed", (p) => runGit(join(p, "be"), "commit", "-q", "--allow-empty", "-m", "mine"), "commits"],
    ["on no branch", (p) => (runGit(join(p, "be"), "switch", "-q", "--detach"), runGit(join(p, "be"), "commit", "-q", "--allow-empty", "-m", "mine")), "loose"],
    ["ignored", (p) => put(p, { "fe/.env": "A=1\n" }), "own"],
  ];
  for (const [n, [what, work, stay]] of works.entries()) {
    const { id, path } = await s.start({ new: `work-${n}` });
    work(path);
    const { stays, seen } = await s.branches.inside(s.project.id, path);
    assert.ok(stays.some((x) => x.what === stay), `${what}: ${JSON.stringify(stays)}`);
    if (stay !== "commits") assert.notEqual(seen, "");
    if (stay !== "commits") await assert.rejects(s.branches.removeFolder(path), /nowhere else/);
    assert.ok(isSomething((await s.remove(id))!), what);
    assert.ok(existsSync(join(path, "fe/app.txt")), what);
    // The user says yes to losing it: the commits stay in the branch.
    await s.branches.takeAway(s.project.id, path);
    assert.equal(existsSync(path), false);
    if (stay === "commits") assert.match(runGit(join(s.root, "be"), "log", "-1", "--format=%s", `work-${n}`), /mine/);
    assert.equal(runGit(join(s.root, "fe"), "worktree", "list", "--porcelain").match(/^worktree/gm)?.length, 1);
  }
});

test("a repo that was fetched right into the copy, and files where git doesn't look", async (t) => {
  const s = await setup(t);
  rmSync(join(s.root, "tool"), { recursive: true });
  runGit(s.root, "submodule", "--quiet", "deinit", "-f", "be");
  const { id, path, notes } = await s.start({ new: "one" });
  assert.match(notes.join("\n"), /be is a repo of its own that is not on this computer, so its folder is empty here/);
  assert.deepEqual(await emptyInner(path), ["be"]);
  put(path, { "be/lost.txt": "x" });
  assert.equal(status(path), "", "git says nothing");
  assert.deepEqual((await s.branches.leftover(path, id))!.own, { count: 1, files: ["be/lost.txt"] });
  rmSync(join(path, "be/lost.txt"));
  runGit(path, "clone", "-q", join(s.dir, "hubs/be-hub"), "be");
  assert.deepEqual((await s.branches.inside(s.project.id, path)).stays, []);
  runGit(join(path, "be"), "switch", "-qc", "x");
  runGit(join(path, "be"), "commit", "-q", "--allow-empty", "-m", "only here");
  runGit(join(path, "be"), "switch", "-q", "main");
  assert.deepEqual((await s.branches.inside(s.project.id, path)).stays, [{ what: "loose", count: 1 }], "also on another branch of it");
});

test("a copy from before is filled when the chat goes on, around packages that are there", async (t) => {
  const s = await setup(t);
  const theirs = join(s.root, "be/.venv");
  put(theirs, { "pyvenv.cfg": "home\n", "lib/six.py": "theirs\n", "bin/python": "p\n" });
  const hash = (at: string) => execFileSync("sh", ["-c", 'cd "$0" && find . | sort | while read f; do ls -ldT "$f"; [ -f "$f" ] && shasum "$f"; done; true', at], { encoding: "utf8" });
  const before = hash(theirs);
  const c = await s.chat({ new: "one" });
  const path = await s.emptied(c.id);
  // One with real files that belong to the copy, one with only links into the user's own.
  rmSync(join(path, "be/.venv"), { recursive: true, force: true });
  put(join(path, "fe/.venv"), { "pyvenv.cfg": "x\n", "lib/six.py": "mine\n" });
  mkdirSync(join(path, "be/.venv"));
  put(path, { "be/.venv/.gitignore": "*\n" });
  for (const name of ["pyvenv.cfg", "lib", "bin"]) symlinkSync(join(theirs, name), join(path, "be/.venv", name));
  const [mine, links] = [hash(join(path, "fe/.venv")), hash(join(path, "be/.venv"))];
  const config = s.own({ chats: false });
  const notes = await s.branches.fill(c.id);
  assert.match(notes[0]!, /^The code of be, fe and tool was missing in this chat's folder\. It is there now\.$/);
  assert.deepEqual(["fe", "be", "tool"].map((r) => [head(join(path, r)), status(join(path, r)), existsSync(join(path, r, "src/main.ts"))]), Array(3).fill(["one", "", true]));
  assert.deepEqual([hash(join(path, "fe/.venv")), hash(join(path, "be/.venv")), hash(theirs)], [mine, links, before]);
  assert.ok(lstatSync(join(path, "be/.venv/lib")).isSymbolicLink());
  assert.deepEqual(s.own({ chats: false }), config);
  assert.deepEqual(await s.branches.fill(c.id), []);
  await s.branches.takeAway(s.project.id, path);
  assert.equal(hash(theirs), before, "only links went with the copy");
});

test("a foreign file, or packages the repo has in git: the folder stays as it is and the chat says so", async (t) => {
  const s = await setup(t);
  put(join(s.root, "fe"), { "node_modules/x.js": "in git\n" });
  runGit(join(s.root, "fe"), "add", "-f", "node_modules");
  runGit(join(s.root, "fe"), "commit", "-qm", "packages in git");
  const c = await s.chat({ new: "one" });
  const path = await s.emptied(c.id);
  put(path, { "be/notes.txt": "mine\n", "be/.venv/x": "x", "fe/node_modules/x.js": "other\n" });
  const text = (await s.branches.fill(c.id)).join("\n");
  assert.match(text, /be and fe are repos of their own, but their folders in this chat hold other files/);
  assert.match(text, /The code of tool was missing/);
  assert.deepEqual([existsSync(join(path, "be/.git")), readFileSync(join(path, "be/notes.txt"), "utf8"), readFileSync(join(path, "fe/node_modules/x.js"), "utf8"), existsSync(join(path, "fe/app.txt"))], [false, "mine\n", "other\n", false]);
  assert.equal(runGit(join(s.root, "fe"), "branch", "--list", "one"), "", "no branch left behind");
  assert.deepEqual(await s.branches.fill(c.id), [], "said once");
  assert.deepEqual(execFileSync("ls", ["-A", dirname(path)], { encoding: "utf8" }).trim(), basename(path), "nothing beside it");
});

test("cut off halfway: such a folder never counts as whole, and the next time finishes it", async (t) => {
  const s = await setup(t);
  const { id, path } = await s.start({ new: "one" });
  const { createHash } = await import("node:crypto");
  const outer = (rel: string) => join(dirname(path), `.inner-${createHash("sha256").update(join(path, rel)).digest("hex").slice(0, 24)}`);
  // `fe`: all was ready, and only some of it was moved in. `be`: the files were still being made ready.
  mkdirSync(join(outer("fe"), "fe"), { recursive: true });
  for (const name of [".git", "newer.txt", "src"]) renameSync(join(path, "fe", name), join(outer("fe"), "fe", name));
  runGit(join(s.root, "fe"), "worktree", "repair", join(outer("fe"), "fe"));
  writeFileSync(join(outer("fe"), "ready"), "");
  mkdirSync(outer("be"));
  renameSync(join(path, "be"), join(outer("be"), "be"));
  runGit(join(s.root, "be"), "worktree", "repair", join(outer("be"), "be"));
  rmSync(join(outer("be"), "be/app.txt"));
  await s.go(id);
  for (const rel of ["fe", "be"]) assert.deepEqual([head(join(path, rel)), status(join(path, rel)), existsSync(outer(rel))], ["one", "", false], rel);
  assert.ok(existsSync(join(path, "fe/newer.txt")));

  // Git itself fails while it writes the files.
  put(join(s.root, "tool"), { ".gitattributes": "app.txt filter=bad\n" });
  runGit(join(s.root, "tool"), "add", ".");
  runGit(join(s.root, "tool"), "commit", "-qm", "filter");
  runGit(join(s.root, "tool"), "config", "filter.bad.smudge", "false");
  runGit(join(s.root, "tool"), "config", "filter.bad.required", "true");
  const two = await s.start({ new: "two" });
  assert.match(two.notes.join("\n"), /The files of tool could not be put into this chat's folder/);
  assert.equal(existsSync(join(two.path, "tool")), false);
  runGit(join(s.root, "tool"), "config", "--unset", "filter.bad.smudge");
  runGit(join(s.root, "tool"), "config", "--unset", "filter.bad.required");
  await s.branches.takeAway(s.project.id, two.path);
  assert.equal(runGit(join(s.root, "tool"), "worktree", "list", "--porcelain").match(/^worktree/gm)?.length, 2);
});

test("the user's folder is moved, and a copy that was put away comes back whole", async (t) => {
  const s = await setup(t);
  const { id, path } = await s.start({ new: "one" });
  runGit(join(path, "fe"), "commit", "-q", "--allow-empty", "-m", "mine");
  await s.branches.takeAway(s.project.id, path);
  const again = await s.go(id);
  assert.equal(runGit(join(again.path, "fe"), "log", "-1", "--format=%s").trim(), "mine");
  assert.equal(head(join(again.path, "tool")), "one");
  const moved = `${s.root}-moved`;
  renameSync(s.root, moved);
  s.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(moved, s.project.id);
  await s.branches.repair(s.project.id);
  assert.deepEqual(REPOS.map((r) => status(join(path, r))), ["", "", "", ""]);
});

test("the commits of a repo inside are pushed by themselves; the user's repo keeps its settings", async (t) => {
  const s = await setup(t);
  const hub = s.onHub("me", "fe", { "x.txt": "x" });
  runGit(join(s.root, "fe"), "remote", "set-url", "origin", "https://github.com/me/fe.git");
  const { id, path } = await s.start({ new: "one" });
  const before = s.own();
  put(join(path, "fe"), { "app.txt": "mine\n" });
  runGit(join(path, "fe"), "commit", "-qam", "mine");
  const { sha } = await s.branches.push(id, "fe");
  assert.equal(runGit(hub, "rev-parse", "one").trim(), sha);
  assert.deepEqual(s.own().map((r) => r[1]), before.map((r) => r[1]), "settings");
  assert.equal((await s.branches.leftover(path, id))!.commits, 0, "what is on GitHub does not keep the copy");
  await assert.rejects(s.branches.push(id, "be"), /not on GitHub/);
});

test("what is remembered of a folder: repos that come and go are seen at once, wherever they are", async (t) => {
  const s = fakeGitHub(t);
  const root = join(s.dir, "remembered");
  const other = join(s.dir, "other");
  for (const at of [root, other]) {
    mkdirSync(at);
    runGit(at, "init", "-q", "-b", "main");
    put(at, { "a.txt": "a\n", "apps/web/x.ts": "x\n" });
    runGit(at, "add", ".");
    runGit(at, "commit", "-qm", "one");
  }
  /** Long enough ago that it is remembered, and asked twice, so it is. */
  const calm = async () => (await new Promise((r) => setTimeout(r, 150)), await innerRepos(root), await innerRepos(root));
  const is = async (all: string[], why: string) => {
    assert.deepEqual(await innerRepos(root), all, why);
    await calm();
    assert.deepEqual([await innerRepos(root), innerHere(root)], [all, all], why);
  };
  await calm();
  await is([], "none yet");
  runGit(join(root, "apps/web"), "init", "-q");
  await is(["apps/web"], "made in a folder that was there");
  runGit(root, "clone", "-q", other, "apps/deep/new");
  await is(["apps/deep/new", "apps/web"], "with folders of its own");
  runGit(root, "clone", "-q", other, "apps/deep/new/lib/z");
  await is(["apps/deep/new", "apps/deep/new/lib/z", "apps/web"], "in one that was found");
  rmSync(join(root, "apps/web/.git"), { recursive: true });
  renameSync(join(root, "apps/deep/new"), join(root, "apps/moved"));
  await is(["apps/moved", "apps/moved/lib/z"], "gone and moved");

  // Deeper than is looked: only git knows of it.
  runGit(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", other, "a/b/c/d/e");
  assert.deepEqual([await submodulesOf(root), await innerRepos(root)], [["a/b/c/d/e"], ["a/b/c/d/e", "apps/moved", "apps/moved/lib/z"]]);
  await calm();
  runGit(root, "submodule", "deinit", "-q", "-f", "a/b/c/d/e");
  assert.deepEqual(await innerRepos(root), ["apps/moved", "apps/moved/lib/z"]);
  await calm();
  runGit(root, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
  assert.deepEqual(await innerRepos(root), ["a/b/c/d/e", "apps/moved", "apps/moved/lib/z"]);
  await calm();
  runGit(root, "rm", "-q", "-f", "--cached", "a/b/c/d/e");
  assert.deepEqual([await submodulesOf(root), await innerRepos(root)], [[], ["apps/moved", "apps/moved/lib/z"]]);
  const mine = await innerRepos(root);
  mine.reverse();
  assert.deepEqual(await innerRepos(root), ["apps/moved", "apps/moved/lib/z"], "whoever got it may change it");
});

test("the open branch and the addresses of a repo, also after they changed", async (t) => {
  const s = fakeGitHub(t);
  const root = join(s.dir, "said");
  mkdirSync(root);
  runGit(root, "init", "-q", "-b", "main");
  put(root, { "a.txt": "a\n" });
  runGit(root, "add", ".");
  runGit(root, "commit", "-qm", "one");
  assert.deepEqual([await branchAt(root), await remotesIn(root)], ["main", ""]);
  await new Promise((r) => setTimeout(r, 150));
  await remotesIn(root);
  runGit(root, "remote", "add", "origin", "https://github.com/me/shop.git");
  assert.equal(await remotesIn(root), "remote.origin.url https://github.com/me/shop.git\n");
  runGit(root, "worktree", "add", "-q", "-b", "feature/x", join(s.dir, "said-2"));
  assert.deepEqual([await branchAt(join(s.dir, "said-2")), await remotesIn(join(s.dir, "said-2"))], ["feature/x", "remote.origin.url https://github.com/me/shop.git\n"]);
  runGit(root, "switch", "-q", "--detach");
  assert.equal(await branchAt(root), null);
  runGit(root, "init", "-q", "--ref-format=reftable", "-b", "new", "../table");
  assert.equal(await branchAt(join(s.dir, "table")), "new");
});
