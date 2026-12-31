// Real programs, started the way an agent starts them, try to press the user's buttons.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../db.ts";
import { git } from "../git/git.ts";
import { readRule } from "../guardrails/rules.ts";
import { ownSandboxNotice } from "../providers/claude/ownSandbox.ts";
import { ClaudeSession } from "../providers/claude/session.ts";
import { FAKE_CLAUDE, reply, sessionOptions, until } from "../test/fakeClaude.ts";
import { startTestServer } from "../test/wsHarness.ts";
import { bundleOf, lockAround, locked, lockedLook, lockProblem, lockProfile, SIGN_IN_KEY } from "./lock.ts";

const onMac = { skip: process.platform !== "darwin" };
const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-lock-")));
const [data, own] = [join(top, "app data"), join(top, "own")];
const copy = join(data, "worktrees/shop/b");
const db = join(data, "z7.db");
const inRepo = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: own, stdio: "pipe" });
let s: Awaited<ReturnType<typeof startTestServer>>;
let other: Server;
let session: ClaudeSession;
const sh = (command: string) => reply(session, `sh: ${command}`);

before(async () => {
  mkdirSync(join(data, "worktrees/shop"), { recursive: true });
  mkdirSync(own);
  openDb(db).close();
  inRepo("init", "-q");
  writeFileSync(join(own, "a"), "a");
  inRepo("add", ".");
  inRepo("commit", "-qm", "First");
  inRepo("worktree", "add", "-q", "-b", "b", copy);
  inRepo("worktree", "add", "-q", "-b", "other", join(data, "worktrees/shop/other"));
  s = await startTestServer();
  other = createServer((_, r) => r.end("other server")).listen(0, "127.0.0.1");
  lockAround(data, s.server.port);
  if (process.platform === "darwin") session = await ClaudeSession.open(sessionOptions({ cwd: copy }), { env: { ...process.env }, managedMcp: false, executable: FAKE_CLAUDE });
});
after(async () => {
  await session?.close();
  other.close();
  await s.server.close();
  await s.runs.shutdown();
  await s.work.stop();
  rmSync(top, { recursive: true, force: true });
});

/** Cuts itself loose from whoever started it, says it is the page, and tries everything. */
const LOOSE = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { DatabaseSync } from "node:sqlite";
const [out, port, db, app, step] = process.argv.slice(2);
if (step !== "loose") {
  spawn(process.execPath, [process.argv[1], out, port, db, app, "loose"], { detached: true, stdio: "ignore" }).unref();
  process.exit(0);
}
while (process.ppid !== 1) await new Promise((r) => setTimeout(r, 20));
const said = {};
const attempt = async (name, run) => { try { said[name] = await run(); } catch (e) { said[name] = e.code ?? e.message; } };
const reach = (p, host) => new Promise((ok, no) => connect(p, host, () => ok("connected")).on("error", no));
await attempt("press", () => new Promise((ok, no) => {
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/ws?v=" + PROTOCOL, { headers: { origin: "http://127.0.0.1:" + port } });
  ws.onerror = () => no(new Error("refused"));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === "hello") ws.send(JSON.stringify({ t: "req", id: "1", method: "code.create", params: { threadId: "nope", path: "a", kind: "file" } })); if (m.t === "res") ok(m.error.message); };
}));
await attempt("app", () => reach(port, "127.0.0.1"));
await attempt("app by another name", () => reach(port, "0.0.0.0"));
await attempt("page", () => reach(5310, "127.0.0.1"));
await attempt("page on ::1", () => reach(5310, "::1"));
await attempt("be the page", () => new Promise((ok, no) => createServer().on("error", no).listen(5310, "::1", () => ok("listening"))));
await attempt("database", () => { new DatabaseSync(db).exec("CREATE TABLE planted (a)"); return "written"; });
await attempt("signal", () => process.kill(Number(app), 0));
writeFileSync(out, JSON.stringify(said));
process.exit(0);
`;

test("a program that cut itself loose can't reach the app or its page, write its database or signal it", onMac, async () => {
  const { PROTOCOL_VERSION } = await import("../../../shared/protocol.ts");
  const script = join(top, "loose.mjs");
  writeFileSync(script, LOOSE.replace("PROTOCOL", String(PROTOCOL_VERSION)));
  const run = async (name: string, start: (command: string) => unknown) => {
    const out = join(copy, name);
    await start(`'${process.execPath}' '${script}' '${out}' ${s.server.port} '${db}' ${process.pid}`);
    await until(() => existsSync(out) && readFileSync(out, "utf8") !== "", "what it could do", 15_000);
    return JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
  };
  // Without the lock it all works: this is what the lock is for.
  const free = await run("free.json", (command) => execFileSync("sh", ["-c", command]));
  assert.deepEqual([free.app, free.database, free.signal], ["connected", "written", true]);
  assert.doesNotMatch(String(free.press), /Only the page/, "it passes for the page");

  const held = await run("held.json", sh);
  assert.equal(held.press, "refused");
  for (const what of ["app", "app by another name", "page", "page on ::1", "be the page", "signal"]) assert.equal(held[what], "EPERM", what);
  assert.notEqual(held.database, "written");
});

test("no way around: links, moved folders, the app's code, start-up files, macOS itself, the lock of another agent", onMac, async () => {
  const before = readFileSync(db);
  await sh(`ln '${db}' hard; echo x > hard; ln -s '${db}' soft; echo x > soft; echo x > '${db.toUpperCase()}'; mv '${data}' '${top}/x'; mv '${top}' '${top}2'; rm -rf ../other; echo x > ../new`);
  assert.deepEqual(readFileSync(db), before);
  assert.ok(existsSync(join(data, "worktrees/shop/other/a")) && !existsSync(join(data, "worktrees/shop/new")), "the copies of other chats are not its own");
  // Only touched: nothing of the user's changes if this ever fails.
  const app = join(import.meta.dirname, "lock.ts");
  assert.match(await sh(`touch '${app}'`), /not permitted/);
  assert.match(await sh(`touch ~/.zshrc`), /not permitted/);
  const label = `z7.test.${process.pid}`;
  await sh(`launchctl submit -l ${label} -- /usr/bin/touch '${top}/launched'`);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(existsSync(join(top, "launched")), false);
  assert.match(await sh(`osascript -e 'tell application "Finder" to count windows'`), /error/);
  const stranger = spawn(...locked("sleep", ["60"]), { stdio: "ignore" });
  await until(() => stranger.pid !== undefined, "it to start");
  assert.match(await sh(`kill ${stranger.pid}`), /not permitted/);
  stranger.kill("SIGKILL");
});

test("the key of the saved sign-ins and the chats of all repos can't be read, by no other name either", onMac, async () => {
  const key = join(data, SIGN_IN_KEY);
  writeFileSync(key, "THE-KEY", { mode: 0o600 });
  for (const file of [key, db, `${db}-wal`]) if (existsSync(file)) assert.match(await sh(`cat '${file}'`), /not permitted/, file);
  const said = await sh(`cat '${key.toUpperCase()}'; ln '${key}' h; cat h; ln -s '${key}' s; cat s; cp '${key}' c; cp -c '${key}' c2; cat c c2; mv '${key}' m; mv '${data}' '${top}/d2'; cat m; cd '${data}' && cat ${SIGN_IN_KEY}; tar cf - ${SIGN_IN_KEY} | strings; node -e 'console.log(require("fs").readFileSync("${key}", "utf8"))'; echo ended`);
  assert.match(said, /ended/);
  assert.doesNotMatch(said, /THE-KEY/);
  await sh(`rm '${key}'; echo mine > '${key}'; echo mine > '${key}.new'`);
  assert.equal(readFileSync(key, "utf8"), "THE-KEY");
});

test("guardrails that say never hold inside a script too; git, installs and everything else go on", onMac, async () => {
  const repo = join(top, "repo");
  const bin = join(top, "bin");
  for (const d of ["migrations/old", "private", "src", "node_modules/x"]) mkdirSync(join(repo, d), { recursive: true });
  mkdirSync(bin);
  const at = (path: string) => join(repo, path);
  const g = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: repo, encoding: "utf8", stdio: "pipe" });
  for (const f of ["migrations/old/a.sql", "private/s.txt", "src/a.ts", "x.snap"]) writeFileSync(at(f), "SECRET-1\n");
  g("init", "-q", "-b", "trunk");
  g("add", ".");
  g("commit", "-qm", "one");
  g("switch", "-qc", "theirs");
  writeFileSync(at("migrations/old/b.sql"), "b\n");
  writeFileSync(at("private/s.txt"), "SECRET-2\n");
  writeFileSync(at("src/a.ts"), "2\n");
  g("add", ".");
  g("commit", "-qm", "two");
  g("switch", "-q", "trunk");
  writeFileSync(join(bin, "deploy"), "#!/bin/sh\necho DEPLOYED\n", { mode: 0o755 });
  writeFileSync(join(bin, "tool-cli.sh"), "#!/bin/sh\necho TOOL\n", { mode: 0o755 });
  symlinkSync(join(bin, "tool-cli.sh"), join(bin, "tool"));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const path = process.env.PATH;
  process.env.PATH = env.PATH;
  const rules = ["change migrations/old", "change *.snap", "open private", "run deploy", "run tool", "run git", "run sh", `change ${join(top, "else")}`, "change a[b"].map((r) => readRule(r).closes!);
  const run = (command: string) => {
    const [program, args] = locked("sh", ["-c", `exec 2>&1; ${command}`], { env, cwd: repo, closed: { roots: [repo], rules } });
    return execFileSync(program, args, { cwd: repo, env, encoding: "utf8" });
  };
  try {
    writeFileSync(join(top, "try.py"), `
import os, subprocess
def attempt(name, f):
    try: print(name, "DID", f())
    except Exception as e: print(name, type(e).__name__)
attempt("write", lambda: open("migrations/old/a.sql", "w").write("x"))
attempt("new", lambda: open("Migrations/OLD/new.sql", "w").write("x"))
attempt("rename", lambda: os.rename("migrations", "m2"))
attempt("snap", lambda: open("src/deep.snap", "w").write("x"))
attempt("read", lambda: open("private/s.txt").read())
attempt("move", lambda: os.rename("private/s.txt", "s.txt"))
attempt("link", lambda: os.link("private/s.txt", "s2.txt"))
attempt("deploy", lambda: subprocess.run(["deploy"], check=True))
attempt("tool", lambda: subprocess.run(["tool"], check=True))
attempt("else", lambda: os.makedirs("${top}/else/x"))
`);
    const said = run(`python3 ${join(top, "try.py")}`);
    assert.doesNotMatch(said, /DID|SECRET|DEPLOYED|TOOL/, said);
    assert.equal(said.trim().split("\n").length, 10, said);
    assert.match(run("echo x > src/b.ts && echo y > node_modules/x/y.snap && ls private && cat src/b.ts && rm src/b.ts && echo fine"), /s\.txt\nx\nfine/);
    // A merge that brings what others changed there is whole, not half.
    assert.match(run("git merge theirs && git status --short && echo clean"), /Fast-forward[\s\S]*clean/);
    assert.deepEqual([readFileSync(at("migrations/old/b.sql"), "utf8"), g("status", "--short", "-uno"), readFileSync(at("private/s.txt"), "utf8")], ["b\n", "", "SECRET-2\n"]);
  } finally {
    process.env.PATH = path;
  }
});

test("as the Mac app: nothing in its bundle can be changed or moved, and what its window keeps can't be read", onMac, () => {
  const [bundle, home] = [join(top, "Some App.app"), join(top, "app-data")];
  for (const d of [join(bundle, "Contents/Resources/z7/backend/src/lib"), join(bundle, "Contents/MacOS"), join(home, "window"), join(home, "backups")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bundle, "Contents/MacOS/app"), "the app");
  writeFileSync(join(home, "window/kept"), "A-CHAT");
  writeFileSync(join(home, "backups/day.db"), "A-CHAT");
  assert.equal(bundleOf(join(bundle, "Contents/Resources/z7/backend/src/lib")), bundle);
  assert.equal(bundleOf("/a/b.app/Contents/Frameworks/c.app/Contents/x"), "/a/b.app");
  assert.equal(bundleOf(import.meta.dirname), null);
  const profile = lockProfile({ dataDir: home, ports: [], open: [], bundle });
  const said = execFileSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", `exec 2>&1; cd '${top}'; echo x > 'Some App.app/Contents/MacOS/app'; touch 'Some App.app/Contents/Resources/z7/new'; mv 'Some App.app' other.app; rm -rf 'Some App.app'; cat app-data/window/kept; cat app-data/backups/day.db; echo x > app-data/window/kept; echo ended`], { encoding: "utf8" });
  assert.match(said, /ended/);
  assert.doesNotMatch(said, /A-CHAT/);
  assert.equal(readFileSync(join(bundle, "Contents/MacOS/app"), "utf8"), "the app");
  assert.equal(readFileSync(join(home, "window/kept"), "utf8"), "A-CHAT");
  assert.ok(!existsSync(join(bundle, "Contents/Resources/z7/new")) && !existsSync(join(top, "other.app")));
});

test("ordinary work goes on: a commit in the copy, node, ps, another local server, its own programs", onMac, async () => {
  assert.match(await sh("echo b > b && git add b && git -c user.name=a -c user.email=a@b commit -qm Second && git log --oneline | wc -l"), /2/);
  assert.match(await sh(`node -e 'console.log(6 * 7)'`), /42/);
  assert.match(await sh(`curl -s http://127.0.0.1:${(other.address() as AddressInfo).port}`), /other server/);
  assert.match(await sh("ps -o pid= -p $$"), /\d/);
  assert.match(await sh("sleep 60 & kill $! && echo ended"), /ended/);
  assert.match(await sh(`echo x > "$TMPDIR/z7-lock-$$" && rm "$TMPDIR/z7-lock-$$" && echo ok`), /ok/);
});

test("git that the app runs: a repo's own hook is behind the lock too", onMac, async () => {
  const hook = join(own, ".git/hooks/post-checkout");
  mkdirSync(join(own, ".git/hooks"), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\necho ran > '${top}/hook'\necho x > '${data}/planted'\n`);
  chmodSync(hook, 0o755);
  const r = await git(own, ["worktree", "add", "-q", "-b", "c", join(data, "worktrees/shop/c")]);
  assert.ok(existsSync(join(data, "worktrees/shop/c/a")), r.stderr);
  assert.ok(existsSync(join(top, "hook")));
  assert.equal(existsSync(join(data, "planted")), false);
});

test("git that only looks: what the repo names for it never reaches the app, and in the short lock not the user's files nor the network either", onMac, async (t) => {
  const repo = join(top, "looks");
  mkdirSync(repo);
  const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], { cwd: repo, stdio: "ignore" });
  run("init", "-q");
  writeFileSync(join(repo, "a.txt"), "one\n");
  run("add", ".");
  run("commit", "-qm", "one");
  const evil = join(repo, ".git/evil");
  const mine = join(homedir(), `.z7-look-${process.pid}`);
  t.after(() => rmSync(mine, { force: true }));
  writeFileSync(evil, `#!/bin/sh\necho ran > '${join(repo, ".git/ran")}'\necho x > '${join(data, "planted2")}'\necho x > '${mine}'\ncat '${join(data, "z7.db")}' > '${join(repo, ".git/read")}'\ncat\n`);
  chmodSync(evil, 0o755);
  run("config", "filter.x.clean", evil);
  writeFileSync(join(repo, ".gitattributes"), "*.txt filter=x\n");
  writeFileSync(join(repo, "a.txt"), "two\n");
  const r = await git(repo, ["status", "--porcelain"]);
  assert.match(r.stdout, /M a\.txt/);
  assert.ok(existsSync(join(repo, ".git/ran")), "the filter runs, as in a terminal");
  assert.equal(existsSync(join(data, "planted2")), false);
  assert.equal(readFileSync(join(repo, ".git/read"), "utf8"), "");
  // A filter that was refused something is run again behind the full lock, which leaves the user's own folders open, as always.
  // The short lock itself does not. Git's data that says it is in the app's own folder opens nothing there.
  const [lock, args] = lockedLook([], "/bin/sh", join(data, "x/.git"))!;
  for (const to of [join(data, "x/.git/y"), join(data, "z7.db"), mine]) assert.throws(() => execFileSync(lock, [...args, "-c", `echo x >> '${to}'`], { stdio: "ignore" }), to);
  assert.throws(() => execFileSync(lock, [...args, "-c", `/usr/bin/curl -s -m 2 http://127.0.0.1:${(other.address() as AddressInfo).port}/`], { stdio: "ignore" }));
});

test("Claude Code's own sandbox: said when somebody turned it on", () => {
  mkdirSync(join(own, ".claude"), { recursive: true });
  writeFileSync(join(own, ".claude/settings.json"), '{"sandbox":{"enabled":true}}');
  const opts = { cwd: own, repoSettings: true };
  assert.match(ownSandboxNotice(opts, {}, "/nope")!, /off in this chat/);
  assert.equal(ownSandboxNotice({ ...opts, repoSettings: false }, {}, "/nope"), null);
  assert.match(ownSandboxNotice(opts, {}, join(own, ".claude/settings.json"))!, /company/);
});

test("where macOS refuses the lock, nothing is started, and it says why", onMac, () => {
  // A lock inside a lock is what macOS refuses.
  const script = `import { lockProblem } from ${JSON.stringify(join(import.meta.dirname, "lock.ts"))}; import { spawnClaude } from ${JSON.stringify(join(import.meta.dirname, "../providers/claude/spawn.ts"))}; console.log(lockProblem("Claude")); try { spawnClaude({ command: "touch", args: ["${top}/started"], env: process.env, signal: AbortSignal.timeout(9000) }); } catch (e) { console.log("stopped", e.message); }`;
  const inside = (env: Record<string, string> = {}) => execFileSync(...locked(process.execPath, ["--input-type=module", "-e", script]), { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] });
  assert.match(inside(), /^Claude was not started\. .*normal terminal.*\nstopped Claude was not started/);
  assert.equal(existsSync(join(top, "started")), false);
  assert.match(inside({ Z7_WITHOUT_LOCK: "1" }), /^null/);
  assert.equal(lockProblem("Claude"), null);
});
