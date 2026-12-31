import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { CodeMap } from "./codeMap.ts";
import type { CodeMapMethods } from "../../../shared/codemap.ts";
import { registerCodeMapMethods } from "./methods.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { MapStore, shapeOf } from "./store.ts";
import { groupsOf } from "./groups.ts";
import { View } from "./view.ts";
import { realPath } from "../lib/realPath.ts";
import { CODE_MAP_LINE, codeMapTool } from "./tool.ts";

const FILES = {
  ".gitignore": "node_modules/\n.venv/\nbuilt/\n",
  "package.json": '{"dependencies":{"react":"19"}}',
  "src/money.ts": "/** Adds the tax. */\nexport function withTax(n: number) { return n * 2; }\nexport function unused() {}\n",
  "src/index.ts": 'export { withTax as taxed } from "./money.ts";\n',
  "src/Bill.tsx": 'import { taxed } from "./index.ts";\nexport function Bill() { return <b>{taxed(1)}</b>; }\n',
  "src/bill.test.ts": 'import { withTax } from "./money.ts";\ntest("tax", () => { withTax(1); });\n',
  "node_modules/x/index.js": "export function fromOutside() {}\n",
  ".venv/lib/y.py": "def from_venv(): pass\n",
  "built/out.js": "function built() {}\n",
};

function home(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "z7-map-"));
  const repo = join(root, "shop");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "pipe" });
  for (const [p, text] of Object.entries(FILES)) put(p, text);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "first");
  const on = { is: true };
  const closed = new Set<string>();
  const map = new CodeMap({ file: join(root, "map.db"), isOn: () => on.is, repos: () => [{ title: "shop", path: repo }], tell: () => {} });
  t.after(() => {
    map.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const tool = codeMapTool({ map, here: () => ({ title: "shop", folder: repo }), others: () => [{ title: "copy", folder: join(root, "copy") }], linked: () => [], mayRead: (p) => !closed.has(p) });
  const ask = async (given: Record<string, string>) => String(await tool.run(given, "1", undefined));
  return { root, repo, put, git, map, ask, on, closed };
}

test("only the repo's own files are in it, and names are followed through other files", async (t) => {
  const { ask } = home(t);
  const all = await ask({ do: "overview" });
  assert.match(all, /^4 files of code/);
  assert.match(all, /Made with React/);
  assert.match(await ask({ do: "show", name: "withTax" }), /Adds the tax[\s\S]*Used here:\nsrc\/Bill\.tsx:2 Bill calls it/);
  await assert.rejects(ask({ do: "show", name: "fromOutside" }), /Nothing is called/);
  await assert.rejects(ask({ do: "show", name: "from_venv" }), /Nothing is called/);
  assert.match(await ask({ do: "reach", name: "withTax" }), /Tests that reach it:\nsrc\/bill\.test\.ts/);
  assert.match(await ask({ do: "uses", name: "unused" }), /^Nothing in this code uses unused/);
  assert.match(await ask({ do: "find", words: "tax" }), /^src\/money\.ts:2 function: /);
});

test("what is changed, renamed, deleted or ignored later is right in the next answer", async (t) => {
  const { ask, put, repo, map } = home(t);
  await ask({ do: "overview" });
  put("src/money.ts", "export function withDuty(n: number) { return n; }\n");
  await assert.rejects(ask({ do: "show", name: "unused" }), /Nothing is called/);
  assert.match(await ask({ do: "show", name: "withDuty" }), /src\/money\.ts:1/);
  renameSync(join(repo, "src/money.ts"), join(repo, "src/duty.ts"));
  assert.match(await ask({ do: "show", name: "withDuty" }), /^src\/duty\.ts:1/);
  rmSync(join(repo, "src/duty.ts"));
  await assert.rejects(ask({ do: "show", name: "withDuty" }), /Nothing is called/);
  put(".gitignore", `${FILES[".gitignore"]}src/Bill.tsx\n`);
  execFileSync("git", ["rm", "-q", "--cached", "src/Bill.tsx"], { cwd: repo });
  await assert.rejects(ask({ do: "show", name: "Bill" }), /Nothing is called/);
  map.store.sweep();
  assert.deepEqual(map.store.all("SELECT name FROM symbols WHERE name IN ('withTax', 'withDuty', 'unused', 'Bill')"), []);
});

test("after a start nothing is read again, and the page doesn't say that something changed", async (t) => {
  const { ask, map, root, repo } = home(t);
  await ask({ do: "overview" });
  const before = map.changedAt(repo);
  map.stop();
  const next = new CodeMap({ file: join(root, "map.db"), isOn: () => true, repos: () => [{ title: "shop", path: repo }], tell: () => {} });
  await next.view(repo);
  assert.ok(before !== null);
  assert.equal(next.changedAt(repo), before);
  next.stop();
});

test("after an update of the app what older readers saw is thrown away", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "map-shape-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "read.ts"), "one");
  const before = shapeOf(dir);
  assert.equal(shapeOf(dir), before);
  writeFileSync(join(dir, "read.test.ts"), "a test reads nothing");
  assert.equal(shapeOf(dir), before);
  writeFileSync(join(dir, "read.ts"), "two");
  assert.notEqual(shapeOf(dir), before);

  const file = join(dir, "codemap.db");
  const left = (change?: string) => {
    const store = new MapStore(file);
    if (change === "add") store.folder("/repo");
    const n = store.folders().length;
    store.close();
    return n;
  };
  assert.equal(left("add"), 1);
  assert.equal(left(), 1, "the same readers: kept");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA user_version = 3");
  db.close();
  assert.equal(left(), 0, "other readers: gone");
});

test("a copy of the repo is there at once, has its own changes, and goes when its folder is gone", async (t) => {
  const { ask, git, root, map } = home(t);
  await ask({ do: "overview" });
  const read = () => map.store.all<{ n: number }>("SELECT COUNT(*) AS n FROM blobs")[0]!.n;
  const before = read();
  const copy = join(root, "copy");
  git("worktree", "add", "-q", copy, "-b", "work");
  assert.match(await ask({ do: "show", name: "withTax", repo: "copy" }), /^In .*copy:\nsrc\/money\.ts:2/);
  assert.equal(read(), before, "the same files were read again");
  writeFileSync(join(copy, "src/new.ts"), "export function onlyHere() {}\n");
  assert.match(await ask({ do: "show", name: "onlyHere", repo: "copy" }), /^In .*copy:\nsrc\/new\.ts/);
  await assert.rejects(ask({ do: "show", name: "onlyHere" }), /Nothing is called/);
  assert.equal(map.store.folders().length, 2);
  map.leave(copy);
  assert.equal(map.store.folders().length, 1);
  assert.match(await ask({ do: "show", name: "withTax" }), /Adds the tax/);
});

test("the start of a chat: short, the same for the whole chat, and nothing when it is off", async (t) => {
  const { map, repo, put, ask, on } = home(t);
  assert.equal(map.startText("early", repo, repo), "", "not read yet");
  await ask({ do: "overview" });
  const text = map.startText("a", join(repo, "not-there-yet"), repo);
  assert.match(text, /4 files of code/);
  put("src/more.ts", "export const more = () => 1;\n");
  await map.again(repo);
  assert.equal(map.startText("a", null, repo), text);
  assert.match(map.startText("b", null, repo), /5 files of code/);
  on.is = false;
  assert.equal(map.startText("c", null, repo), "");
});

test("code that a guardrail closes is not shown, files with keys are not in it, wrong questions say what to do", async (t) => {
  const { ask, closed, repo, put } = home(t);
  closed.add(join(repo, "src/money.ts"));
  const said = await ask({ do: "code", name: "withTax" });
  assert.match(said, /closed to you by a guardrail/);
  assert.doesNotMatch(said, /n \* 2/);
  put(".env.ts", "export const KEY = 'made up';\n");
  assert.doesNotMatch(await ask({ do: "overview", path: "." }), /\.env/);
  await assert.rejects(ask({ do: "jump" }), /`do` is one of/);
  await assert.rejects(ask({ do: "show" }), /Give `name`/);
  await assert.rejects(ask({ do: "overview", repo: "nope" }), /There are: shop, copy/);
});

test("every chat of a repo knows the map and starts with what is there; helpers know it too; switched off, nobody does", async (t) => {
  const h = rulesHome(t);
  t.after(() => h.team.codeMap.stop());
  const folder = join(h.dir, "demo-rewards");
  mkdirSync(join(folder, "src"), { recursive: true });
  writeFileSync(join(folder, "src/pay.py"), 'def pay(user):\n    """Pays once a day."""\n');
  execFileSync("git", ["init", "-q"], { cwd: folder });
  await h.team.codeMap.view(folder);
  const chat = () => h.store.createThread({ projectId: h.project.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: folder, title: "Work" });
  const told = h.team.skillsFor(chat());
  assert.match(told.instructions, /# The code here\n2 files of code: Python 2/);
  assert.ok(told.instructions.includes(CODE_MAP_LINE));
  assert.ok(told.agent!.helpers.filter((a) => a.uses.includes("read") && !a.repo).every((a) => a.prompt.includes(CODE_MAP_LINE) && a.prompt.includes("# The code here")));
  h.team.settings.update({ codeMap: false });
  assert.ok(!h.team.skillsFor(chat()).instructions.includes("code_map"));
});

test("what happened to files is written down: new, changed with which parts, moved, gone", async (t) => {
  const { ask, put, repo, map } = home(t);
  await ask({ do: "overview" });
  const news = () => map.store.news(map.store.folders()[0]!.id, 10).map(({ at: _, ...n }) => n);
  assert.deepEqual(news(), [], "the first look is no change");
  const none = { was: null, added: [], changed: [], gone: [] };
  put("src/money.ts", "/** Adds the tax. */\nexport function withTax(n: number) { return n * 3; }\nexport class Till { open() {} }\n");
  await ask({ do: "overview" });
  assert.deepEqual(news(), [{ ...none, path: "src/money.ts", kind: "changed", added: ["Till", "Till.open"], changed: ["withTax"], gone: ["unused"] }]);
  renameSync(join(repo, "src/money.ts"), join(repo, "src/till.ts"));
  await ask({ do: "overview" });
  assert.deepEqual(news()[0], { ...none, path: "src/till.ts", kind: "moved", was: "src/money.ts" });
  rmSync(join(repo, "src/Bill.tsx"));
  put("src/fresh.py", "def fresh(): pass\n");
  await ask({ do: "overview" });
  assert.deepEqual(news().slice(0, 2).sort((a, b) => a.kind.localeCompare(b.kind)), [{ ...none, path: "src/Bill.tsx", kind: "gone", gone: ["Bill"] }, { ...none, path: "src/fresh.py", kind: "new", added: ["fresh"] }]);
});

test("a change is noticed by itself, without anybody asking", async (t) => {
  const { ask, put, map } = home(t);
  await ask({ do: "overview" });
  const seen = () => map.store.all<{ n: number }>("SELECT COUNT(*) AS n FROM symbols WHERE name = 'byItself'")[0]!.n;
  for (let i = 0; i < 60 && seen() === 0; i++) {
    // The first moments of a watcher may miss one.
    if (i % 15 === 0) put("src/self.ts", `export function byItself() { return ${i}; }\n`);
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(seen() > 0);
});

test("a damaged file of the map is made anew, and one that can't be made stops no chat", async (t) => {
  const { root, repo } = home(t);
  const file = join(root, "bad.db");
  writeFileSync(file, "this is no database, and it is long enough to be looked at as one".repeat(50));
  const map = new CodeMap({ file, isOn: () => true, repos: () => [], tell: () => {} });
  assert.equal((await map.view(repo)).view.files.size, 4);
  map.stop();
  writeFileSync(join(root, "in-the-way"), "");
  const none = new CodeMap({ file: join(root, "in-the-way", "map.db"), isOn: () => true, repos: () => [], tell: () => {} });
  t.mock.method(console, "error", () => {});
  assert.equal(none.startText("a", repo, repo), "");
  none.stop();
});

test("the page gets the files with their links, one file, and one part with who uses it", async (t) => {
  const { map, repo } = home(t);
  const registry = new MethodRegistry();
  registerCodeMapMethods(registry, map, { places: async () => [{ path: repo, repo: "shop", branch: "main", here: true, main: true, chats: [], threadId: "t", linked: null, together: [] }], linked: () => [], choices: () => [], link: () => {} });
  const call = async <M extends keyof CodeMapMethods>(method: M, params: CodeMapMethods[M]["params"]) => {
    const said = await registry.call(method, params);
    if (!said.ok) throw new Error(said.error.message);
    return said.result as CodeMapMethods[M]["result"];
  };
  const all = await call("codemap.get", { threadId: "t", path: repo });
  assert.deepEqual(all.files.map((f) => f.path), ["src/Bill.tsx", "src/bill.test.ts", "src/index.ts", "src/money.ts"]);
  assert.deepEqual(all.links.map(([a, b]) => `${all.files[a]!.path} ${all.files[b]!.path}`).sort(), ["src/Bill.tsx src/index.ts", "src/bill.test.ts src/money.ts", "src/index.ts src/money.ts"]);
  const file = await call("codemap.file", { threadId: "t", path: repo, file: "src/money.ts" });
  assert.deepEqual([file.parts.map((p) => p.name), file.usedBy], [["withTax", "unused"], ["src/bill.test.ts", "src/index.ts"]]);
  const one = await call("codemap.part", { threadId: "t", path: repo, file: "src/money.ts", name: "withTax", line: 9 });
  assert.match(one.code, /^export function withTax/);
  assert.deepEqual(one.users.map((u) => [u.file, u.by?.name ?? null, u.sure]).sort(), [["src/Bill.tsx", "Bill", true], ["src/bill.test.ts", null, true]]);
  assert.equal((await call("codemap.find", { threadId: "t", path: repo, words: "tax" })).parts[0]!.name, "withTax");
  await assert.rejects(call("codemap.get", { threadId: "t", path: "/etc" }), /not there any more/);
  await assert.rejects(call("codemap.file", { threadId: "t", path: repo, file: "../secret.ts" }), /not there/);
});

test("the APIs by their address, and nothing in an answer that was not asked for", async (t) => {
  const { ask, put } = home(t);
  put("api/app.py", 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/api/bills/{id}")\ndef bill(id: int):\n    """One bill."""\n    return secret_sum(id)\n\nclass Bill(BaseModel):\n    n: int\n');
  put("src/load.ts", 'export const load = (id: number) => fetch(`/api/bills/${id}`);\n');
  const all = await ask({ do: "overview" });
  assert.match(all, /What is in it: data shapes 1, components 1\./);
  assert.match(all, /APIs, 1 in all, 1 of them asked for by other code here: \/api\/bills \(1\)\./);
  assert.doesNotMatch(all, /money\.ts|secret_sum/, "no files, no code");
  assert.match(await ask({ do: "apis" }), /^GET \/api\/bills\/\{id\} → bill \(api\/app\.py:4\) — One bill\.\nasked by: load \(src\/load\.ts:1\)$/);
  assert.match(await ask({ do: "apis", words: "GET /api/bills/7" }), /→ bill/);
  assert.match(await ask({ do: "apis", words: "nothing" }), /No address here/);
  const shown = await ask({ do: "show", name: "bill" });
  assert.match(shown, /It answers:\nGET \/api\/bills\/\{id\}[\s\S]*src\/load\.ts:1 load asks for it/);
  assert.doesNotMatch(shown, /secret_sum/);
  assert.match(await ask({ do: "code", name: "bill" }), /secret_sum\(id\)/);
  assert.match(await ask({ do: "uses", name: "bill" }), /src\/load\.ts:1 load asks for it/);
  assert.match(await ask({ do: "find", group: "data shapes" }), /^Bill \(api\/app\.py:9\)$/);
  await assert.rejects(ask({ do: "find", group: "birds" }), /There are: data shapes, components/);
});

test("a project in a folder of the repo can be named like a repo", async (t) => {
  const { ask, put, repo } = home(t);
  put("shop-be/app/income.ts", "export class Income {\n  reverse() { return 1; }\n}\nexport const undo = () => new Income().reverse();\n");
  put("shop-fe/src/income.ts", "export class Income {\n  reverse() { return 2; }\n}\n");
  for (const name of ["shop-be", "Shop-BE/", "./shop-be", "shop/shop-be", join(repo, "shop-be")]) assert.match(await ask({ do: "uses", name: "Income.reverse", repo: name }), /^Income\.reverse \(shop-be\/app\/income\.ts:2\) is used here:\nshop-be/, name);
  assert.match(await ask({ do: "code", name: "Income", repo: "shop-fe" }), /^shop-fe\/src\/income\.ts:1/);
  assert.match(await ask({ do: "show", name: "app/income.ts", repo: "shop-be" }), /reverse/);
  const [top, below, whole] = [await ask({ do: "tree", repo: "shop-be" }), await ask({ do: "tree", repo: "shop-be", path: "app" }), await ask({ do: "tree", repo: "shop-be", path: "shop-be/app" })];
  assert.ok(top.includes("app") && !top.includes("money.ts"));
  assert.equal(below, whole);
  const found = await ask({ do: "find", words: "income", repo: "shop-fe" });
  assert.ok(found.includes("shop-fe/") && !found.includes("shop-be/"), found);
  assert.match(await ask({ do: "apis", repo: "shop-be" }), /^This is for all of shop; shop-be is a folder in it\./);
  mkdirSync(join(repo, "shop-app"));
  await assert.rejects(ask({ do: "overview", repo: "shop-app" }), /shop-app in shop is empty here/);
  await assert.rejects(ask({ do: "overview", repo: "shop-x" }), /There are: shop, copy\. Leave `repo` out for shop/);
});

test("any worktree is known by its path, also one the app was never told of", async (t) => {
  const { root, repo, git, map, closed, ask } = home(t);
  const copy = join(realPath(root), "side", "work");
  mkdirSync(dirname(copy));
  git("worktree", "add", "-q", copy, "-b", "work");
  writeFileSync(join(copy, "src/new.ts"), "export function onlyHere() {}\n");
  for (const given of [{ name: "onlyHere", repo: copy }, { name: "onlyHere", repo: `${copy}/` }, { name: "onlyHere", repo: join(root, "side", "work", "src") }, { name: `${copy}/src/new.ts:onlyHere` }] as Record<string, string>[]) {
    const said = await ask({ do: "show", ...given });
    assert.ok(said.startsWith(`In ${copy}:\nsrc/new.ts:1`), `${JSON.stringify(given)} ${said}`);
  }
  assert.match(await ask({ do: "overview", path: join(copy, "src") }), /new\.ts: onlyHere/);
  assert.match(await ask({ do: "show", name: "withTax", repo }), /^src\/money\.ts:2/, "its own by its path");
  closed.add(join(copy, "README.md"));
  await assert.rejects(ask({ do: "show", name: "onlyHere", repo: copy }), /is no repo here/, "only where it may read");

  // Two folders of one repo in a chat: by path or branch, and each answer says which it is about.
  closed.clear();
  const both = codeMapTool({ map, here: () => ({ title: "shop", folder: repo, branch: "main" }), beside: () => [{ title: "shop", folder: copy, branch: "work" }], others: () => [], linked: () => [], mayRead: () => true });
  const say = async (given: Record<string, string>) => String(await both.run(given));
  assert.ok((await say({ do: "show", name: "withTax" })).startsWith(`In ${repo}, branch main:\n`));
  for (const name of [copy, "work"]) assert.ok((await say({ do: "show", name: "onlyHere", repo: name })).startsWith(`In ${copy}, branch work:\nsrc/new.ts`), name);
});

test("who asks while the map is made waits for it, and may ask again", async (t) => {
  const { root, repo } = home(t);
  const map = new CodeMap({ file: join(root, "slow.db"), isOn: () => true, repos: () => [], tell: () => {}, patienceMs: 0 });
  t.after(() => map.stop());
  await assert.rejects(map.view(repo), /Ask the same again now: the call waits/);
  await map.again(repo);
  const patient = new CodeMap({ file: join(root, "new.db"), isOn: () => true, repos: () => [], tell: () => {} });
  t.after(() => patient.stop());
  assert.equal((await patient.view(repo)).view.files.size, 4);
});

test("a page gets what it had for some seconds and is told when there is something newer; an agent always gets what is there now", async (t) => {
  const { root, repo, put } = home(t);
  let told = 0;
  const map = new CodeMap({ file: join(root, "page.db"), isOn: () => true, repos: () => [], tell: () => void told++, pageMs: 1500 });
  t.after(() => map.stop());
  const has = async (calm: boolean) => (await map.view(repo, calm)).view.files.has("src/later.ts");
  const [a, b] = await Promise.all([map.view(repo, true), map.view(repo, true)]);
  assert.equal(a.view, b.view, "made once for all that is asked at once");
  assert.equal((await map.view(repo)).view, a.view);
  const began = Date.now();
  told = 0;
  put("src/later.ts", "export const later = 1;\n");
  assert.equal(await has(false), true);
  assert.deepEqual([await has(true), told], [false, 0]);
  while (told === 0 && Date.now() - began < 8000) await new Promise((r) => setTimeout(r, 20));
  assert.ok(Date.now() - began > 1000, "not at every change");
  assert.equal(await has(true), true, "once it is told, the new one is there");
  // Made piece by piece it is the same as in one go.
  const { view, named } = await map.view(repo, true);
  const whole = new View(map.store, view.folder, repo, named);
  const all = (v: View) => [[...v.byId.keys()], [...v.byName.keys()], v.apis().length, v.countAll("withTax"), v.importersOf("src/money.ts"), groupsOf(v).map((g) => [g.name, g.all.length])];
  assert.deepEqual(all(view), all(whole));
});
