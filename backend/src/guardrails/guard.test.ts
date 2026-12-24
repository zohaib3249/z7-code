import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import type { SessionAgent } from "../providers/types.ts";
import { SettingsStore } from "../settings/store.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { GUARD_KINDS, readGuard, writeGuard } from "../../../shared/guardWords.ts";
import { Guard } from "./guard.ts";
import { readRule } from "./rules.ts";

function setup(t: TestContext) {
  const { db, store } = newStore();
  const home = tempHome();
  t.after(home.cleanup);
  const dir = realpathSync(home.dir);
  const dataDir = join(dir, "data");
  for (const d of ["data", "shop/.git/refs/remotes/origin", "copy"]) mkdirSync(join(dir, d), { recursive: true });
  const changes = new Changes();
  const settings = new SettingsStore(db, changes, dataDir);
  const project = store.createProject({ title: "Shop", rootPath: join(dir, "shop") });
  const thread = seedThread(store, { projectId: project.id, title: "Tidy up" });
  const guard = new Guard({ db, store, settings, changes, dataDir });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const call = (command: string, helper: string | null = null) => ({ tool: "Bash", input: { command }, cwd: join(dir, "shop"), helper });
  let runs = 0;
  const run = (from: string, to: string | null, cost: number | null = null) => {
    runs += 1;
    db.prepare("INSERT INTO runs (id, thread_id, ordinal, user_item_id, status, model, requested_at, started_at, completed_at, cost_usd) VALUES (?, ?, ?, 'i', ?, 'm', ?, ?, ?, ?)").run(`r${runs}`, thread.id, 1000 + runs, to ? "completed" : "running", from, from, to, cost);
  };
  const wait = (id: string, from: string, to: string | null) => db.prepare("INSERT INTO decisions (id, kind, key, thread_id, title, details_json, status, created_at, answered_at) VALUES (?, 'question', ?, ?, 'q', '{}', ?, ?, ?)").run(id, id, thread.id, to ? "answered" : "open", from, to);
  return { db, store, dir, settings, project, thread, guard, put, call, run, wait, changes, file: join(dir, "shop/.code/guardrails.json") };
}
const refused = (code: string, words: RegExp) => (e: unknown) => e instanceof AppError && e.code === code && words.test(e.message);
const agent = (patch: Partial<SessionAgent> = {}): SessionAgent => ({ name: "coder", title: "Coder", description: "", instructions: "", model: null, uses: ["read", "change", "commands", "web"], never: [], ask: [], helpers: [], ...patch }) as SessionAgent;

test("add, change and remove for every repo; the built-in ones stay", (t) => {
  const { guard, changes } = setup(t);
  let told = 0;
  changes.listen(() => (told += 1));
  assert.deepEqual(guard.save(null, null, "never", "run terraform apply", false), { saved: true });
  const mine = () => guard.list(null).guardrails.find((g) => g.rule?.includes("terraform"))!;
  assert.deepEqual([mine().level, mine().scope], ["never", "global"]);
  guard.save(null, mine().id, "ask", "run terraform destroy", false);
  assert.deepEqual([mine().level, mine().rule], ["ask", "run terraform destroy"]);
  const id = mine().id;
  guard.remove(null, id);
  guard.remove(null, id); // clicked in two tabs
  assert.equal(mine(), undefined);
  assert.throws(() => guard.save(null, id, "ask", "run x", false), refused("not_found", /not there any more/));
  assert.ok(told >= 3);
  for (const builtIn of ["secrets", "main", "own", "agents"]) {
    assert.throws(() => guard.remove(null, builtIn), refused("bad_request", /can't be changed/));
    assert.throws(() => guard.save(null, builtIn, "ask", "run x", false), refused("bad_request", /can't be changed/));
  }
  assert.equal(guard.list(null).guardrails.filter((g) => g.scope === "builtin").length, 4);
});

test("the same one twice is refused, words that can't be read are refused, one that stops everything asks first", (t) => {
  const { guard } = setup(t);
  assert.throws(() => guard.save(null, null, "never", "Delete folders", false), refused("conflict", /already there/));
  assert.throws(() => guard.save(null, null, "ask", "delete folders", false), refused("conflict", /under "Never"/));
  assert.throws(() => guard.save(null, null, "never", "be careful", false), refused("bad_request", /./));
  assert.deepEqual(guard.save(null, null, "never", "run *", false), { saved: false });
  assert.equal(guard.test(null, "ls").decision, "allow");
  assert.deepEqual(guard.save(null, null, "never", "run *", true), { saved: true });
  assert.equal(guard.test(null, "ls").decision, "block");
});

test("a repo's own guardrails are kept in its file and hold only there", (t) => {
  const { guard, project, file } = setup(t);
  guard.save(project.id, null, "never", "run terraform apply", false);
  guard.save(project.id, null, "ask", "change migrations/old", false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { never: ["run terraform apply"], ask: ["change migrations/old"] });
  assert.equal(guard.test(project.id, "terraform apply").decision, "block");
  assert.equal(guard.test(null, "terraform apply").decision, "allow");
  const g = guard.list(project.id).guardrails.find((x) => x.scope === "repo" && x.level === "never")!;
  guard.save(project.id, g.id, "ask", "run terraform apply", false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { never: [], ask: ["change migrations/old", "run terraform apply"] });
  assert.equal(guard.test(project.id, "terraform apply").decision, "ask");
  guard.remove(project.id, "repo:ask:run terraform apply");
  assert.equal(guard.test(project.id, "terraform apply").decision, "allow");
  assert.throws(() => guard.save("nope", null, "ask", "run x", false), refused("not_found", /no longer in the list/));
});

test("a broken repo file: named with the reason, changes ask first, and the page doesn't overwrite it", (t) => {
  const { guard, project, put, file } = setup(t);
  for (const [text, why] of [["{ never: ", /not valid JSON/], ["[]", /two lists/], ['{"nevr":[]}', /"nevr"/], ['{"never":"x"}', /list of texts/], ['{"never":["be careful"]}', /./]] as const) {
    put("shop/.code/guardrails.json", text);
    const { broken } = guard.list(project.id);
    assert.match(broken!.path, /shop\/\.code\/guardrails\.json$/);
    assert.match(broken!.why, why);
    assert.deepEqual([guard.test(project.id, "touch a").decision, guard.test(project.id, "ls").decision, guard.test(project.id, "rm -rf x").decision], ["ask", "allow", "block"], text);
    assert.throws(() => guard.save(project.id, null, "ask", "run x", false), refused("conflict", /nothing was changed/));
    assert.equal(readFileSync(file, "utf8"), text);
  }
});

test("a chat in its own copy: taking a guardrail out of the copy doesn't switch it off, adding one there counts", (t) => {
  const { guard, store, project, dir, put, call } = setup(t);
  put("shop/.code/guardrails.json", '{"never":["run terraform apply"]}');
  put("copy/.code/guardrails.json", '{"never":["run helm *"]}');
  const thread = seedThread(store, { projectId: project.id, worktreePath: join(dir, "copy") });
  const decision = (c: string) => guard.check(thread.id, call(c), null).decision;
  assert.deepEqual([decision("terraform apply"), decision("helm upgrade x"), decision("ls")], ["block", "block", "allow"]);
});

test("an agent's own guardrails only add, and a helper has the agent's and its own", (t) => {
  const { guard, thread, call } = setup(t);
  const helper = { name: "tester", title: "Tester", description: "", instructions: "", model: null, uses: ["read", "commands"], never: ["run make *"], ask: [] };
  const a = agent({ ask: ["delete folders"], never: ["run terraform *"], helpers: [helper] as unknown as SessionAgent["helpers"] });
  const check = (c: string, h: string | null = null) => guard.check(thread.id, call(c, h), a).decision;
  assert.equal(check("rm -r dist"), "block", "the agent's milder one doesn't soften the one for every repo");
  assert.deepEqual([check("terraform plan"), check("make all"), check("make all", "tester"), check("terraform plan", "tester")], ["block", "allow", "block", "block"]);
});

test("a helper that another one started: the guardrails of both count, and it may no more than that one", (t) => {
  const { guard, thread, call, dir } = setup(t);
  const helper = (name: string, uses: string[], more = {}) => ({ name, title: name, uses, tools: [], never: [], ask: [], ...more });
  const a = agent({ helpers: [helper("coder", ["read", "change", "commands"], { starts: ["tester"], never: ["run make *"], ask: ["run gh *"] }), helper("tester", ["read", "change", "commands", "web"]), helper("planner", ["read"], { starts: ["tester"] })] as unknown as SessionAgent["helpers"] });
  const check = (above: string[] | null, c: string) => guard.check(thread.id, { ...call(c, "tester"), above }, a).decision;
  const each = (c: string) => [[], ["coder"], ["planner"], null].map((above) => check(above, c));
  assert.deepEqual(each("make all"), ["allow", "block", "block", "block"]);
  assert.deepEqual(each("gh pr view 1"), ["allow", "ask", "block", "block"]);
  assert.deepEqual(each("npm test"), ["allow", "allow", "block", "block"]);
  assert.deepEqual(each("git log | head"), ["allow", "allow", "block", "block"]);
  for (const c of ["echo x > a.ts", "npm test > a.ts", "rm a.ts", "sed -i s/a/b/ a.ts", "npm test && git commit -am x", "curl https://example.com"]) assert.equal(check(["coder"], c), "block", c);
  for (const c of ["node fix.js", "npm test -- -u", "npm test -- --fix", "npm test $(node x.js)", "npm run build", "pytest --junit-xml=a.ts", "FOO=1 ./test.sh"]) assert.notEqual(check(["coder"], c), "allow", c);
  const write = (above: string[]) => guard.check(thread.id, { tool: "Write", input: { file_path: join(dir, "shop/a.ts") }, cwd: join(dir, "shop"), helper: "tester", above }, a);
  assert.equal(write([]).decision, "allow");
  assert.match((write(["coder"]) as { reason: string }).reason, /changes no files when another helper started it/);
});

test("a guardrail holds wherever a command stands: after cd, in a folder further down, and for a helper of another repo", (t) => {
  const { guard, thread, dir, put } = setup(t);
  put("shop/.code/guardrails.json", '{"never":["change migrations/old"],"ask":[]}');
  put("other/.code/guardrails.json", '{"never":["open private","run terraform"],"ask":[]}');
  const helper = { name: "other-guide", title: "Guide, other", uses: ["read", "commands"], tools: [], never: [], ask: [], root: join(dir, "other") };
  const a = agent({ helpers: [helper] as unknown as SessionAgent["helpers"] });
  const check = (command: string, cwd = "shop", h: string | null = null) => guard.check(thread.id, { tool: "Bash", input: { command }, cwd: join(dir, cwd), helper: h }, a).decision;
  assert.deepEqual([check("touch old/a", "shop/migrations"), check("cd migrations && rm old/a"), check("cd migrations/old && touch a && cd .."), check("touch ../migrations/old/a", "shop/src"), check("touch old/a", "shop/src")], ["block", "block", "block", "block", "allow"]);
  assert.deepEqual([check("cat ../other/private/x", "shop", "other-guide"), check("terraform plan", "shop", "other-guide"), check("cat ../other/src/x", "shop", "other-guide"), check("terraform plan")], ["block", "block", "allow", "allow"]);
});

test("more than one guardrail asks: the card names them all, so a yes for good to one is none to the other", (t) => {
  const { guard, thread, call } = setup(t);
  guard.save(null, null, "ask", "run git push", false);
  guard.save(null, null, "ask", "run git push --force", false);
  const title = (c: string) => guard.check(thread.id, call(c), agent()).title;
  assert.equal(title("git push origin x"), "Run git push");
  assert.equal(title("git push --force origin x"), "Run git push, Run git push --force");
  const a = agent({ uses: ["read", "commands"], ask: ["run python3"] });
  const v = guard.check(thread.id, call("python3 x.py"), a);
  assert.deepEqual([v.decision, v.title], ["ask", "What Coder may do, Run python3 (Coder)"]);
  assert.match(v.unsure!, /^Coder may not change files, and the app can't tell/);
});

test("what the lock around a chat gets: every never of it that macOS can hold, and it is another one after a change", (t) => {
  const { guard, thread, put } = setup(t);
  put("shop/.code/guardrails.json", '{"never":["change migrations/old","run terraform apply","run helm","use slack"],"ask":["change src"]}');
  guard.save(null, null, "never", "run npx", false);
  const helper = { name: "t", title: "T", uses: ["read"], tools: [], never: ["open for-t"], ask: [] };
  const of = (needed: string[] = []) => guard.closed(guard["deps"].store.getThread(thread.id)!, agent({ never: ["open private"], helpers: [helper] as unknown as SessionAgent["helpers"] }), needed).rules.map((r) => JSON.stringify(Object.values(r)));
  assert.deepEqual(of(), ['["run","npx"]', '["change","migrations/old"]', '["run","helm"]', '["open","private"]']);
  assert.ok(!of(["/opt/homebrew/bin/npx", "-y", "notes"]).includes('["run","npx"]'), "one of the user's tools starts with it");
});

test("the main branch under another name is protected too", (t) => {
  const { guard, thread, put, call } = setup(t);
  put("shop/.git/refs/remotes/origin/HEAD", "ref: refs/remotes/origin/trunk\n");
  assert.equal(guard.check(thread.id, call("git push origin trunk"), null).decision, "block");
  assert.equal(guard.check(thread.id, call("git push origin my-work"), null).decision, "allow");
});

test("what a helper was stopped at is listed under its title, not under the name of its file", (t) => {
  const { guard, thread, call } = setup(t);
  const helper = { name: "ui-designer", title: "Designer", uses: ["commands"], tools: [], never: [], ask: [] };
  const a = agent({ helpers: [helper] as unknown as SessionAgent["helpers"] });
  guard.check(thread.id, call("rm -rf dist", "ui-designer"), a);
  guard.check(thread.id, call("rm -rf docs", "general-purpose"), a);
  assert.deepEqual(guard.lastWeek().map((s) => s.agent), ["General purpose", "Designer"]);
});

test("what is stopped is written down once with a number; asking and testing are not", (t) => {
  const { db, guard, thread, call, project } = setup(t);
  for (let i = 0; i < 3; i += 1) guard.check(thread.id, call("rm -rf dist"), agent());
  guard.check(thread.id, call("rm -rf dist"), agent(), { again: true });
  guard.check(thread.id, call("npm i"), agent());
  guard.test(project.id, "rm -rf dist");
  guard.check(thread.id, call("npm publish"), agent());
  assert.deepEqual(guard.lastWeek().map((s) => [s.agent, s.words, s.guardrail, s.repo, s.chat?.title, s.times]), [["Coder", "run npm publish", "Publish packages", "Shop", "Tidy up", 1], ["Coder", "run rm -rf dist", "Delete folders", "Shop", "Tidy up", 3]]);
  db.prepare("UPDATE guard_stops SET at = ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString());
  assert.deepEqual(guard.lastWeek(), []);
});

test("a password in a stopped command is not written down", (t) => {
  const { db, guard, thread, call } = setup(t);
  const key = "ghp_" + "a1B2c3D4e5".repeat(4);
  guard.check(thread.id, call(`rm -rf dist && echo ${key}`), null);
  assert.equal(JSON.stringify(db.prepare("SELECT * FROM guard_stops").all()).includes(key), false);
});

test("time: waiting for the user doesn't count, two open questions at once are one wait", (t) => {
  const { guard, thread, call, run, wait, settings } = setup(t);
  run("2026-01-01T10:00:00Z", "2026-01-01T11:00:00Z");
  wait("a", "2026-01-01T10:10:00Z", "2026-01-01T10:40:00Z");
  wait("b", "2026-01-01T10:20:00Z", "2026-01-01T10:45:00Z");
  wait("c", "2026-01-01T12:00:00Z", "2026-01-01T13:00:00Z"); // after the work
  assert.equal(guard.limits.used(thread.id).minutes, 25);
  assert.equal(guard.limits.reached(thread.id), null);
  settings.update({ minutesPerChat: 20 });
  assert.deepEqual(guard.limits.reached(thread.id), { what: "time", limit: 20, used: 25 });
  const v = guard.check(thread.id, call("ls"), null);
  assert.deepEqual([v.decision, v.limit?.what], ["ask", "time"]);
  assert.equal(guard.check(thread.id, call("rm -rf x"), null).decision, "block", "what is never allowed stays so");
  assert.equal(guard.check(thread.id, { tool: "TodoWrite", input: {}, cwd: "/", helper: null }, null).decision, "allow");
  guard.more(thread.id);
  assert.equal(guard.check(thread.id, call("ls"), null).decision, "allow");
  assert.equal(guard.limits.reached(thread.id), null);
});

test("a repo without a file gets none until something is added", (t) => {
  const { guard, project, file } = setup(t);
  guard.list(project.id);
  guard.remove(project.id, "every:999");
  assert.equal(existsSync(file), false);
});

test("what was spent is only counted: chats and helpers together, from midnight, and it stops nobody", (t) => {
  const { guard, thread, run, call } = setup(t);
  const now = new Date().toISOString();
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  run(yesterday, yesterday, 50);
  run(now, now, 3000);
  guard.limits.spent("branch name", 1);
  guard.limits.spent("nothing", 0);
  assert.deepEqual([guard.limits.today(), guard.limits.used(thread.id).dollars], [3001, 3050]);
  assert.equal(guard.check(thread.id, call("ls"), null).decision, "allow");
});

test("everything the page offers can be read back", () => {
  for (const kind of GUARD_KINDS) {
    const rule = writeGuard(kind, kind.hint === null ? "" : kind.start === "change" ? "migrations/old" : kind.hint);
    assert.doesNotThrow(() => readRule(rule), rule);
    assert.equal(readGuard(rule).kind, kind);
  }
  assert.doesNotThrow(() => readRule("open websites except"));
  assert.equal(readGuard("open websites except a.com").rest, "a.com");
});

test("guardrails of agents are listed with the page they are changed on", (t) => {
  const { guard, project } = setup(t);
  guard.agentsOf = () => [{ name: "coder", title: "Coder", never: ["run terraform"], ask: ["install packages"], href: "/a" }];
  const mine = guard.list(project.id).guardrails.filter((g) => g.scope === "agent");
  assert.deepEqual(mine.map((g) => [g.level, g.where, g.href]), [["never", "Coder", "/a"], ["ask", "Coder", "/a"]]);
});
