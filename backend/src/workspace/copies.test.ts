// Copies of repos: what is in the way of removing one, what goes by itself, and that a chat gets its copy back.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CopyRow } from "../../../shared/work.ts";
import { locked } from "../lib/lock.ts";
import { settingsClosed } from "./settingFiles.ts";
import { fakeGitHub, runGit } from "../test/fakeGitHub.ts";
import { FakeProvider } from "../test/fakeProvider.ts";
import { until } from "../test/fakeClaude.ts";
import { RunManager } from "../runs/RunManager.ts";

const ok = new AbortController().signal;
const DAY = 24 * 60 * 60_000;

async function setup(t: TestContext) {
  const s = fakeGitHub(t, { accounts: [{ login: "me", active: true, repos: [{ owner: "me", name: "shop" }] }] });
  await s.work.github.refresh();
  const { project, path } = s.clone(s.onHub("me", "shop", { "a.txt": "one\n", ".gitignore": ".env\ndata/\nnode_modules/\ndist/\n" }), "shop");
  const provider = new FakeProvider();
  const runs = new RunManager({ db: s.db, store: s.store, stream: s.stream, provider, folderFor: (th, text, sig) => s.work.branches.prepare(th, text, sig) });
  s.work.connect(runs);
  t.after(() => runs.shutdown());
  const { branches, copies } = s.work;
  /** A chat on a branch of its own, last used so many days ago. */
  const chat = async (branch: string, daysAgo = 10) => {
    const r = await branches.reserve(project.id, { new: branch });
    const { id } = s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "auto-accept-edits", workspaceKind: r.kind, branch: r.branch, worktreePath: r.path, baseRef: r.base });
    const { path: at } = await branches.prepare(s.store.getThread(id)!, "x", ok);
    const then = new Date(Date.now() - daysAgo * DAY).toISOString();
    s.db.prepare("UPDATE copies SET used_at = ?, created_at = ? WHERE path = ?").run(then, then, at);
    s.db.prepare("UPDATE threads SET created_at = ? WHERE id = ?").run(then, id);
    return { id, path: at };
  };
  const rows = async () => new Map((await copies.list()).copies.map((c) => [c.branch, c]));
  const whats = (row: CopyRow | undefined) => row?.stays.map((x) => x.what);
  const remove = async (branch: string) => {
    const { path: at, seen } = (await rows()).get(branch)!;
    return copies.remove([{ path: at, seen }]);
  };
  return { ...s, project, path, provider, runs, copies, branches, chat, rows, whats, remove };
}
const commit = (at: string, text = "b") => {
  writeFileSync(join(at, "b.txt"), text);
  runGit(at, "add", "b.txt");
  runGit(at, "commit", "-qm", text);
};

test("by itself only what is old, saved elsewhere and needed by nobody goes; the rest says why it stays", async (t) => {
  const s = await setup(t);
  const old = await s.chat("old");
  const sent = await s.chat("sent");
  commit(sent.path);
  await s.branches.push(sent.id);
  const merged = await s.chat("merged");
  commit(merged.path, "squashed");
  s.branches.merged(merged.path, runGit(merged.path, "rev-parse", "HEAD").trim());
  const fresh = await s.chat("fresh", 1);
  const dirty = await s.chat("dirty");
  writeFileSync(join(dirty.path, "new.txt"), "");
  const unsent = await s.chat("unsent");
  commit(unsent.path, "only here");
  const env = await s.chat("env");
  writeFileSync(join(env.path, ".env"), "SECRET=1");
  const loose = await s.chat("loose");
  runGit(loose.path, "checkout", "-q", "--detach");
  commit(loose.path, "on no branch");
  const asks = await s.chat("asks");
  s.store.setBadge(asks.id, "question");
  const plan = await s.chat("plan");
  s.store.setBadge(plan.id, "plan");
  const auto = await s.chat("auto");
  s.copies.goesOn = (id) => id === auto.id;
  const terminal = await s.chat("terminal");
  const { id: open } = await s.work.terminals.open(terminal.id, 80, 24);
  s.db.prepare("UPDATE copies SET used_at = created_at").run();
  const builds = await s.chat("builds");
  for (const at of ["node_modules/x", "dist"]) mkdirSync(join(builds.path, at), { recursive: true });
  writeFileSync(join(builds.path, "node_modules/x/i.js"), "");
  writeFileSync(join(builds.path, "dist/o.js"), "");

  const rows = await s.rows();
  assert.deepEqual(
    Object.fromEntries([...rows].map(([b, r]) => [b, s.whats(r)])),
    { old: [], sent: [], merged: [], fresh: [], dirty: ["changes"], unsent: ["commits"], env: ["own"], loose: ["loose", "halfway"], asks: ["question"], plan: ["plan"], auto: ["auto"], terminal: ["terminal"], builds: [] },
  );
  assert.deepEqual([rows.get("env")!.stays, rows.get("unsent")!.seen, rows.get("auto")!.busy], [[{ what: "own", count: 1, files: [".env"] }], "", true]);

  assert.equal(await s.copies.tidy(), 0, "never, unless the user says so");
  s.team.settings.update({ copiesDays: 7 });
  assert.equal(await s.copies.tidy(), 4);
  assert.deepEqual([old, sent, merged, builds].map((c) => existsSync(c.path)), [false, false, false, false]);
  for (const c of [fresh, dirty, unsent, env, loose, asks, plan, auto, terminal]) assert.ok(existsSync(join(c.path, "a.txt")), c.path);
  assert.ok(existsSync(join(s.path, "a.txt")));
  assert.match(runGit(s.path, "branch"), /old[\s\S]*sent/, "branches stay");
  await s.work.terminals.close(terminal.id, open);
});

test("a removed copy comes back by itself with the next message", async (t) => {
  const s = await setup(t);
  const c = await s.chat("idea");
  commit(c.path);
  assert.equal((await s.remove("idea")).removed, 1);
  assert.equal(existsSync(c.path), false);
  assert.equal((await s.rows()).has("idea"), false);
  await s.runs.dispatch({ commandId: "m1", threadId: c.id, text: "go on" });
  await s.provider.answering("go on");
  assert.equal(readFileSync(join(c.path, "b.txt"), "utf8"), "b");
  const said = s.store.getSnapshot(c.id)!.items.filter((i) => i.type === "notice").map((i) => i.text).join();
  assert.match(said, /removed to save room.*made again from its branch/);
  assert.doesNotMatch(said, /are gone/);
  const row = (await s.rows()).get("idea")!;
  assert.deepEqual([s.whats(row), row.busy], [["working", "commits"], true]);
  assert.match((await s.remove("idea")).stayed[0]!.why, /at work|right now/);
});

test("by hand: unsaved work only goes as it was shown, and an idle Claude in the folder ends first", async (t) => {
  const s = await setup(t);
  const c = await s.chat("idea");
  await s.runs.dispatch({ commandId: "m1", threadId: c.id, text: "hello" });
  const claude = await s.provider.answering("hello");
  claude.complete("hi");
  await until(() => s.store.getThread(c.id)!.runState === "finished", "the answer");
  writeFileSync(join(c.path, "new.txt"), "");
  const { seen, path } = (await s.rows()).get("idea")!;
  assert.match((await s.copies.remove([{ path, seen: "" }])).stayed[0]!.why, /changed meanwhile/);
  writeFileSync(join(c.path, "more.txt"), "");
  assert.match((await s.copies.remove([{ path, seen }])).stayed[0]!.why, /changed meanwhile/);
  assert.ok(existsSync(join(path, "new.txt")));
  assert.equal((await s.remove("idea")).removed, 1);
  assert.deepEqual([existsSync(path), claude.closed], [false, true]);
  assert.match((await s.copies.remove([{ path: s.path, seen: "" }])).stayed[0]!.why, /not there any more/, "never the user's own folder");
  assert.ok(existsSync(join(s.path, "a.txt")));
});

test("leftovers: copies without a chat and entries without a folder; the user's own worktrees are never touched", async (t) => {
  const s = await setup(t);
  const { copiesFolder } = s.team.settings.get();
  const alone = await s.chat("alone");
  s.store.deleteThread(alone.id);
  const lost = await s.chat("lost");
  s.store.deleteThread(lost.id);
  rmSync(lost.path, { recursive: true });
  runGit(s.path, "worktree", "add", "-q", "-b", "stray", join(copiesFolder, "shop/stray"));
  const [mine, away] = [join(s.dir, "mine"), join(s.dir, "away")];
  runGit(s.path, "worktree", "add", "-q", "-b", "mine", mine);
  runGit(s.path, "worktree", "add", "-q", "-b", "away", away);
  // As on a disk that is not connected.
  rmSync(away, { recursive: true });

  const rows = await s.rows();
  assert.deepEqual([...rows.keys()].sort(), ["alone", "lost", "stray"]);
  assert.deepEqual([rows.get("lost")!.gone, rows.get("alone")!.chats], [true, []]);
  s.team.settings.update({ copiesDays: 3 });
  assert.equal(await s.copies.tidy(), 2);
  assert.deepEqual([...(await s.rows()).keys()], ["stray"], "one the app does not know is only removed by hand");
  assert.match((await s.copies.remove([{ path: mine, seen: "" }])).stayed[0]!.why, /not there/);
  assert.equal((await s.remove("stray")).removed, 1);
  const left = runGit(s.path, "worktree", "list");
  assert.match(left, /\/mine /);
  assert.match(left, /\/away /);
  assert.ok(existsSync(join(mine, "a.txt")));
  assert.doesNotMatch(left, /stray|lost|alone/);
});

test("links in a copy are removed as links; a file the preview brought along is not somebody's work; size leaves shared packages out", async (t) => {
  const s = await setup(t);
  const keep = join(s.dir, "keep");
  mkdirSync(keep);
  writeFileSync(join(keep, "photo"), "mine");
  mkdirSync(join(s.path, "node_modules"));
  writeFileSync(join(s.path, "node_modules/big.js"), "x".repeat(3_000_000));
  writeFileSync(join(s.path, "package.json"), "{}");
  runGit(s.path, "add", ".");
  runGit(s.path, "commit", "-qm", "json");
  s.pushTo(join(s.dir, "hub/github.com/me/shop.git"), "main", { "package.json": "{}" });
  const c = await s.chat("idea");
  await s.work.packages.ready(c.path);
  assert.ok(existsSync(join(c.path, "node_modules/big.js")));
  symlinkSync(keep, join(c.path, "data"));
  writeFileSync(join(s.path, ".env"), "A=1");
  writeFileSync(join(c.path, ".env"), "A=1");
  const { mtime } = statSync(join(s.path, ".env"));
  utimesSync(join(c.path, ".env"), mtime, mtime);
  const measured = new Promise<void>((done) => s.team.changes.listen((what) => what === "copies" && done()));
  assert.equal((await s.rows()).get("idea")!.bytes, null, "the page does not wait for it");
  await measured;
  const row = (await s.rows()).get("idea")!;
  assert.deepEqual([row.shares, s.whats(row)], [true, ["changes"]], "a link named data is not the ignored folder data/");
  assert.ok(row.bytes! < 200_000, `${row.bytes}`);
  assert.equal((await s.remove("idea")).removed, 1);
  assert.equal(readFileSync(join(keep, "photo"), "utf8"), "mine");
  assert.ok(existsSync(join(s.path, "node_modules/big.js")));
});

test("a copy uses the settings files of the user's folder as they are; its own ones stay", async (t) => {
  const s = await setup(t);
  const [own, long] = [(p: string) => join(s.path, p), new Date(Date.now() - DAY)];
  writeFileSync(own(".env"), "A=made-up");
  chmodSync(own(".env"), 0o600);
  utimesSync(own(".env"), long, long);
  const c = await s.chat("idea");
  const its = join(c.path, ".env");
  const again = () => s.branches.prepare(s.store.getThread(c.id)!, "x", ok);
  assert.deepEqual([readlinkSync(its), readFileSync(its, "utf8"), runGit(c.path, "status", "--porcelain")], [own(".env"), "A=made-up", ""]);
  assert.deepEqual(s.whats((await s.rows()).get("idea")), []);
  assert.equal(s.work.files.read(c.id, ".env").state, "secret");
  assert.doesNotMatch(JSON.stringify(s.db.prepare("SELECT * FROM copies").all()), /made-up/, "what is in it is kept nowhere");
  writeFileSync(own(".env"), "A=made-up-newer");
  assert.equal(readFileSync(its, "utf8"), "A=made-up-newer", "at once");
  const run = (command: string) => execFileSync(...locked("/bin/sh", ["-c", command], { closed: { roots: [c.path], rules: settingsClosed(s.path) } }), { cwd: c.path, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.throws(() => run("echo B=1 >> .env"), /not permitted/, "an agent can't change it");
  assert.equal(run("cat .env"), "A=made-up-newer");

  // A copy of the file from before, that nobody touched, and one that somebody did.
  rmSync(its);
  copyFileSync(own(".env"), its);
  const { atime, mtime } = statSync(own(".env"));
  utimesSync(its, atime, mtime);
  await again();
  assert.ok(lstatSync(its).isSymbolicLink());
  rmSync(its);
  writeFileSync(its, "A=changed-in-the-copy");
  await again();
  assert.equal(readFileSync(its, "utf8"), "A=changed-in-the-copy");
  assert.deepEqual((await s.rows()).get("idea")!.stays, [{ what: "own", count: 1, files: [".env"] }]);
  assert.equal(readFileSync(own(".env"), "utf8"), "A=made-up-newer");

  // The user's is gone: the link holds nothing.
  rmSync(its);
  await again();
  rmSync(own(".env"));
  assert.deepEqual(s.whats((await s.rows()).get("idea")), []);
});

test("a settings file never comes where git would take it, or through a link that leads out of the repo", async (t) => {
  const s = await setup(t);
  const out = join(s.path, "../elsewhere");
  mkdirSync(join(out, "web"), { recursive: true });
  writeFileSync(join(out, "secret"), "made-up");
  symlinkSync(join(out, "secret"), join(s.path, ".env"));
  mkdirSync(join(s.path, "web"));
  writeFileSync(join(s.path, "web/.env"), "made-up");
  const c = await s.chat("idea");
  assert.deepEqual([existsSync(join(c.path, ".env")), existsSync(join(c.path, "web"))], [false, false]);
  symlinkSync(join(out, "web"), join(c.path, "web"));
  await s.branches.prepare(s.store.getThread(c.id)!, "x", ok);
  assert.equal(existsSync(join(out, "web/.env")), false, "a folder of the copy that leads out");

  // This branch doesn't leave `.env` out.
  rmSync(join(c.path, "web"));
  rmSync(join(s.path, ".env"));
  writeFileSync(join(s.path, ".env"), "made-up");
  writeFileSync(join(c.path, ".gitignore"), "data/\n");
  await s.branches.prepare(s.store.getThread(c.id)!, "x", ok);
  assert.equal(existsSync(join(c.path, ".env")), false);
});
