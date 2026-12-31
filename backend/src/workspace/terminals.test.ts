// Real shells in the chat's folder: typing, size, being there again after a reload, ending for good, and who may use them.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FromTerminal, ToTerminal } from "../../../shared/work.ts";
import { fakeGitHub } from "../test/fakeGitHub.ts";
import { seedThread } from "../test/fixtures.ts";
import { startTestServer } from "../test/wsHarness.ts";
import { sharedFrom } from "./packages.ts";
import { Terminals } from "./terminals.ts";

const until = async (what: () => boolean, words: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`never: ${words}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function setup(t: TestContext) {
  const old = process.env.SHELL;
  process.env.SHELL = "/bin/sh";
  const s = await startTestServer();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-term-")));
  execFileSync("git", ["init", "-q", dir]);
  const { terminals } = s.work;
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.SHELL;
    else process.env.SHELL = old;
  });
  const { id } = seedThread(s.store, { workspaceKind: "existing", worktreePath: dir });
  const watch = (terminal: string, from: Terminals = terminals) => {
    const seen = { text: "", sizes: [] as string[], code: undefined as number | null | undefined, waiting: 0 };
    const hands = from.attach(id, terminal, { get waiting() { return seen.waiting; }, out: (d) => void (seen.text += d), size: (c, r) => void seen.sizes.push(`${c}x${r}`), ended: (c) => void (seen.code = c) })!;
    return Object.assign(seen, hands);
  };
  return { ...s, dir, id, terminals, watch };
}

test("a shell in the chat's folder, without our own settings; two pages see the same, and it is there after a reload", async (t) => {
  process.env.Z7_SECRET_OF_OURS = "x";
  t.after(() => void delete process.env.Z7_SECRET_OF_OURS);
  const { terminals, id, watch, dir } = await setup(t);
  const one = await terminals.open(id, 80, 24);
  const [a, b] = [watch(one.id), watch(one.id)];
  a.type("pwd; env | grep -c Z7_; echo done-$((1+1))\r");
  await until(() => a.text.includes("done-2") && b.text.includes("done-2"), "the answer");
  assert.ok(a.text.includes(dir));
  assert.match(a.text, /\r\n0\r\n/);
  b.resize(100, 30);
  assert.deepEqual([a.sizes.at(-1), b.sizes.at(-1)], ["100x30", "100x30"]);
  a.type("stty size\r");
  await until(() => a.text.includes("30 100"), "the new size");
  a.leave();
  b.leave();
  assert.ok(watch(one.id).text.includes("done-2"), "a reload shows it again");
  const two = await terminals.open(id, 80, 24);
  assert.deepEqual(terminals.list(id).map((x) => x.number), [1, 2]);
  await terminals.close(id, one.id);
  assert.deepEqual(terminals.list(id).map((x) => x.id), [two.id]);
  assert.equal(terminals.attach("another chat", two.id, null as never), null);
});

test("one that opens with a command: in its folder, with its settings; run at once or only standing there; pressed again it is the same one", async (t) => {
  const { terminals, id, watch, dir } = await setup(t);
  mkdirSync(join(dir, "web"));
  const by = { cwd: join(dir, "web"), env: { SHOP_NAME: "blue" }, text: 'echo "$SHOP_NAME-in-$(basename $PWD)"' };
  const ran = watch((await terminals.open(id, 120, 24, { ...by, run: true })).id);
  await until(() => ran.text.includes("blue-in-web"), "what it says");
  const other = { ...by, text: "echo it-$((1+1))" };
  const one = await terminals.open(id, 120, 24, { ...other, run: false });
  const stands = watch(one.id);
  await until(() => stands.text.includes("echo it-"), "the command");
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!stands.text.includes("it-2"), "it waits for Enter");
  assert.equal((await terminals.open(id, 120, 24, { ...other, run: true })).id, one.id);
  await until(() => stands.text.includes("it-2"), "it runs now");
  assert.equal(terminals.list(id).length, 2);
});

test("what runs is named; closing ends it, and also what holds on to life", async (t) => {
  const { terminals, id, watch } = await setup(t);
  const { id: one } = await terminals.open(id, 80, 24);
  const s = watch(one);
  s.type("nohup sleep 1234 >/dev/null 2>&1 & echo pid-${!}x\r");
  await until(() => /pid-\d+x/.test(s.text), "the pid");
  const left = Number(/pid-(\d+)x/.exec(s.text)![1]);
  s.type("(trap '' HUP TERM INT; sleep 4321)\r");
  await until(() => terminals.list(id)[0]!.busy, "something runs");
  assert.ok(isAlive(left));
  await terminals.close(id, one);
  await until(() => !isAlive(left), "it ended", 2000);
  assert.deepEqual(terminals.list(id), []);
});

test("typing exit takes it away; one that failed can still be read; archive, delete and quit end all", async (t) => {
  const { terminals, id, watch, store, dir } = await setup(t);
  const { id: one } = await terminals.open(id, 80, 24);
  watch(one).type("false\rexit\r");
  await until(() => terminals.list(id).length === 0, "it is gone");
  const { id: two } = await terminals.open(id, 80, 24);
  const s = watch(two);
  s.type("exit 3\r");
  await until(() => s.code === 3, "its end");
  assert.deepEqual(terminals.list(id).map((x) => x.over), [true]);
  assert.equal(watch(two).code, 3);
  await terminals.open(id, 80, 24);
  await terminals.closeOf(id);
  assert.equal(terminals.list(id).length, 0);
  await terminals.open(id, 80, 24);
  await terminals.closeIn(dir);
  assert.equal(terminals.list(id).length, 0);
  store.setThreadArchived(id, true);
  await assert.rejects(terminals.open(id, 80, 24), /in the archive/);
});

test("very much output: a slow page holds the program instead of filling the memory, and only the end is kept", async (t) => {
  const { terminals, id, watch } = await setup(t);
  const { id: one } = await terminals.open(id, 80, 24);
  const s = watch(one);
  s.type("yes 0123456789 | head -c 6000000; echo the-end\r");
  await until(() => s.text.length > 100_000, "a start");
  s.waiting = 100_000_000;
  await new Promise((r) => setTimeout(r, 200));
  const before = s.text.length;
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(s.text.length - before < 300_000, "it is held");
  s.waiting = 0;
  await until(() => s.text.endsWith("$ ") || /the-end\r\n/.test(s.text), "the end", 20_000);
  assert.ok(watch(one).text.length < 600_000);
});

test("the socket: the page may, a program or another site may not, and nothing is said about a chat that is not there", async (t) => {
  const { terminals, id, server } = await setup(t);
  const { id: one } = await terminals.open(id, 80, 24);
  const open = (headers?: Record<string, string>, terminal = one) =>
    new Promise<{ got: FromTerminal[]; code: number; send(m: ToTerminal): void; close(): void; closed: Promise<number> }>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/terminal?chat=${id}&id=${terminal}`, { headers } as never);
      const got: FromTerminal[] = [];
      const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
      ws.onmessage = (e) => got.push(JSON.parse(String(e.data)) as FromTerminal);
      const self = { got, code: 0, send: (m: ToTerminal) => ws.send(JSON.stringify(m)), close: () => ws.close(), closed };
      ws.onopen = () => resolve(self);
      ws.onerror = () => void closed.then((code) => resolve({ ...self, code }));
    });
  const origin = `http://127.0.0.1:${server.port}`;
  assert.equal(await (await open()).closed, 4403);
  assert.equal((await open({ origin: "http://evil.example" })).code, 1006);
  assert.equal(await (await open({ origin }, "nope")).closed, 4404);
  const page = await open({ origin });
  page.send({ t: "in", d: "echo from-$((2+3))\r" });
  await until(() => page.got.some((m) => m.t === "out" && m.d.includes("from-5")), "the answer");
  // A page that doesn't say it has drawn holds the program.
  const size = () => page.got.reduce((n, m) => n + (m.t === "out" ? m.d.length : 0), 0);
  const drawn = size();
  page.send({ t: "in", d: "yes 0123456789 | head -c 6000000; echo at-$((3+3))\r" });
  await until(() => size() > 2_000_000, "much");
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(size() < 3_500_000, "it waits");
  page.send({ t: "drawn", n: size() - drawn });
  const more = setInterval(() => page.send({ t: "drawn", n: 1_000_000 }), 20);
  t.after(() => clearInterval(more));
  await until(() => page.got.some((m) => m.t === "out" && m.d.includes("at-6")), "the end", 20_000);
  page.close();
});

test("in a copy: what is ready stands on top, and no Python of the user's folder is handed on", async (t) => {
  const { terminals: _, id, watch, store, work, team } = await setup(t);
  const old = { venv: process.env.VIRTUAL_ENV, path: process.env.PATH };
  process.env.VIRTUAL_ENV = "/own/.venv";
  process.env.PATH = `/own/.venv/bin:${old.path}`;
  t.after(() => {
    process.env.PATH = old.path;
    if (old.venv === undefined) delete process.env.VIRTUAL_ENV;
    else process.env.VIRTUAL_ENV = old.venv;
  });
  let isCopy = true;
  const terminals = new Terminals({ store, files: work.files, changes: team.changes, isCopy: () => isCopy, says: () => "Ready\r\n" });
  t.after(() => terminals.stop());
  const look = async () => {
    const a = watch((await terminals.open(id, 200, 24)).id, terminals);
    a.type("echo \"[$VIRTUAL_ENV]\" $(echo $PATH | grep -c /own/.venv) end-$((1+1))\r");
    await until(() => a.text.includes("end-2"), "the answer");
    return a.text;
  };
  const copy = await look();
  assert.ok(copy.startsWith("Ready\r\n") && copy.includes("[] 0 end-2"), copy);
  isCopy = false;
  assert.match(await look(), /\[\/own\/\.venv\] 1 end-2/, "in the user's own folder it is a window like any other");
});

test("the user's terminal in a real copy works with the packages of the user's own folder: set up once", async (t) => {
  const s = fakeGitHub(t, { accounts: [{ login: "me", active: true, repos: [{ owner: "me", name: "shop" }] }] });
  await s.work.github.refresh();
  const { path, project } = s.clone(s.onHub("me", "shop", { ".gitignore": ".venv/\n", "requirements.txt": "six==1\n" }), "shop");
  execFileSync("python3", ["-m", "venv", "--without-pip", join(path, ".venv")]);
  const r = await s.work.branches.reserve(project.id, { new: "fix" });
  const { id } = s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "auto-accept-edits", workspaceKind: r.kind, branch: r.branch, worktreePath: r.path, baseRef: r.base });
  const copy = (await s.work.branches.prepare(s.store.getThread(id)!, "Fix", new AbortController().signal)).path;
  const one = await s.work.terminals.open(id, 80, 24);
  let text = "";
  const hands = s.work.terminals.attach(id, one.id, { waiting: 0, out: (d) => void (text += d), size: () => {}, ended: () => {} })!;
  hands.type("(cd .venv/lib/python3*/site-packages && touch new.py); echo end-$((1+1))\r");
  await until(() => text.includes("end-2"), "the answer");
  assert.match(text, /Python packages are shared with/);
  const has = (root: string) => execFileSync("find", ["-L", join(root, ".venv/lib"), "-name", "new.py"], { encoding: "utf8" }) !== "";
  assert.deepEqual([sharedFrom(join(copy, ".venv")), has(copy), has(path)], [join(path, ".venv"), true, true]);
});

for (const shell of ["/bin/zsh", "/bin/bash"])
  test(`programs of the packages run by their name in ${shell}, of the folder one is in, and never in place of the system's`, async (t) => {
    const { terminals, id, watch, dir } = await setup(t);
    const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-shell-")));
    const { HOME, ZDOTDIR } = process.env;
    t.after(() => {
      process.env.HOME = HOME;
      if (ZDOTDIR !== undefined) process.env.ZDOTDIR = ZDOTDIR;
      rmSync(top, { recursive: true, force: true });
    });
    delete process.env.ZDOTDIR;
    Object.assign(process.env, { HOME: top, SHELL: shell });
    for (const at of ["", "web"]) {
      mkdirSync(join(dir, at, "node_modules/.bin"), { recursive: true });
      for (const name of ["made-up-tool", "ls"]) writeFileSync(join(dir, at, "node_modules/.bin", name), `#!/bin/sh\necho "${name}-of-[${at}]"\n`, { mode: 0o755 });
    }
    const seen = watch((await terminals.open(id, 200, 24)).id);
    seen.type("made-up-tool; cd web && made-up-tool; ls; cd /; made-up-tool; echo end-$((1+1))\r");
    await until(() => seen.text.includes("end-2"), `the end\n${seen.text}`);
    assert.ok(seen.text.includes("made-up-tool-of-[]") && seen.text.includes("made-up-tool-of-[web]"), seen.text);
    assert.ok(!seen.text.includes("ls-of-"), seen.text);
    assert.match(seen.text, /not found/, "outside of the project it is not there");
  });

test("runs of files take one terminal after the other, each in its folder", async (t) => {
  const { terminals, id, watch, dir } = await setup(t);
  mkdirSync(join(dir, "a b"));
  const by = (cwd: string, text: string) => ({ cwd, env: {}, text, run: true, shared: true });
  const one = await terminals.open(id, 200, 24, by(dir, "echo in-$(basename \"$PWD\")-$((1+1))"));
  const seen = watch(one.id);
  await until(() => /in-z7-term-\w+-2/.test(seen.text), "the first");
  await until(() => /^(ba)?sh$/.test(terminals.list(id)[0]!.program), "it is over");
  assert.equal((await terminals.open(id, 200, 24, by(join(dir, "a b"), "echo in-$(basename \"$PWD\")-$((1+2))"))).id, one.id);
  await until(() => seen.text.includes("in-a b-3"), `the second\n${seen.text}`);
  await terminals.open(id, 200, 24, by(dir, "sleep 30"));
  await until(() => terminals.list(id)[0]!.program === "sleep", "it runs");
  assert.notEqual((await terminals.open(id, 200, 24, by(dir, "echo x"))).id, one.id, "one that is busy is left alone");
});

test("python in the user's terminal is the one of the folder it is typed in, after their own shell files; with several it asks once", async (t) => {
  const { terminals, id, watch, dir, work } = await setup(t);
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-shell-")));
  const { HOME, ZDOTDIR } = process.env;
  t.after(() => {
    process.env.HOME = HOME;
    if (ZDOTDIR !== undefined) process.env.ZDOTDIR = ZDOTDIR;
    rmSync(top, { recursive: true, force: true });
  });
  delete process.env.ZDOTDIR;
  Object.assign(process.env, { HOME: top, SHELL: "/bin/zsh" });
  // The user's own file puts another Python first, and must still be read.
  mkdirSync(join(top, "bin"));
  writeFileSync(join(top, "bin/python"), "#!/bin/sh\necho theirs\n", { mode: 0o755 });
  writeFileSync(join(top, ".zshrc"), 'export PATH="$HOME/bin:$PATH"\nalias hello="echo hello-of-$ZDOTDIR-end"\n');
  for (const name of ["a", "b"]) {
    mkdirSync(join(dir, name));
    execFileSync("python3", ["-m", "venv", "--without-pip", join(dir, name, ".venv")]);
  }
  const { id: open } = await terminals.open(id, 200, 24);
  const seen = watch(open);
  seen.type("hello; cd a && python -c 'import sys; print(\"is\", sys.prefix)'; cd ../b && python -c 'import sys; print(\"is\", sys.prefix)'; cd ..\r");
  await until(() => seen.text.includes(`is ${dir}/b/.venv`), `both\n${seen.text}`);
  assert.ok(seen.text.includes(`is ${dir}/a/.venv`));
  assert.match(seen.text, /hello-of-.*-end/);
  seen.type("python -c 'import sys; print(\"top\", sys.prefix)'\r");
  await until(() => seen.text.includes("Number: "), `the question\n${seen.text}`);
  assert.match(seen.text, /1 {2}a \(a\/\.venv\)[\s\S]*2 {2}b \(b\/\.venv\)[\s\S]*3 {2}The Mac's own Python/);
  seen.type("2\r");
  await until(() => seen.text.includes(`top ${dir}/b/.venv`), `the answer\n${seen.text}`);
  assert.equal(work.pythons.saidFor(dir, ""), "b/.venv", "the app knows it from now on");
  work.pythons.say(dir, "", null);
});
