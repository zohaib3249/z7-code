// A whole project of several repos: started together from its launch file, each with its own packages, and nothing ever opens a window.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PreviewView } from "../../../shared/work.ts";
import { shopLike } from "../test/shopLike.ts";
import { until } from "../test/fakeClaude.ts";
import { startTestServer } from "../test/wsHarness.ts";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const body = (port: number, path = "/") => new Promise<string>((done, no) => get({ host: "127.0.0.1", port, path, headers: { accept: "text/html" } }, (r) => { let t = ""; r.on("data", (d) => (t += d)).on("end", () => done(t)); }).on("error", no));
const free = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });

async function setup(t: TestContext, how: Parameters<typeof shopLike>[1] = {}) {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-project-")));
  const be = how.be ?? (await free());
  const shop = shopLike(top, { ...how, be });
  const project = s.store.createProject({ title: "shop", rootPath: shop.root });
  const id = s.store.createThread({ projectId: project.id, model: "m", runtimeMode: "approval-required", mode: "auto", workspaceKind: "existing", worktreePath: shop.root }).id;
  const { previews } = s.work;
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const when = async (is: (v: PreviewView) => boolean, words: string) => {
    let v!: PreviewView;
    for (let i = 0; i < 400; i++) {
      v = await previews.get(id);
      if (is(v)) return v;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never: ${words}\n${JSON.stringify(v.now, null, 1)}`);
  };
  const pick = async (name: string) => {
    const offer = (await previews.get(id)).offers.find((o) => o.name === name)!;
    await previews.say(id, offer.command);
  };
  const known = new Set<number>();
  /** What was started and still runs. */
  const left = () => {
    s.work.programs.look();
    for (const { pid } of s.db.prepare("SELECT pid FROM preview_processes").all() as { pid: number }[]) known.add(pid);
    return [...known].filter(isAlive);
  };
  return { ...s, ...shop, top, be, id, previews, when, pick, left, part: (v: PreviewView, name: string) => v.now.parts.find((p) => p.name === name)! };
}

test("all apps: each with its own Python or node_modules, one start, one stop, output of each; secrets stay out of it", async (t) => {
  const s = await setup(t);
  const first = await s.previews.get(s.id);
  assert.deepEqual([first.command, first.auto, first.offers[0]!.name], [null, false, "All apps"]);
  assert.deepEqual(first.offers[0]!.programs.map((p) => p.uses), ["shop-be/.venv", "shop-be/.venv", "shop-fe/node_modules"]);
  assert.match(first.aside.join(), /1 only joins a program that runs already, 1 needs something only the editor knows/);
  await s.pick("All apps");
  assert.equal((await s.previews.get(s.id)).auto, true, "started once, it is remembered for the repo");
  await s.previews.start(s.id, "now");
  const v = await s.when((x) => x.now.parts.length === 3 && x.now.parts.every((p) => p.state === "ready" || (p.state === "running" && p.lines.length > 1)), "all three to run");
  assert.deepEqual(v.now.parts.map((p) => [p.name, p.state, p.page]), [["shop-fe", "ready", true], ["Django", "ready", true], ["Worker", "running", false]]);
  assert.equal(v.now.port, v.now.parts[0]!.port, "the page of the project is the one that is shown");
  assert.match(await body(v.now.port!), /Shop front/);
  assert.match(s.part(v, "Django").lines.join("\n"), new RegExp(`runserver 0\\.0\\.0\\.0:${s.be}\\ndjango with tiny 1\\.0-be in ${s.root}/shop-be/\\.venv key •••`));
  assert.match(s.part(v, "Worker").lines.join("\n"), /celery worker with tiny 1\.0-be key ••• place shop\/\/x/);
  assert.doesNotMatch(JSON.stringify(v), /very-secret/);
  // The page asks the backend at its fixed port, through its own address: nothing has to be let in.
  assert.match(await body(v.now.port!, `/__z7/at/${s.be}/api?x=1`), /^<html>.*django 1\.0-be from .*\/api\?x=1/);
  assert.match(await body(v.now.port!, "/__z7/at/22/"), /Shop front/, "no other port of this computer");
  // Three programs, and one that a program started.
  assert.ok(s.left().length >= 4);
  await s.previews.stop(s.id);
  await until(() => s.left().length === 0, "all to end");
  assert.equal(s.db.prepare("SELECT count(*) n FROM preview_processes").get()!.n, 0);
});

test("a start with a step before it, like F5 in an editor: one press runs the step, then the programs; its pages are there too, no window opens, and all ends together", async (t) => {
  const s = await setup(t);
  s.put("web/package.json", "{}");
  s.put("web/index.html", "<h1>Front of the step</h1>");
  await s.pick("Prep + Django + Worker");
  await assert.rejects(s.previews.step(s.id), /Start the programs first/);
  let v = await s.previews.get(s.id);
  assert.deepEqual([v.step, v.auto], ["Prep", false], "never by itself");
  assert.match(((await s.previews.address(s.id)) as { problem: string }).problem, /user has to start this/, "nor by an agent");
  const windows = () => execFileSync("ps", ["-axo", "command="], { encoding: "utf8" }).split("\n").filter((l) => /\/(Terminal|iTerm2)\.app\/Contents\/MacOS|window-was-opened/.test(l)).length;
  const before = windows();
  await s.previews.start(s.id, "now");
  v = await s.when((x) => x.now.parts.some((p) => p.name === "web" && p.state === "ready") && s.part(x, "Django")?.state === "ready" && s.part(x, "Worker").lines.length > 1, "all of it");
  assert.match(s.part(v, "Prep").lines.join("\n"), /prep begins[\s\S]*prep done/);
  assert.equal(s.part(v, "Prep").state, "ended");
  assert.match(await body(s.part(v, "web").port!), /Front of the step/);
  assert.equal(v.now.port, s.part(v, "web").port, "the app's page is shown first");
  assert.match(await body(v.now.port!, `/__z7/at/${s.be}/api`), /django/, "and finds the backend");
  assert.match(v.now.notes.join(), /Prep wanted to open .*Terminal.*That was held back/);
  for (const what of ["Terminal", "iTerm2", "VS Code", "a page in the browser"]) assert.ok(v.now.notes.join().includes(what), what);
  assert.equal(windows(), before, "no window");
  const tunnel = Number(readFileSync(join(s.root, "prep.pid"), "utf8"));
  assert.ok(isAlive(tunnel), "what it left running is what it is for");
  assert.ok(s.left().includes(tunnel));
  await s.previews.stop(s.id);
  await until(() => !isAlive(tunnel) && s.left().length === 0, "all to end");

  // It fails: said, and the programs start all the same. Then once more.
  s.put("prep-fails", "");
  await s.previews.start(s.id, "now");
  v = await s.when((x) => s.part(x, "Django")?.state === "ready", "the program");
  assert.deepEqual([s.part(v, "Prep").state, s.part(v, "Prep").problem?.slice(0, 29)], ["failed", "This step ended with an error"]);
  rmSync(join(s.root, "prep-fails"));
  await s.previews.step(s.id);
  await s.when((x) => s.part(x, "Prep")?.state === "ended" && s.part(x, "web")?.state === "ready", "the step to work");
});

test("a page that only a step starts and that goes on running, as for a browser entry of an editor", async (t) => {
  const s = await setup(t);
  s.put("web/package.json", "{}");
  s.put("web/index.html", "<h1>Kept by a watcher</h1>");
  s.put(".vscode/launch.json", JSON.stringify({ configurations: [{ name: "Chrome", type: "chrome", request: "launch", url: "http://localhost:3999", preLaunchTask: "serve" }] }));
  s.put(".vscode/tasks.json", JSON.stringify({ tasks: [{ label: "serve", type: "shell", command: "echo is-there; exec python3 -m http.server --bind 127.0.0.1 0", options: { cwd: "${workspaceFolder}/web" }, isBackground: true, problemMatcher: { background: { endsPattern: "is-there" } } }] }));
  await s.pick("Chrome");
  await s.previews.start(s.id, "now");
  const v = await s.when((x) => s.part(x, "web")?.state === "ready", "its page");
  assert.match(await body(v.now.port!), /Kept by a watcher/);
  assert.equal(s.part(v, "serve").state, "ended");
  assert.match((await s.previews.byHand(s.id, "step")).text, /^echo is-there; exec python3/);
  await s.previews.stop(s.id);
  await until(() => s.left().length === 0, "it to end");
});

test("a port that is taken: it moves and says who asks there; one program that fails is said and the others go on", async (t) => {
  const s = await setup(t);
  const other = createServer((_, r) => r.end("not this one")).listen(s.be, "127.0.0.1");
  t.after(() => other.close());
  await s.pick("All apps");
  s.put("shop-be/.venv/bin/../celery-off", "");
  execFileSync("sh", ["-c", `echo 'import nothing_like_this' > "$(ls -d '${s.root}'/shop-be/.venv/lib/*/site-packages)/celery.py"`]);
  await s.previews.start(s.id, "now");
  const v = await s.when((x) => x.now.state === "ready" && x.now.parts.every((p) => p.state !== "starting" && p.state !== "running"), "the others");
  assert.match(v.now.notes.join(), new RegExp(`Port ${s.be} is in use by another program, so Django runs at port \\d+ for now\\. shop-fe has port ${s.be} written in its settings`));
  assert.deepEqual([s.part(v, "Worker").state, s.part(v, "Worker").problem], ["failed", "Worker needs the Python package “nothing_like_this”, which is not in shop-be/.venv. It can be installed now."]);
  assert.match(v.now.needs!.command, /-m pip install -r requirements\.txt/);
  assert.match(await body(v.now.port!, `/__z7/at/${s.be}/api`), /django/, "in the page it is still found");
});

test("packages that are missing: said for which app, nothing is installed without a click; several Pythons are asked about", async (t) => {
  const s = await setup(t, { others: false });
  rmSync(join(s.root, "shop-be/.venv"), { recursive: true });
  rmSync(join(s.root, "shop-fe/node_modules"), { recursive: true });
  let v = await s.previews.get(s.id);
  const app = (name: string) => v.offers.find((o) => o.name === name)!.programs[0]!.needs;
  assert.deepEqual([app("shop-be")?.command, app("shop-fe")?.command], ["python3 -m venv .venv, then .venv/bin/python -m pip install -r requirements.txt", "npm install"]);
  await s.pick("shop-fe");
  await s.previews.start(s.id, "now");
  v = await s.when((x) => x.now.state === "failed", "the end");
  assert.match(v.now.problem!, /^shop-fe needs packages that are not installed yet\. They go into shop-fe\/node_modules/);
  assert.deepEqual([v.now.needs?.command, existsSync(join(s.root, "shop-fe/node_modules"))], ["npm install", false]);
  await s.previews.start(s.id, "now", true);
  v = await s.when((x) => x.now.state === "failed" || x.now.state === "ready", "the install");
  assert.match(v.now.lines.join("\n"), /\$ npm install/);

  // All apps without the one that was never installed: named before the start and while the others run.
  const some = await setup(t);
  rmSync(join(some.root, "shop-fe/node_modules"), { recursive: true });
  assert.match((await some.previews.get(some.id)).offers.find((o) => o.name === "All apps")!.without.join("\n"), /shop-fe\. The packages are not installed yet[\s\S]*dash and Beat/);
  await some.pick("All apps");
  await some.previews.start(some.id, "now");
  v = await some.when((x) => x.now.state === "ready", "the others to run");
  assert.deepEqual([v.now.parts.map((p) => p.name), v.now.notes.filter((n) => n.startsWith("Started without shop-fe: ")).length], [["Django", "Worker"], 1]);

  const two = await setup(t);
  await two.previews.say(two.id, { command: "python seed.py", folder: "scripts", port: null, withFiles: true });
  v = await two.previews.get(two.id);
  assert.deepEqual([v.asks?.folder, v.asks?.choices.map((c) => c.id), v.auto], ["scripts", ["dash/.venv", "shop-be/.venv", "-"], false]);
  await assert.rejects(two.previews.start(two.id, "now"), /Pick first which Python scripts uses/);
  two.previews.sayPython(two.id, "scripts", "dash/.venv");
  v = await two.previews.get(two.id);
  assert.deepEqual([v.asks, v.auto, v.pythons.map((p) => p.picked)], [null, true, ["dash/.venv"]]);
  await two.previews.start(two.id, "now");
  v = await two.when((x) => x.now.state === "failed", "its end");
  assert.match(v.now.lines.join("\n"), /seed 2\.0-dash/);
});

test("in a copy without the code of an inner repo nothing is started, and what was started before falls back to what is there", async (t) => {
  const s = await setup(t);
  const copy = join(s.top, "copy");
  s.git("worktree", "add", "-q", "-b", "b", copy);
  const chat = s.store.createThread({ projectId: s.store.getThread(s.id)!.projectId, model: "m", runtimeMode: "approval-required", mode: "auto", workspaceKind: "existing", worktreePath: copy }).id;
  await s.previews.say(s.id, { command: "npm run start", folder: "shop-fe", port: null, withFiles: true });
  const v = await s.previews.get(chat);
  assert.deepEqual([v.command, v.auto], [null, false]);
  assert.match(v.aside.join("\n"), /shop-fe is not in this chat's copy.*It is a repo of its own[\s\S]*Pick how to start it below/);
  assert.ok(v.offers.every((o) => !o.programs.some((p) => p.folder.startsWith("shop-"))), "only what is here is offered");
  await assert.rejects(s.previews.start(chat, "now"), /shop-fe is not in this chat's copy/);
  assert.equal((await s.previews.get(chat)).now.state, "off");
});
