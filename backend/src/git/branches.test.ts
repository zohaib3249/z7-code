import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { ChatFrom } from "../../../shared/work.ts";
import { branchFrom, branchProblem, typedBranch } from "../../../shared/branchName.ts";
import { fakeGitHub, runGit, type FakeWorld } from "../test/fakeGitHub.ts";
import { git } from "./git.ts";
import { Branches } from "./branches.ts";

const ok = new AbortController().signal;
const WORLD: FakeWorld = { accounts: [{ login: "me", active: true, repos: [{ owner: "me", name: "shop" }] }] };

async function setup(t: TestContext, { files = { "a.txt": "one\n" } as Record<string, string> | null, branch = "main", name = null as string | null, ticket = null as string | null } = {}) {
  const s = fakeGitHub(t, WORLD);
  await s.work.github.refresh();
  const bare = s.onHub("me", "shop", files, branch);
  const { path, project } = s.clone(bare, "shop");
  const branches = new Branches({ store: s.store, access: s.work.access, settings: s.team.settings, packages: s.work.packages, nameFor: async () => name, ticketOf: () => ticket });
  const chat = async (from: ChatFrom) => {
    const r = await branches.reserve(project.id, from);
    return s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "auto-accept-edits", workspaceKind: r.kind, branch: r.branch, worktreePath: r.path, baseRef: r.base });
  };
  const start = async (from: ChatFrom, text = "Add a CSV button") => {
    const { id } = await chat(from);
    const made = await branches.prepare(s.store.getThread(id)!, text, ok);
    return { id, ...made, thread: s.store.getThread(id)! };
  };
  return { ...s, bare, path, project, branches, chat, start };
}
const says = (words: RegExp) => (e: Error) => words.test(e.message);
const head = (path: string) => runGit(path, "rev-parse", "--abbrev-ref", "HEAD").trim();

test("names: what git refuses is refused in words, typed spaces become dashes, a message becomes a short name", () => {
  for (const good of ["fix-login", "me/fix.2", "Feature_1"]) assert.equal(branchProblem(good), null, good);
  for (const bad of ["", "-x", "a..b", "a b", "a~1", "x.lock", "/a", "a/", ".a", "a/.b", "HEAD", "@", "a@{1", "$(rm)", "x".repeat(101)]) assert.ok(branchProblem(bad), bad);
  assert.equal(typedBranch("  fix the  login "), "fix-the-login");
  assert.equal(branchFrom("Füge einen CSV-Knopf zur Seite hinzu, bitte!"), "fuge-einen-csv-knopf-zur-seite");
  assert.equal(branchFrom("修复"), "update");
});

test("a new branch starts from main as it is on GitHub now, in a folder of its own; the user's folder is not touched", async (t) => {
  const s = await setup(t, { name: "Add CSV button" });
  s.pushTo(s.bare, "main", { "a.txt": "two\n" });
  writeFileSync(join(s.path, "a.txt"), "mine\n");
  const c = await s.start({ new: null });
  assert.equal(c.thread.branch, "add-csv-button");
  assert.equal(c.path, join(s.team.settings.get().copiesFolder, "shop/add-csv-button"));
  assert.deepEqual([c.thread.worktreePath, c.thread.worktreeState, head(c.path)], [c.path, "ready", "add-csv-button"]);
  assert.equal(readFileSync(join(c.path, "a.txt"), "utf8"), "two\n");
  assert.deepEqual([readFileSync(join(s.path, "a.txt"), "utf8"), head(s.path)], ["mine\n", "main"]);
  assert.match(c.notes.join(), /not committed.*not part of this chat/);
  assert.deepEqual((await s.branches.prepare(c.thread, "x", ok)).notes, [], "said once");
});

test("a new branch of a chat with a ticket begins with its number, once", async (t) => {
  const s = await setup(t, { ticket: "APP-14" });
  assert.equal((await s.start({ new: null }, "Add a CSV button")).thread.branch, "APP-14-add-a-csv-button");
  assert.equal((await s.start({ new: null }, "APP-14 fix the total")).thread.branch, "APP-14-fix-the-total");
  assert.equal((await s.start({ new: null }, "APP-14")).thread.branch, "APP-14");
  assert.equal((await s.start({ new: "mine" })).thread.branch, "mine", "a name the user typed stays");
});

test("a chat in the user's own folder: no copy, its branch is the one that is open there, and nothing goes when the chat goes", async (t) => {
  const s = await setup(t);
  writeFileSync(join(s.path, "a.txt"), "mine\n");
  const c = await s.start({ here: true });
  assert.deepEqual([c.path, c.thread.worktreePath, c.thread.branch, c.thread.baseRef, c.thread.workspaceKind, c.notes], [s.path, s.path, null, "main", "existing", []]);
  assert.equal(existsSync(s.team.settings.get().copiesFolder), false, "nothing is copied");
  assert.deepEqual((await s.branches.list(s.project.id)).own, { folder: s.path, branch: "main", chats: 1 });
  await assert.rejects(s.branches.push(c.id), says(/nothing to push/), "never main");
  runGit(s.path, "switch", "-q", "-c", "csv");
  runGit(s.path, "commit", "-qam", "CSV");
  assert.equal(await s.branches.follow(c.id), "csv");
  assert.equal(s.store.getThread(c.id)!.branch, "csv");
  await s.branches.push(c.id);
  assert.equal(runGit(s.bare, "rev-parse", "csv"), runGit(s.path, "rev-parse", "HEAD"));
  assert.equal(await s.branches.leftover(s.path, c.id), null);
  await s.branches.release(s.path, null);
  assert.equal(readFileSync(join(s.path, "a.txt"), "utf8"), "mine\n");
});

test("no name from Claude: the words of the message; the same name twice at once gets a number", async (t) => {
  const s = await setup(t);
  const [a, b, c] = await Promise.all([s.start({ new: null }), s.start({ new: null }), s.start({ new: null })]);
  assert.deepEqual([a.thread.branch, b.thread.branch, c.thread.branch].sort(), ["add-a-csv-button", "add-a-csv-button-2", "add-a-csv-button-3"]);
  assert.equal(new Set([a.path, b.path, c.path]).size, 3);
});

test("a typed name: taken, taken but for upper case, or beside a/b is refused", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "me/fix", { b: "" });
  await s.branches.refresh(s.project.id);
  const c = await s.start({ new: "my  idea" });
  assert.equal(c.thread.branch, "my-idea");
  for (const name of ["my-idea", "MY-Idea", "me", "me/fix/2", "main"]) await assert.rejects(s.chat({ new: name }), says(/already a branch/), name);
  await assert.rejects(s.chat({ new: "-f" }), says(/dash/));
});

test("the list: open ones first, then here and on GitHub; main and foreign folders apart; search", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "on-hub", { b: "" });
  runGit(s.path, "branch", "local-one");
  runGit(s.path, "switch", "-q", "-c", "in-my-folder");
  await s.branches.refresh(s.project.id);
  await s.start({ new: "joined" });
  await s.chat({ branch: "joined" });
  const list = await s.branches.list(s.project.id);
  assert.deepEqual([list.main, list.unsaved, list.problem, list.account, list.onGitHub?.name], ["main", false, null, "me", "shop"]);
  assert.deepEqual(list.rows[0], { name: "joined", where: "open", chats: 2 });
  assert.deepEqual(Object.fromEntries(list.rows.map((r) => [r.name, r.where])), { joined: "open", "on-hub": "github", "local-one": "here", "in-my-folder": "folder" });
  assert.deepEqual((await s.branches.list(s.project.id, "HUB")).rows.map((r) => r.name), ["on-hub"]);
});

test("a branch from GitHub: its newest state; two chats on it share one folder", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "theirs", { "b.txt": "1" });
  await s.branches.refresh(s.project.id);
  const [a, b] = [await s.chat({ branch: "theirs" }), await s.chat({ branch: "theirs" })];
  assert.equal(a.worktreePath, b.worktreePath);
  s.pushTo(s.bare, "theirs", { "b.txt": "2" });
  const [one, two] = await Promise.all([s.branches.prepare(a, "x", ok), s.branches.prepare(b, "y", ok)]);
  assert.equal(one.path, two.path);
  assert.equal(readFileSync(join(one.path, "b.txt"), "utf8"), "2");
  assert.equal(s.store.getThread(b.id)!.worktreeState, "ready");
  assert.equal(s.branches.copyAt(one.path)!.baseSha, runGit(s.path, "rev-parse", "main").trim());
});

test("a branch deleted on GitHub before the first message, main, and one open in the user's folder are refused in words", async (t) => {
  const s = await setup(t);
  s.pushTo(s.bare, "theirs", { b: "" });
  await s.branches.refresh(s.project.id);
  const c = await s.chat({ branch: "theirs" });
  runGit(s.bare, "branch", "-D", "theirs");
  await assert.rejects(s.branches.prepare(c, "x", ok), says(/theirs is no longer there/));
  assert.equal(s.store.getThread(c.id)!.worktreeState, "failed");
  await assert.rejects(s.chat({ branch: "main" }), says(/main stays clean/));
  await assert.rejects(s.chat({ branch: "nope" }), says(/no longer there/));
  runGit(s.path, "switch", "-q", "-c", "mine");
  runGit(s.path, "commit", "-q", "--allow-empty", "-m", "ahead");
  await assert.rejects(s.chat({ branch: "mine" }), says(/open in a folder of yours/));
  const from = await s.start({ new: null, base: "mine" });
  assert.equal(runGit(from.path, "rev-parse", "HEAD"), runGit(s.path, "rev-parse", "mine"));
});

test("GitHub can't be reached: starts from what is here and says so; the list says it too", async (t) => {
  const s = await setup(t);
  renameSync(join(s.dir, "hub"), join(s.dir, "away"));
  const c = await s.start({ new: null });
  assert.ok(existsSync(join(c.path, "a.txt")));
  assert.match(c.notes[0]!, /starts from the main that is on this computer/);
  assert.ok((await s.branches.list(s.project.id)).problem);
  renameSync(join(s.dir, "away"), join(s.dir, "hub"));
  await s.branches.refresh(s.project.id);
  assert.equal((await s.branches.list(s.project.id)).problem, null);
});

test("main is called something else", async (t) => {
  const s = await setup(t, { branch: "trunk-2" });
  assert.equal((await s.branches.list(s.project.id)).main, "trunk-2");
  assert.ok(existsSync(join((await s.start({ new: null })).path, "a.txt")));
});

test("a repo without commits: said in words; works once GitHub has a first file", async (t) => {
  const s = await setup(t, { files: null });
  assert.equal((await s.branches.list(s.project.id)).main, null);
  const c = await s.chat({ new: null });
  await assert.rejects(s.branches.prepare(c, "x", ok), says(/This repo is empty/));
  s.pushTo(s.bare, "main", { "README.md": "hi" });
  assert.ok(existsSync(join((await s.branches.prepare(s.store.getThread(c.id)!, "x", ok)).path, "README.md")));
});

test("a repo that is not on GitHub works; pushing says why it can't", async (t) => {
  const s = await setup(t);
  runGit(s.path, "remote", "remove", "origin");
  const c = await s.start({ new: null });
  assert.ok(existsSync(join(c.path, "a.txt")));
  assert.equal((await s.branches.list(s.project.id)).onGitHub, null);
  await assert.rejects(s.branches.push(c.id), says(/not on GitHub/));
});

test("the folder was deleted by hand: made again; branch gone too, or something else there: said", async (t) => {
  const s = await setup(t);
  const c = await s.start({ new: "idea" });
  writeFileSync(join(c.path, "b.txt"), "b");
  runGit(c.path, "add", "b.txt");
  runGit(c.path, "commit", "-q", "-m", "b");
  rmSync(c.path, { recursive: true });
  const again = await s.branches.prepare(c.thread, "x", ok);
  assert.equal(readFileSync(join(again.path, "b.txt"), "utf8"), "b");
  assert.match(again.notes[0]!, /was deleted.*made again/);
  rmSync(c.path, { recursive: true });
  mkdirSync(c.path);
  writeFileSync(join(c.path, "keep"), "");
  await assert.rejects(s.branches.prepare(c.thread, "x", ok), says(/no longer a copy/));
  assert.ok(existsSync(join(c.path, "keep")));
  rmSync(c.path, { recursive: true });
  runGit(s.path, "worktree", "prune");
  runGit(s.path, "branch", "-D", "idea");
  await assert.rejects(s.branches.prepare(c.thread, "x", ok), says(/both deleted/));
});

test("cut off while the folder was being made: the next message makes it whole", async (t) => {
  const s = await setup(t);
  const c = await s.chat({ new: "idea" });
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(s.branches.prepare(c, "x", stop.signal));
  // As after a crash: branch and half a folder are there.
  runGit(s.path, "branch", "idea");
  s.db.prepare("UPDATE copies SET base_sha = ?").run(runGit(s.path, "rev-parse", "main").trim());
  runGit(s.path, "worktree", "add", "-q", "--no-checkout", c.worktreePath!, "idea");
  runGit(s.path, "worktree", "lock", c.worktreePath!);
  const made = await s.branches.prepare(s.store.getThread(c.id)!, "x", ok);
  assert.ok(existsSync(join(made.path, "a.txt")));
});

test("the folder for copies can't be written to: said, nothing left, works after", async (t) => {
  const s = await setup(t);
  const c = await s.chat({ new: "idea" });
  const parent = join(c.worktreePath!, "..");
  mkdirSync(join(parent, ".."), { recursive: true });
  writeFileSync(parent, "in the way");
  await assert.rejects(s.branches.prepare(c, "x", ok));
  rmSync(parent);
  assert.ok(existsSync(join((await s.branches.prepare(s.store.getThread(c.id)!, "x", ok)).path, "a.txt")));
});

test("a repo inside that the user has not got is not fetched; the chat works and says so", async (t) => {
  const s = await setup(t);
  const inner = s.onHub("me", "inner", { "lib.txt": "lib" });
  const at = join(s.dir, "maker");
  runGit(s.dir, "clone", "-q", s.bare, at);
  runGit(at, "-c", "protocol.file.allow=always", "submodule", "add", "-q", `file://${inner}`, "lib");
  runGit(at, "commit", "-q", "-m", "lib");
  runGit(at, "push", "-q");
  const c = await s.start({ new: "one" });
  assert.match(c.notes.join(), /lib is a repo of its own that is not on this computer/);
  assert.equal(existsSync(join(c.path, "lib/lib.txt")), false);
});

test("push: only the chat's branch, never over others' work, never main", async (t) => {
  const s = await setup(t);
  const c = await s.start({ new: "idea" });
  runGit(c.path, "commit", "-q", "--allow-empty", "-m", "mine");
  const { sha, account } = await s.branches.push(c.id);
  assert.deepEqual([runGit(s.bare, "rev-parse", "idea").trim(), account], [sha, "me"]);
  assert.equal((await s.branches.leftover(c.path, c.id))!.commits, 0);
  s.pushTo(s.bare, "idea", { x: "theirs" });
  runGit(c.path, "commit", "-q", "--allow-empty", "-m", "more");
  await assert.rejects(s.branches.push(c.id), says(/Someone else pushed/));
  s.db.prepare("UPDATE copies SET branch = 'main'").run();
  await assert.rejects(s.branches.push(c.id), says(/never pushes to main/));
});

test("after a chat: the folder goes when all of it is somewhere else, and stays when not or when others use it", async (t) => {
  const s = await setup(t);
  const end = async (c: { id: string; path: string }) => {
    s.store.deleteThread(c.id);
    const left = await s.branches.leftover(c.path, c.id);
    await s.branches.release(c.path, left);
    return left;
  };
  const clean = await s.start({ new: "clean" });
  await end(clean);
  assert.equal(existsSync(clean.path), false);
  assert.match(runGit(s.path, "branch"), /clean/);

  const dirty = await s.start({ new: "dirty" });
  writeFileSync(join(dirty.path, "new.txt"), "");
  const left = await end(dirty);
  assert.deepEqual([left!.files, left!.commits, existsSync(join(dirty.path, "new.txt"))], [1, 0, true]);
  const back = await s.chat({ branch: "dirty" });
  assert.equal(back.worktreePath, dirty.path, "a new chat finds the work again");

  // Settings: those of the user's folder are no loss, changed ones are.
  appendFileSync(join(s.path, ".git/info/exclude"), ".env\n");
  writeFileSync(join(s.path, ".env"), "MADE_UP=1");
  const same = await s.start({ new: "same" });
  assert.ok(existsSync(join(same.path, ".env")));
  assert.equal((await end(same))!.own.count, 0);
  assert.equal(existsSync(same.path), false);
  const other = await s.start({ new: "other" });
  rmSync(join(other.path, ".env"));
  writeFileSync(join(other.path, ".env"), "MADE_UP=changed");
  assert.deepEqual((await end(other))!.own, { count: 1, files: [".env"] });
  assert.ok(existsSync(join(other.path, ".env")));

  const shared = await s.start({ new: "shared" });
  await s.chat({ branch: "shared" });
  assert.equal(await end(shared), null);
  assert.ok(existsSync(shared.path));

  const ahead = await s.start({ new: "ahead" });
  runGit(ahead.path, "commit", "-q", "--allow-empty", "-m", "x");
  assert.equal((await end(ahead))!.commits, 1);
  assert.ok(existsSync(ahead.path));
});

test("the user's folder moved: the copies find it again", async (t) => {
  const s = await setup(t);
  const c = await s.start({ new: "idea" });
  renameSync(s.path, join(s.working, "moved"));
  s.store.moveProject(s.project.id, join(s.working, "moved"));
  await s.branches.repair(s.project.id);
  assert.equal((await git(c.path, ["status", "--porcelain"])).code, 0);
});

const POINTER = "version https://git-lfs.github.com/spec/v1\noid sha256:1\nsize 9\n";
async function lfsRepo(t: TestContext, fake: "works" | "fails" | null, { configured = true } = {}) {
  const s = await setup(t, { files: { ".gitattributes": "*.bin filter=lfs\n", "big.bin": POINTER, "a.txt": "one\n" } });
  for (const [k, v] of [["smudge", "git-lfs smudge"], ["clean", "printf '%s\\n' 'version https://git-lfs.github.com/spec/v1' 'oid sha256:1' 'size 9'"], ["required", "true"]] as const) if (configured) runGit(s.path, "config", `filter.lfs.${k}`, v);
  // Only what is in here is found: this computer may have a real one.
  const bin = join(s.path, "../bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["git", "sh", "cat"]) symlinkSync(execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim(), join(bin, name));
  const { PATH, GIT_CONFIG_GLOBAL } = process.env;
  const back = () => {
    process.env.PATH = PATH;
    if (GIT_CONFIG_GLOBAL === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = GIT_CONFIG_GLOBAL;
  };
  Object.assign(process.env, { PATH: bin, GIT_CONFIG_GLOBAL: "/dev/null" });
  t.after(back);
  if (fake) {
    const smudge = fake === "works" ? "cat > /dev/null; printf 'real file'" : "echo 'batch response: connection refused' >&2; exit 2";
    writeFileSync(join(bin, "git-lfs"), `#!/bin/sh\ncase "$1" in\n  version) echo git-lfs/3.0 ;;\n  smudge) ${smudge} ;;\nesac\n`);
    chmodSync(join(bin, "git-lfs"), 0o755);
  }
  const c = await s.start({ new: "big" });
  assert.deepEqual([readFileSync(join(c.path, "a.txt"), "utf8"), runGit(c.path, "status", "--porcelain")], ["one\n", ""]);
  back();
  return { big: readFileSync(join(c.path, "big.bin"), "utf8"), notes: c.notes.join() };
}

test("big files (Git LFS): they are fetched when it is installed", async (t) => {
  assert.deepEqual(await lfsRepo(t, "works"), { big: "real file", notes: "" });
});

test("big files: when they can't be fetched the chat starts anyway and says so", async (t) => {
  const r = await lfsRepo(t, "fails");
  assert.equal(r.big, POINTER);
  assert.match(r.notes, /could not be fetched/);
});

test("big files: Git LFS is not installed, or was never set up", async (t) => {
  for (const configured of [true, false]) {
    const r = await lfsRepo(t, null, { configured });
    assert.equal(r.big, POINTER);
    assert.match(r.notes, /not installed on this computer/, String(configured));
  }
});
