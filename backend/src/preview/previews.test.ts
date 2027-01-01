// The repo's own page: how it is started is guessed and asked once, it comes through our own small server, and nothing of it is ever left behind.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { idsOf, setOf } from "../../../shared/previewSet.ts";
import type { PreviewView } from "../../../shared/work.ts";
import { PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { registerWorkMethods } from "../workspace/methods.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { startTestServer, TestClient } from "../test/wsHarness.ts";
import { until } from "../test/fakeClaude.ts";
import { guessCommands, usualPort, withPort, wordsOf } from "./command.ts";
import { browserPath, lookTool } from "./look.ts";
import { usePageTool } from "./usePage.ts";
import { Previews } from "./previews.ts";
import { startProxy } from "./proxy.ts";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const fetchRaw = (port: number, path = "/", headers: Record<string, string> = {}) =>
  new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }>((done, no) =>
    request({ host: "127.0.0.1", port, path, headers: { accept: "text/html", ...headers } }, (r) => {
      let body = "";
      r.setEncoding("utf8").on("data", (d: string) => (body += d)).on("end", () => done({ status: r.statusCode!, headers: r.headers, body }));
    }).on("error", no).end(),
  );

/** A page's server that starts a child of its own, and does what its settings say. */
const SERVER = `
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const mode = existsSync("mode") ? readFileSync("mode", "utf8").trim() : "";
console.log("\\u001b[32mstarting\\u001b[0m " + mode);
if (mode === "fails") { console.error("Error: no database"); process.exit(3); }
const child = spawn("sleep", ["600"], { stdio: "ignore", detached: true });
writeFileSync("pids", process.pid + " " + child.pid);
const port = mode === "own port" ? 0 : Number(process.env.PORT);
const s = createServer((q, r) => { if (q.url === "/die") process.exit(1); r.setHeader("content-type", "text/html"); r.end("<!doctype html><html><head><title>x</title></head><body>" + readFileSync("text", "utf8") + (existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "") + "</body></html>"); });
setTimeout(() => s.listen(port, "127.0.0.1", () => console.log("on " + s.address().port)), mode === "slow" ? 1500 : 0);
`;

async function setup(t: TestContext, files: Record<string, string> = {}) {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-preview-")));
  const [own, dir] = [join(top, "own"), join(top, "copy")];
  const put = (path: string, text: string, at = dir) => (mkdirSync(dirname(join(at, path)), { recursive: true }), writeFileSync(join(at, path), text));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: own, stdio: "pipe" });
  mkdirSync(own);
  git("init", "-q");
  for (const [path, text] of Object.entries({ "package.json": JSON.stringify({ scripts: { dev: "node server.mjs" }, dependencies: { react: "1" } }), "server.mjs": SERVER, text: "first", ".gitignore": "node_modules\n.env.local\npids\nmode\n", ...files })) put(path, text, own);
  git("add", ".");
  git("commit", "-qm", "First");
  put("node_modules/react/index.js", "x", own);
  put(".env.local", "KEY-OF-MINE", own);
  git("worktree", "add", "-q", "-b", "b", dir);
  const project = s.store.createProject({ title: "shop", rootPath: own });
  const chat = () => s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "approval-required", mode: "auto", workspaceKind: "existing", worktreePath: dir }).id;
  const id = chat();
  const { previews } = s.work;
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const sideIs = async (state: string, which: "now" | "before" = "now", from = previews): Promise<PreviewView> => {
    for (let i = 0; i < 1000; i++) {
      const v = await from.get(id);
      if (v[which].state === state) return v;
      if (v[which].state === "failed") throw new Error(`failed: ${v[which].problem}\n${v[which].lines.join("\n")}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`never ${state}`);
  };
  const pids = async () => {
    const { readFileSync } = await import("node:fs");
    return readFileSync(join(dir, "pids"), "utf8").split(" ").map(Number);
  };
  const say = (command = "npm run dev", folder = "", withFiles = true, port: number | null = null) => previews.say(id, { command, folder, port, withFiles });
  return { ...s, own, dir, id, chat, put, previews, sideIs, pids, say };
}

test("guessed, asked once, remembered; packages and settings come from the user's own folder; stop leaves nothing", async (t) => {
  const s = await setup(t);
  const first = await s.previews.get(s.id);
  assert.deepEqual([first.command, first.offers[0]?.command, first.hasPage, first.offers[0]?.programs[0]?.needs, first.files, first.beforeIs], [null, { command: "npm run dev", folder: "", port: null, withFiles: true }, true, null, [".env.local"], null]);
  await assert.rejects(s.previews.start(s.id, "now"), /Say first how/);
  await s.say();
  await Promise.all([s.previews.start(s.id, "now"), s.previews.start(s.id, "now")]);
  const v = await s.sideIs("ready");
  assert.match(v.now.address!, /^localhost:\d+$/);
  assert.ok(existsSync(join(s.dir, "node_modules/react/index.js")));
  const page = await fetchRaw(v.now.port!);
  assert.match(page.body, /<head><script src="\/__z7\/page\.js"><\/script><title>x<\/title><\/head><body>firstKEY-OF-MINE/);
  const pids = await s.pids();
  assert.ok(pids.every(isAlive));
  await s.previews.stop(s.id);
  assert.equal((await s.previews.get(s.id)).stopped, true);
  await until(() => !pids.some(isAlive), "both to end");
  assert.equal((await s.previews.get(s.id)).now.state, "off");
  await assert.rejects(fetchRaw(v.now.port!));
  // Another chat of the repo is not asked again, and has the same page.
  const other = s.chat();
  assert.equal((await s.previews.get(other)).command?.command, "npm run dev");
});

test("the tab is only there with a page: the repo has one, or the user said how it starts; nothing is started to find out", async (t) => {
  const s = await setup(t);
  assert.equal(await s.previews.has(s.id), true);
  s.put("package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  assert.equal(await s.previews.has(s.id), false);
  // The folder of this chat is still being made: the repo itself has one.
  const early = s.store.createThread({ projectId: s.store.getThread(s.id)!.projectId, model: "m", runtimeMode: "approval-required", mode: "auto", workspaceKind: "new" }).id;
  assert.equal(await s.previews.has(early), true);
  assert.equal((await s.previews.get(s.id)).now.state, "off");
  await s.say();
  assert.equal(await s.previews.has(s.id), true);
});

test("said by hand for a repo without a known page: a command with a fixed port, also before and after on the same one", async (t) => {
  const s = await setup(t, { "package.json": "{}" });
  assert.equal(await s.previews.has(s.id), false);
  const port = await new Promise<number>((done) => {
    const c = createServer().listen(0, "127.0.0.1", () => {
      const at = (c.address() as { port: number }).port;
      c.close(() => done(at));
    });
  });
  await s.say("node server.mjs", "", true, port);
  assert.equal(await s.previews.has(s.id), true);
  assert.equal((await s.previews.get(s.id)).now.state, "off", "nothing starts by saying it");
  s.put("text", "second");
  await s.previews.start(s.id, "now");
  const v = await s.sideIs("ready");
  assert.equal(v.now.address, `localhost:${port}`);
  assert.match((await fetchRaw(v.now.port!)).body, />second/);
  await s.previews.start(s.id, "before");
  const b = await s.sideIs("ready", "before");
  assert.deepEqual([b.now.state, b.before.address], ["off", `localhost:${port}`]);
  assert.match((await fetchRaw(b.before.port!)).body, />first/);
  await s.previews.stop(s.id);

  const other = createServer((_, r) => r.end("not this one")).listen(port, "127.0.0.1");
  t.after(() => other.close());
  await until(() => other.listening, "the other program");
  await s.previews.start(s.id, "now");
  await assert.rejects(s.sideIs("ready"), new RegExp(`Port ${port} is in use by another program`));
});

test("a page that runs already is only shown, never ended; only this computer, and never the app itself", async (t) => {
  const s = await setup(t, { "package.json": "{}" });
  const page = createServer((_, r) => r.setHeader("content-type", "text/html").end("<html><head></head><body>mine</body></html>"));
  t.after(() => page.close());
  page.listen(0, "127.0.0.1");
  await until(() => page.listening, "the page");
  const { port } = page.address() as { port: number };
  await s.say("", "", true, port);
  s.put("text", "second");
  await s.previews.start(s.id, "now");
  const v = await s.sideIs("ready");
  assert.deepEqual([v.now.address, v.beforeIs], [`localhost:${port}`, null]);
  assert.match((await fetchRaw(v.now.port!)).body, /__z7\/page\.js.*mine/);
  await assert.rejects(s.previews.start(s.id, "before"), /started outside of the app/);
  await s.previews.stop(s.id);
  assert.match((await fetchRaw(port)).body, /mine/, "it runs on");
  page.closeAllConnections();
  await new Promise((r) => page.close(r));
  await s.previews.start(s.id, "now");
  await assert.rejects(s.sideIs("ready"), /Nothing answers at localhost:\d+\. Start the page there/);

  for (const own of [4310, 5310]) await assert.rejects(s.say("", "", true, own), /belongs to Z7 Code itself/);
  for (const bad of [0, 70_000, 1.5, -1]) await assert.rejects(s.say("", "", true, bad), /number from 1 to 65535/);
  // An agent can write programs that talk to the app: they can't say it or start it.
  const registry = new MethodRegistry();
  registerWorkMethods(registry, s.work, s);
  const say = { threadId: s.id, command: { command: "", folder: "", port, withFiles: true } };
  for (const [method, params] of [["preview.command", say], ["preview.start", { threadId: s.id, side: "now" }]] as const) assert.match(JSON.stringify(await registry.call(method, params, false)), /Only the page/, method);
  assert.match(JSON.stringify(await registry.call("preview.command", { ...say, command: { ...say.command, port: "example.com:80" } }, true)), /Reload/);
  assert.equal((await registry.call("preview.command", say, true)).ok, true);
});

test("fails: its last lines are shown, starting again helps; crashes later; takes another port; slow", async (t) => {
  const s = await setup(t);
  await s.say("npm run dev", "", false);
  s.put("mode", "fails");
  await s.previews.start(s.id, "now");
  await assert.rejects(s.sideIs("ready"), /ended before it showed anything[\s\S]*starting fails\nError: no database/);
  s.put("mode", "own port");
  await s.previews.start(s.id, "now");
  let v = await s.sideIs("ready");
  assert.doesNotMatch((await fetchRaw(v.now.port!)).body, /KEY-OF-MINE/);
  const pids = await s.pids();
  await fetchRaw(v.now.port!, "/die").catch(() => {});
  await assert.rejects(s.sideIs("off"), /ended by itself, with an error/);
  await until(() => !pids.some(isAlive), "what it started to end too");
  await until(() => s.db.prepare("SELECT count(*) AS n FROM preview_processes").get()!.n === 0, "nothing to be remembered");
  s.put("mode", "slow");
  await s.previews.start(s.id, "now");
  v = await s.sideIs("starting");
  await s.sideIs("ready");
  await s.say("not-a-program");
  await s.previews.start(s.id, "now");
  await assert.rejects(s.sideIs("ready"), /could not be started[\s\S]*not-a-program is not on this computer/);
});

test("before: the files as they were before the last answer, with their own server; it follows the next answer", async (t) => {
  const s = await setup(t);
  await s.say();
  await assert.rejects(s.previews.start(s.id, "before"), /Nothing is different yet/);
  s.put("text", "second");
  // It is looked up beside the page.
  for (let i = 0; i < 200 && (await s.previews.get(s.id)).beforeIs === null; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal((await s.previews.get(s.id)).beforeIs, "branch");
  const answer = async (text: string, to: string) => {
    await s.runs.dispatch({ commandId: text, threadId: s.id, text });
    const claude = await s.provider.answering(text);
    s.put("text", to);
    claude.complete("ok", text);
    await until(() => s.store.getThread(s.id)!.runState === "finished", "the answer");
  };
  await answer("one", "third");
  const v = await s.previews.get(s.id);
  assert.equal(v.beforeIs, "answer");
  await Promise.all([s.previews.start(s.id, "before"), s.previews.start(s.id, "now")]);
  const [before, now] = [await s.sideIs("ready", "before"), await s.sideIs("ready")];
  assert.match((await fetchRaw(before.before.port!)).body, />secondKEY/);
  assert.match((await fetchRaw(now.now.port!)).body, />thirdKEY/);
  await answer("two", "fourth");
  await s.previews.get(s.id);
  assert.match((await fetchRaw(before.before.port!)).body, />thirdKEY/);
  assert.match(execFileSync("git", ["status", "--porcelain"], { cwd: s.dir, encoding: "utf8" }), /^ M text\n$/, "the chat's folder is as it was");
});

test("a slow look at what was there before does not hold up the page, and is told when it is done", async (t) => {
  const s = await setup(t);
  await s.say();
  s.put("text", "second");
  const real = s.work.snapshots.changedSince.bind(s.work.snapshots);
  let looks = 0;
  s.work.snapshots.changedSince = async (...given) => {
    looks++;
    await new Promise((r) => setTimeout(r, 1500));
    return real(...given);
  };
  const began = Date.now();
  const first = await s.previews.get(s.id);
  assert.ok(Date.now() - began < 1400, "it did not wait");
  assert.equal(first.beforeIs, null);
  for (let i = 0; i < 20; i++) void s.previews.get(s.id);
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal((await s.previews.get(s.id)).beforeIs, "branch");
  assert.ok(looks <= 2, `looked ${looks} times`);
});

test("a command that shows a finished build says so when there is none", async (t) => {
  const s = await setup(t);
  s.put("package.json", JSON.stringify({ scripts: { dev: "node server.mjs", start: "node nobuild.mjs" } }));
  s.put("nobuild.mjs", 'console.error("Error: Could not find a production build in the .next directory."); process.exit(1);');
  await s.say("npm run start");
  await s.previews.start(s.id, "now");
  await assert.rejects(s.sideIs("ready"), /“npm run start” shows a finished build[\s\S]*the one with “dev”/);
});

test("several picked by the user run together; one more is added, stopped and started by itself while the others go on", async (t) => {
  const app = { "package.json": JSON.stringify({ scripts: { dev: "node server.mjs" }, dependencies: { react: "1" } }), "server.mjs": SERVER };
  const files = Object.fromEntries(["shop", "admin", "docs-site"].flatMap((f) => [...Object.entries(app).map(([name, text]) => [`${f}/${name}`, text]), [`${f}/text`, `page of ${f}`]]));
  const s = await setup(t, { ...files, ".gitignore": "node_modules\npids\nmode\n" });
  for (const f of ["shop", "admin", "docs-site"]) s.put(`${f}/node_modules/react/index.js`, "x", s.own);
  const id = (folder: string) => `app:${folder}:npm run dev`;
  const offers = (await s.previews.get(s.id)).offers;
  assert.ok(["shop", "admin", "docs-site"].every((f) => offers.some((o) => o.id === id(f))), offers.map((o) => o.id).join());
  const parts = async () => Object.fromEntries((await s.previews.get(s.id)).now.parts.map((p) => [p.name, p]));
  const comes = async (name: string, state: string) => {
    for (let i = 0; i < 400; i++) {
      const p = (await parts())[name];
      if (p?.state === state) return p;
      if (p?.state === "failed") throw new Error(`${name}: ${p.problem}\n${p.lines.join("\n")}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`${name} never ${state}: ${JSON.stringify(await parts())}`);
  };
  await assert.rejects(s.previews.say(s.id, { command: "", folder: "", port: null, withFiles: true, entry: setOf(["launch:#gone"]) }), /not in the launch file/);
  await s.previews.say(s.id, { command: "", folder: "", port: null, withFiles: true, entry: setOf([id("shop"), id("admin")]) });
  await s.previews.start(s.id, "now");
  const [shop, admin] = [await comes("shop", "ready"), await comes("admin", "ready")];
  assert.match((await fetchRaw(shop.port!)).body, /page of shop/);
  assert.match((await fetchRaw(admin.port!)).body, /page of admin/);
  await s.previews.add(s.id, id("docs-site"));
  const docs = await comes("docs-site", "ready");
  assert.match((await fetchRaw(docs.port!)).body, /page of docs-site/);
  assert.match((await fetchRaw(shop.port!)).body, /page of shop/, "the others go on");
  assert.deepEqual(idsOf((await s.previews.get(s.id)).command!.entry), [id("shop"), id("admin"), id("docs-site")], "next time all three start");
  await s.previews.add(s.id, id("docs-site"));
  assert.equal(Object.keys(await parts()).length, 3, "added twice is once");

  await s.previews.part(s.id, shop.id, "stop");
  assert.equal((await parts()).shop!.state, "ended");
  const hand = await s.previews.byHand(s.id, shop.id);
  assert.deepEqual([basename(hand.cwd), hand.text], ["shop", "npm run dev"], "the user can run the same in a terminal");
  assert.equal(basename((await s.previews.byHand(s.id, null)).cwd), "shop", "nothing said: the first page");
  await assert.rejects(fetchRaw(shop.port!));
  assert.match((await fetchRaw(admin.port!)).body, /page of admin/);
  const v = await s.previews.get(s.id);
  assert.deepEqual([v.now.state, v.now.port, v.beforeIs], ["ready", admin.port, null], "another page is the one that is shown");
  await s.previews.part(s.id, shop.id, "start");
  assert.match((await fetchRaw((await comes("shop", "ready")).port!)).body, /page of shop/);
  for (const p of Object.values(await parts())) await s.previews.part(s.id, p.id, "stop");
  assert.equal((await s.previews.get(s.id)).now.state, "off", "the last one ends the preview");
});

test("picked together: one without its packages says so, the others start", async (t) => {
  const app = (name: string) => ({ [`${name}/package.json`]: JSON.stringify({ scripts: { dev: "node server.mjs" }, dependencies: { react: "1" } }), [`${name}/server.mjs`]: SERVER, [`${name}/text`]: `page of ${name}` });
  const s = await setup(t, { ...app("shop"), ...app("admin"), ".gitignore": "node_modules\npids\nmode\n" });
  s.put("shop/node_modules/react/index.js", "x", s.own);
  s.db.prepare("UPDATE threads SET workspace_kind = 'existing', worktree_path = ? WHERE id = ?").run(s.own, s.id);
  await s.previews.say(s.id, { command: "", folder: "", port: null, withFiles: true, entry: setOf(["app:shop:npm run dev", "app:admin:npm run dev"]) });
  await s.previews.start(s.id, "now");
  const part = async (name: string) => (await s.previews.get(s.id)).now.parts.find((p) => p.name === name);
  for (let i = 0; i < 400 && (await part("shop"))?.state !== "ready"; i++) await new Promise((r) => setTimeout(r, 25));
  const [shop, admin] = [await part("shop"), await part("admin")];
  assert.match((await fetchRaw(shop!.port!)).body, /page of shop/);
  assert.deepEqual([admin!.state, admin!.needs?.command], ["failed", "npm install"]);
  assert.match(admin!.problem!, /not installed yet/);
});

test("one that runs alone gets another beside it", async (t) => {
  const s = await setup(t, { "api/package.json": JSON.stringify({ scripts: { dev: "node server.mjs" }, dependencies: { react: "1" } }), "api/server.mjs": SERVER, "api/text": "page of api" });
  s.put("api/node_modules/react/index.js", "x", s.own);
  await assert.rejects(s.previews.add(s.id, "app:api:npm run dev"), /Start the preview first/);
  await s.say();
  await s.previews.start(s.id, "now");
  const first = await s.sideIs("ready");
  await s.previews.add(s.id, "app:api:npm run dev");
  for (let i = 0; i < 400 && (await s.previews.get(s.id)).now.parts[1]?.state === "starting"; i++) await new Promise((r) => setTimeout(r, 25));
  const { parts, problem } = (await s.previews.get(s.id)).now;
  assert.deepEqual([problem, parts.map((p) => p.state), parts[0]!.port], [null, ["ready", "ready"], first.now.port], parts.map((p) => p.problem).join());
  assert.match((await fetchRaw(parts[1]!.port!)).body, /page of api/);
});

test("ends with the chat, with the app, when nobody looks, and after a crash of the app", async (t) => {
  const s = await setup(t);
  const client = await TestClient.open(`ws://127.0.0.1:${s.server.port}/ws?v=${PROTOCOL_VERSION}`);
  t.after(() => client.close());
  const ask = async (method: string, params: unknown) => {
    client.send({ t: "req", id: method, method, params } as never);
    const answer = (await client.waitFor((f) => "id" in f && f.id === method && !(f as { seen?: boolean }).seen)) as { ok: boolean; seen?: boolean };
    answer.seen = true;
    assert.ok(answer.ok, JSON.stringify(answer));
  };
  await s.say();
  const start = async (from = s.previews) => (await from.start(s.id, "now"), await s.sideIs("ready", "now", from), s.pids());
  let pids = await start();
  const second = s.chat();
  await s.previews.closeOf(s.store.getThread(second));
  assert.ok(pids.every(isAlive), "another chat still uses the folder");
  await ask("thread.delete", { threadId: second });
  assert.ok(pids.every(isAlive), "another chat still uses the folder");
  await ask("thread.archive", { threadId: s.id, archived: true });
  await until(() => !pids.some(isAlive), "the end with the archive");
  const last = s.chat();
  await s.previews.start(last, "now");
  await s.sideIs("ready");
  pids = await s.pids();
  await ask("thread.delete", { threadId: last });
  await until(() => !pids.some(isAlive), "the end with the chat");
  await ask("thread.archive", { threadId: s.id, archived: false });

  // The user started it: it runs until they press Stop, no auto-end after a quiet stretch. The test moves the clock to prove the preview stays.
  let time = Date.now();
  const clock = t.mock.method(Date, "now", () => time);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const idle = new Previews({ db: s.db, store: s.store, snapshots: s.work.snapshots, changes: s.team.changes, dataDir: s.dir });
  await idle.start(s.id, "now");
  await s.sideIs("ready", "now", idle);
  pids = await s.pids();
  const later = (minutes: number) => ((time += minutes * 60_000), t.mock.timers.tick(10_000));
  later(30);
  assert.equal((await idle.get(s.id)).now.state, "ready", "half an hour and nobody looked, it still runs");
  assert.ok(pids.every(isAlive), "all its processes are still there");
  t.mock.timers.reset();
  clock.mock.restore();
  await idle.close();
  await until(() => !pids.some(isAlive), "closing the app ends it", 8000);

  pids = await start();
  await s.previews.close();
  await until(() => !pids.some(isAlive), "the end with the app");

  // Cut off: the next start finds what is left, and no stranger that has the same number now.
  const left = spawn("sleep", ["600"], { stdio: "ignore", detached: true });
  const stranger = spawn("sleep", ["600"], { stdio: "ignore", detached: true });
  t.after(() => stranger.kill("SIGKILL"));
  const started = execFileSync("ps", ["-o", "lstart=", "-p", String(left.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
  s.db.prepare("INSERT INTO preview_processes VALUES (?, ?), (?, 'Mon Jan  1 00:00:00 2001')").run(left.pid!, started, stranger.pid!);
  const gone = new Promise((r) => left.once("exit", r));
  s.previews.recover();
  await gone;
  assert.ok(isAlive(stranger.pid!));
});

test("a computer too busy to list its programs: what was known before is ended, once it can", async (t) => {
  const s = await setup(t);
  await s.say();
  await s.previews.start(s.id, "now");
  await s.sideIs("ready");
  const pids = await s.pids();
  const { PATH } = process.env;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = "/nope"; // `ps` is not found
  await s.previews.stop(s.id);
  process.env.PATH = PATH;
  await until(() => !pids.some(isAlive), "the one that cut itself loose to end too", 8000);
  assert.equal(s.db.prepare("SELECT count(*) n FROM preview_processes").get()!.n, 0);
});

test("no page in the repo is said; files without a program are shown as they are, and nothing outside of them", async (t) => {
  const s = await setup(t, { "package.json": "{}", "docs/index.html": "<h1>Hello</h1>", "docs/.hidden": "no", "docs/a.css": "a{}" });
  let v = await s.previews.get(s.id);
  assert.deepEqual([v.hasPage, v.offers[0]?.command], [true, { command: "", folder: "docs", port: null, withFiles: true }]);
  await s.say("", "docs");
  await s.previews.start(s.id, "now");
  v = await s.sideIs("ready");
  const at = (path: string) => fetchRaw(v.now.port!, path);
  assert.match((await at("/")).body, /page\.js"><\/script><h1>Hello/);
  assert.equal((await at("/a.css")).headers["content-type"], "text/css; charset=utf-8");
  for (const path of ["/../package.json", "/%2e%2e/package.json", "/.hidden", "/nope", "/..%2f..%2fown%2f.env.local"]) assert.equal((await at(path)).status, 404, path);
  rmSync(join(s.dir, "docs"), { recursive: true });
  assert.deepEqual([(await s.previews.get(s.id)).hasPage], [false]);
  await assert.rejects(s.say("npm run dev", "../x"), /named from the top folder/);
  await assert.rejects(s.say("npm run dev", "nope"), /no folder nope/);
  await assert.rejects(s.say("npm run dev && rm x"), /without &/);
});

test("the command: words, quotes, and how each program is told the port", (t) => {
  assert.deepEqual(wordsOf(`a "b c" 'd e'f  g`), ["a", "b c", "d ef", "g"]);
  for (const bad of ["a | b", "a; b", "a $(b)", "a `b`", "a > b", 'a "b', "a\nb"]) assert.throws(() => wordsOf(bad), bad);
  const dir = mkdtempSync(join(tmpdir(), "z7-command-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (path: string, text: string) => (mkdirSync(dirname(join(dir, path)), { recursive: true }), writeFileSync(join(dir, path), text));
  put("package.json", JSON.stringify({ scripts: { dev: "vite", both: "concurrently vite api", next: "next dev", api: "tsx watch api.ts", start: "react-scripts start" } }));
  const port = (command: string) => withPort(command, dir, 5000).join(" ");
  assert.deepEqual(["npm run dev", "pnpm dev", "pnpm run next", "npm run both", "npm run api", "npm start", "npx vite", "x --at {port}"].map(port), ["npm run dev -- --port 5000", "pnpm dev --port 5000", "pnpm run next -p 5000", "npm run both", "npm run api", "npm start", "npx vite --port 5000", "x --at 5000"]);
  put("vite.config.ts", "export default { server: { proxy: { '/api': 'http://127.0.0.1:4310' }, port: 5310 } }");
  assert.deepEqual(["npm run dev", "npm run next", "npm run api", "next dev -p 3111", "npm start"].map((c) => usualPort(c, dir)), [5310, 3000, null, 3111, 3000]);
  put("apps/web/package.json", JSON.stringify({ scripts: { dev: "next dev", start: "next start" } }));
  put("pnpm-lock.yaml", "");
  put("package.json", JSON.stringify({ scripts: { dev: "tsx watch api.ts" } }));
  assert.deepEqual(guessCommands(dir, ["package.json", "apps/web/package.json"]).guesses.map((g) => `${g.folder}: ${g.command}`), ["apps/web: pnpm run dev", "apps/web: pnpm run start", ": pnpm run dev"]);
  assert.equal(guessCommands(dir, ["package.json"]).hasPage, false);
});

test("the way to the page: only ours, no way out, its rules keep working, live connections go through", async (t) => {
  const seen: Record<string, unknown>[] = [];
  let answer: { status?: number; headers: Record<string, string | string[]>; body: string } = { headers: {}, body: "" };
  const up = createServer((q, r) => (seen.push({ ...q.headers }), r.writeHead(answer.status ?? 200, answer.headers).end(answer.body)));
  up.on("upgrade", (q, socket) => (seen.push({ ...q.headers }), socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n"), socket.pipe(socket)));
  await new Promise<void>((r) => up.listen(0, "127.0.0.1", r));
  const upPort = (up.address() as { port: number }).port;
  const proxy = await startProxy([]);
  t.after(async () => (await proxy.close(), up.closeAllConnections(), up.close()));
  const host = `127.0.0.1:${proxy.port}`;
  assert.match((await fetchRaw(proxy.port)).body, /One moment[\s\S]*starting/);
  proxy.to({ host: "127.0.0.1", port: upPort });
  assert.equal((await fetchRaw(proxy.port, "/", { host: `evil.test:${proxy.port}` })).status, 403);

  answer = { headers: { "content-type": "text/html", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'" }, body: "<html><head lang=en>é</head>" };
  let r = await fetchRaw(proxy.port, "/", { origin: `http://${host}`, referer: `http://${host}/a`, "if-none-match": "x" });
  assert.deepEqual([r.headers["x-frame-options"], r.headers["content-security-policy"]], [undefined, `default-src 'self'; script-src 'self' 'unsafe-inline' http://${host}/__z7/page.js, frame-ancestors http://127.0.0.1:* http://localhost:*`]);
  assert.match(r.body, /<head lang=en><script src="\/__z7\/page\.js"><\/script>é/);
  const got = seen.at(-1)!;
  assert.deepEqual([got.host, got.origin, got.referer, got["if-none-match"]], [`localhost:${upPort}`, `http://localhost:${upPort}`, `http://localhost:${upPort}/a`, undefined]);
  answer.headers["content-security-policy"] = "script-src 'nonce-abc' 'strict-dynamic'";
  assert.match((await fetchRaw(proxy.port)).body, /page\.js" nonce="abc"/);
  // One that knows its scripts by name gets a name for ours; one that would lock itself in does not.
  answer.headers["content-security-policy"] = "script-src 'strict-dynamic' 'sha256-abc='; sandbox allow-scripts";
  const strict = await fetchRaw(proxy.port);
  const name = /page\.js" nonce="([^"]+)"/.exec(strict.body)![1];
  assert.equal(strict.headers["content-security-policy"], `script-src 'strict-dynamic' 'sha256-abc=' http://${host}/__z7/page.js 'nonce-${name}', frame-ancestors http://127.0.0.1:* http://localhost:*`);
  answer = { headers: { "content-type": "application/json", "x-a": "1" }, body: "{}" };
  assert.deepEqual([(await fetchRaw(proxy.port)).body, (await fetchRaw(proxy.port)).headers["x-a"]], ["{}", "1"]);

  answer = { status: 302, headers: { location: `http://localhost:${upPort}/in?a=1` }, body: "" };
  assert.equal((await fetchRaw(proxy.port)).headers.location, "/in?a=1");
  answer.headers.location = "https://login.example.com/<x>";
  r = await fetchRaw(proxy.port);
  assert.deepEqual([r.status, r.headers.location], [200, undefined]);
  assert.match(r.body, /leads out of this computer[\s\S]*login\.example\.com\/&#60;x&#62;/);

  const echo = await new Promise<string>((done) => {
    const c = connect(proxy.port, "127.0.0.1", () => c.write(`GET /live HTTP/1.1\r\nhost: ${host}\r\norigin: http://${host}\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n`));
    c.on("data", (d) => (d.toString().includes("101") ? c.write("hello") : (c.destroy(), done(d.toString()))));
  });
  assert.deepEqual([echo, seen.at(-1)!.origin], ["hello", `http://localhost:${upPort}`]);
});

test("Claude looks at the page: a picture, its errors, and only pages of the repo", { skip: browserPath() === null && "no browser here" }, async (t) => {
  const s = await setup(t);
  s.put("text", "<h1 style='width:900px'>Hi</h1><script>setTimeout(()=>{throw new Error('broken')})</script>");
  const tool = lookTool(s.previews, s.id);
  await assert.rejects(tool.run({ page: "/", width: "wide" }), /has not said yet how/);
  await s.say();
  const seen = (await tool.run({ page: "/a", width: "phone" })) as { text: string; jpeg: string };
  assert.match(seen.text, /^\/a at 390 pixels wide\. Title: "x"\.\nIt is wider than the screen[^\n]*\nErrors in the page:\n- Error: broken/);
  assert.equal(Buffer.from(seen.jpeg, "base64").subarray(0, 2).toString("hex"), "ffd8");
  // The page asks its own server by the address it has outside of the preview.
  s.put("package.json", JSON.stringify({ scripts: { dev: "node server.mjs --port 4999" } }));
  s.put("text", "<script>fetch('http://localhost:4999/x').then((r) => r.text()).then((t) => (document.title = t.slice(0, 9)))</script>");
  await s.previews.stop(s.id);
  assert.match(((await tool.run({ page: "/", width: "wide" })) as { text: string }).text, /Title: "<!doctype"\.\nNo errors/);
  for (const page of ["https://example.com", "//example.com", "x"]) await assert.rejects(tool.run({ page, width: "wide" }), /Other addresses are not opened/);
  s.put("mode", "fails");
  await s.previews.stop(s.id);
  await assert.rejects(tool.run({ page: "/", width: "wide" }), /did not start[\s\S]*no database/);
});

test("Claude uses the page: types, picks, presses, and hears where it got stuck", { skip: browserPath() === null && "no browser here" }, async (t) => {
  const s = await setup(t);
  s.put("text", `<title>Shop</title><label>Name <input id=n></label><label>Size<select id=z><option>Small<option>Large</select></label><button disabled>Pay</button><button onclick="document.getElementById('o').textContent='Hello '+n.value+', '+z.value">Save it</button><p id=o></p><a href="https://example.com/">Away</a>
<input placeholder="Search" onkeydown="if(event.key==='Enter')document.title='Found '+this.value">`);
  await s.say();
  const tool = usePageTool(s.previews, s.id);
  assert.equal(tool.changes, true, "so the chat's mode decides whether the user is asked");
  const use = async (steps: unknown, page = "/") => (await tool.run({ page, steps } as never)) as { text: string; jpeg: string };
  const good = await use([{ do: "type", on: "Name", text: "Ada" }, { do: "type", on: "Size", text: "large" }, { do: "click", on: "save it" }, { do: "see", text: "Hello Ada, Large" }, { do: "type", on: "Search", text: "hat" }, { do: "press", text: "Enter" }]);
  assert.match(good.text, /^All 6 steps done\.\nNow at \/\. Title: "Found hat"\.\nNo errors in the page\.\nThe page says:\n[\s\S]*Hello Ada, Large/);
  assert.equal(Buffer.from(good.jpeg, "base64").subarray(0, 2).toString("hex"), "ffd8");
  assert.match((await use([{ do: "click", on: "Buy" }])).text, /^Stopped at step 1 of 1: “Buy” was not found\. What is there: [^\n]*Save it/);
  assert.match((await use([{ do: "click", on: "Pay" }])).text, /switched off/);
  assert.match((await use([{ do: "type", on: "Name", text: "x" }, { do: "see", text: "Goodbye" }])).text, /^Stopped at step 2 of 2: “Goodbye” is not on the page/);
  assert.match((await use([{ do: "go", text: "/b" }])).text, /Now at \/b\./);
  await assert.rejects(use([{ do: "go", text: "//example.com" }]), /Step 1: /);
  await assert.rejects(use([{ do: "press", text: "F13" }]), /Step 1: /);
  await assert.rejects(use([]), /at least one/);
});
