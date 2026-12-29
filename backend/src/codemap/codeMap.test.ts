import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { CodeMap } from "./codeMap.ts";
import { rulesHome } from "../test/rulesRepo.ts";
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
  const tool = codeMapTool({ map, here: () => ({ title: "shop", folder: repo }), others: () => [{ title: "copy", folder: join(root, "copy") }], mayRead: (p) => !closed.has(p) });
  const ask = async (given: Record<string, string>) => String(await tool.run(given, "1", undefined));
  return { root, repo, put, git, map, ask, on, closed };
}

test("only the repo's own files are in it, and names are followed through other files", async (t) => {
  const { ask } = home(t);
  const all = await ask({ do: "overview" });
  assert.match(all, /^4 files of code/);
  assert.match(all, /Made with React/);
  assert.match(await ask({ do: "show", name: "withTax" }), /Adds the tax[\s\S]*Used here:\n- src\/Bill\.tsx:2 Bill calls it/);
  await assert.rejects(ask({ do: "show", name: "fromOutside" }), /Nothing is called/);
  await assert.rejects(ask({ do: "show", name: "from_venv" }), /Nothing is called/);
  assert.match(await ask({ do: "reach", name: "withTax" }), /Tests that reach it:\n- src\/bill\.test\.ts/);
  assert.match(await ask({ do: "uses", name: "unused" }), /^Nothing in this code uses unused/);
  assert.match(await ask({ do: "find", words: "tax" }), /^- src\/money\.ts:2 function: /);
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
  const [before] = map.list();
  map.stop();
  const next = new CodeMap({ file: join(root, "map.db"), isOn: () => true, repos: () => [{ title: "shop", path: repo }], tell: () => {} });
  await next.view(repo);
  assert.deepEqual(next.list(), [before]);
  next.stop();
});

test("a copy of the repo is there at once, has its own changes, and goes when its folder is gone", async (t) => {
  const { ask, git, root, map } = home(t);
  await ask({ do: "overview" });
  const read = () => map.store.all<{ n: number }>("SELECT COUNT(*) AS n FROM blobs")[0]!.n;
  const before = read();
  const copy = join(root, "copy");
  git("worktree", "add", "-q", copy, "-b", "work");
  assert.match(await ask({ do: "show", name: "withTax", repo: "copy" }), /^src\/money\.ts:2/);
  assert.equal(read(), before, "the same files were read again");
  writeFileSync(join(copy, "src/new.ts"), "export function onlyHere() {}\n");
  assert.match(await ask({ do: "show", name: "onlyHere", repo: "copy" }), /^src\/new\.ts/);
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
  const said = await ask({ do: "show", name: "withTax" });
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
  assert.ok(told.agent!.helpers.filter((a) => a.uses.includes("read") && !a.repo).every((a) => a.prompt.includes(CODE_MAP_LINE)));
  h.team.settings.update({ codeMap: false });
  assert.ok(!h.team.skillsFor(chat()).instructions.includes("code_map"));
});
