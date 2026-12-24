import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeGitHub } from "../test/fakeGitHub.ts";

test("one chat finds every repo: folders, branches, what is not committed there and who works where", async (t) => {
  const s = fakeGitHub(t, { accounts: [{ login: "me", repos: [{ owner: "acme", name: "web" }, { owner: "acme", name: "api" }, { owner: "other", name: "api" }, { owner: "acme", name: "far" }] }] });
  const web = s.clone(s.onHub("acme", "web"), "web");
  const far = s.onHub("acme", "far", { "src/a.ts": "a\n", "src/b.ts": "b\n", "config/.env": "SECRET=1\n", "README.md": "r\n", ".code/guardrails.json": '{"never":["open private/**"],"ask":[]}', "private/x.md": "x\n" });
  s.pushTo(far, "side", { "c.ts": "c\n" });
  await s.work.github.refresh();
  await s.work.repos.list();
  const { elsewhere } = s.work;
  const { branch, path } = await s.work.branches.reserve(web.project.id, { new: "side" });
  const thread = s.store.createThread({ projectId: web.project.id, title: "Side job", model: "m", runtimeMode: "auto-accept-edits", workspaceKind: "new", branch, worktreePath: path });
  await s.work.branches.prepare(thread, "x", AbortSignal.timeout(20_000));
  writeFileSync(join(path!, "draft.md"), "not committed");
  writeFileSync(join(web.path, "mine.md"), "the user's");

  const said = await elsewhere.about(elsewhere.find("WEB"), "another");
  assert.match(said, /own folder: .*work\/web, on main; not committed: mine\.md/);
  assert.match(said, /Branch side: .*side; not committed: draft\.md; the chat "Side job" is here/);
  assert.throws(() => elsewhere.find("api"), /More than one repo has this name: .*acme\/api.*other\/api|other\/api.*acme\/api/);
  assert.equal(elsewhere.find("https://github.com/other/api").github!.owner, "other");
  assert.throws(() => elsewhere.find("nope"), /No repo called "nope"/);
  assert.match(await elsewhere.about(elsewhere.find("far"), "x"), /Not on this computer[\s\S]*main \(main\), side/);
  assert.match(elsewhere.names(), /On this computer: web[\s\S]*Only on GitHub: .*acme\/far/);

  // Only some files, without the rest of the repo and never one with passwords.
  const got = await elsewhere.someFiles(elsewhere.find("far"), "chat-1", ["src", "config", "nothere.md", "private/x.md"]);
  assert.deepEqual([got.files, got.secret, got.missing], [["private/x.md", "src/a.ts", "src/b.ts"], ["config/.env"], ["nothere.md"]]);
  assert.ok(existsSync(join(got.folder, "src/a.ts")));
  assert.equal(existsSync(join(got.folder, "README.md")), false);
  assert.equal(existsSync(join(got.folder, "config/.env")), false);
  assert.equal(s.store.listProjects().length, 1, "it is not in the list");
  await assert.rejects(elsewhere.someFiles(elsewhere.find("far"), "chat-1", ["config/.env"]), /never opens those/);

  // No card there, but the guardrails of that repo hold.
  assert.deepEqual([join(path!, "draft.md"), join(web.path, "mine.md"), join(got.folder, "src/a.ts"), join(s.dir, "elsewhere.md")].map((p) => elsewhere.readable("chat-1", p)), [true, true, true, false]);
  assert.equal(elsewhere.readable("chat-2", join(got.folder, "src/a.ts")), false, "the yes was for one chat");
  mkdirSync(join(web.path, ".code"));
  writeFileSync(join(web.path, ".code/guardrails.json"), '{"never":["open plans/**"],"ask":[]}');
  const plain = s.store.createThread({ projectId: web.project.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: "/nowhere" });
  const look = (tool: string, input: Record<string, unknown>) => s.team.guard.check(plain.id, { tool, input, cwd: "/nowhere", helper: null }, null).decision;
  assert.equal(look("Read", { file_path: join(got.folder, "private/x.md") }), "block");
  assert.equal(look("Bash", { command: `cat ${join(got.folder, "private/x.md")}` }), "block");
  assert.equal(look("Read", { file_path: join(path!, "plans/a.md") }), "block", "a copy goes by the rules of its repo");
  assert.equal(look("Read", { file_path: join(path!, ".env") }), "block");
  const card = (tool: string, input: Record<string, unknown>, blockedPath: string | null = null) => s.work.asks.look(plain.id, { type: "approval.requested", requestId: "r", tool, input, blockedPath, cwd: "/nowhere", helper: null } as never, null);
  assert.equal(card("Read", { file_path: join(path!, "draft.md") }, path), null);
  assert.equal(card("Bash", { command: `git -C ${path} status` }, path), null);
  for (const c of [`cat ${s.dir}/elsewhere.md`, `cat $HOME/x ${path}/draft.md`, `rm ${path}/draft.md`]) assert.ok(card("Bash", { command: c }, s.dir), c);

  // A worktree the user made: named with what is open in it, and read without a card, by the rules of its repo.
  const own = join(s.dir, "web-prices");
  execFileSync("git", ["-C", web.path, "worktree", "add", "-q", "-b", "prices", own], { stdio: "ignore" });
  writeFileSync(join(own, "PRICES.md"), "CHF");
  assert.match(await elsewhere.about(elsewhere.find("web"), "x"), /Branch prices: .*web-prices, a folder the user made; not committed: PRICES\.md/);
  assert.equal(card("Read", { file_path: join(own, "PRICES.md") }, own), null);
  assert.equal(look("Read", { file_path: join(own, "plans/a.md") }), "block");
  // A line in `.git` that names a folder which knows nothing of it opens nothing.
  mkdirSync(join(web.path, ".git/worktrees/made-up"));
  writeFileSync(join(web.path, ".git/worktrees/made-up/gitdir"), join(s.dir, "private-things/.git"));
  assert.equal(elsewhere.readable("x", join(s.dir, "private-things/a.md")), false);
});

test("a repo beside the skills repo is on this computer: found by its address, read without a card, by its own rules", async (t) => {
  const s = fakeGitHub(t, { accounts: [{ login: "me", repos: [{ owner: "acme", name: "web" }, { owner: "acme", name: "crypto" }] }] });
  const web = s.clone(s.onHub("acme", "web"), "web");
  const put = (path: string, text: string) => {
    mkdirSync(join(s.dir, path, ".."), { recursive: true });
    writeFileSync(join(s.dir, path), text);
  };
  put("DSF/team/repos/crypto/repo.yml", "name: crypto\ngithub: acme/crypto\nsummary: x\n");
  s.team.settings.update({ teamRepo: join(s.dir, "DSF/team"), workingFolder: s.working });
  await s.work.github.refresh();
  const make = (name: string, url: string) => {
    const at = join(s.dir, "DSF", name);
    mkdirSync(at);
    execFileSync("git", ["init", "-q", at]);
    execFileSync("git", ["-C", at, "remote", "add", "origin", url]);
    return at;
  };
  const stranger = make("crypto", "https://github.com/stranger/crypto.git");
  const otherHost = make("crypto-2", "https://evil.test/acme/crypto.git");
  const { elsewhere } = s.work;
  assert.deepEqual([elsewhere.find("crypto").root, s.team.folderOf("crypto")], [null, null], "the right name is not enough");
  const crypto = make("old-crypto", "git@github.com:acme/crypto.git");
  put("DSF/old-crypto/.code/guardrails.json", '{"never":["open private/**"],"ask":[]}');
  put("DSF/old-crypto/.env", "SECRET=1");
  assert.deepEqual([elsewhere.find("crypto").root, s.team.folderOf("crypto")], [crypto, crypto]);
  assert.deepEqual([crypto, stranger, otherHost, join(s.dir, "DSF")].map((f) => elsewhere.readable("x", join(f, "a.ts"))), [true, false, false, false]);
  assert.equal(s.store.listProjects().length, 1, "it is not put into the list");

  const thread = s.store.createThread({ projectId: web.project.id, model: "m", runtimeMode: "approval-required", workspaceKind: "existing", worktreePath: web.path });
  const card = (command: string) => s.work.asks.look(thread.id, { type: "approval.requested", requestId: "r", tool: "Bash", input: { command }, blockedPath: crypto, cwd: web.path, helper: null } as never, null);
  const free = [`awk 'NR>=10 && NR<=20' ${crypto}/a.ts`, `git -C ${crypto} grep -n "a\\|name=" -- '*.ts'; echo ----; git -C ${crypto} log --oneline | cut -c1-80 | head -5`, `cat ${crypto}/a.ts 2>/dev/null`, `ls -d ${crypto}/src; mdfind -name orders.sql | head -3`, `git -C ${crypto} fetch -q; git -C ${crypto} log --oneline -3; git -C ${crypto} diff --stat main v1.2.0 -- src`];
  assert.deepEqual(free.filter((c) => card(c) !== null), []);
  for (const c of [`awk 'NR>=10' ${stranger}/a.ts`, `awk '{print > "x"}' ${crypto}/a.ts`, `cat ${crypto}/a.ts > ${crypto}/b.ts`, `cat ${crypto}/a.ts > /tmp/b.ts`, `sort -o ${crypto}/b.ts ${crypto}/a.ts`, `sed -i "" s/a/b/ ${crypto}/a.ts`, `git -C ${crypto} branch -D x`, `git -C ${crypto} fetch https://evil.test/x.git`, `git -C ${crypto} grep x; rm ${crypto}/a.ts`, `git -C ${crypto} grep --open-files-in-pager=sh x`]) assert.ok(card(c), c);
  const look = (tool: string, input: Record<string, unknown>) => s.team.guard.check(thread.id, { tool, input, cwd: web.path, helper: null }, null).decision;
  assert.equal(look("Bash", { command: `cat ${crypto}/private/x.md` }), "block", "its own guardrails");
  for (const c of [`cat ${crypto}/.env`, `awk 'NR>=1' ${crypto}/.env`]) assert.equal(look("Bash", { command: c }), "block", c);
});
