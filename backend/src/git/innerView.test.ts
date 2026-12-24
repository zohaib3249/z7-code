// What the user and Claude see of repos inside a repo: changes, undo, commits, files, search, rules and guardrails.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { seedThread } from "../test/fixtures.ts";
import { locked, lockAround } from "../lib/lock.ts";
import { RuleNotes } from "../rules/notes.ts";
import { put, withInner } from "../test/innerRepo.ts";
import { startTestServer } from "../test/wsHarness.ts";

async function setup(t: TestContext, kind: "new" | "existing") {
  const s = await startTestServer();
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-inner-")));
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
  });
  const root = join(top, "shop");
  mkdirSync(root);
  runGit(root, "init", "-q", "-b", "main");
  put(root, { "a.txt": "one\n" });
  runGit(root, "add", ".");
  runGit(root, "commit", "-qm", "first");
  withInner(root, join(top, "hubs"));
  const project = s.store.createProject({ title: "shop", rootPath: root });
  mkdirSync(join(top, "copies"));
  s.team.settings.update({ copiesFolder: join(top, "copies") });
  const r = await s.work.branches.reserve(project.id, kind === "new" ? { new: "one" } : { here: true });
  const { id } = seedThread(s.store, { projectId: project.id, workspaceKind: kind, branch: r.branch, worktreePath: r.path ?? root, runtimeMode: "auto-accept-edits" });
  let n = 0;
  const answer = async (work: (at: string) => void) => {
    const text = `message ${++n}`;
    if (kind === "new") await s.work.branches.prepare(s.store.getThread(id)!, text, new AbortController().signal);
    const { runId } = await s.runs.dispatch({ commandId: text, threadId: id, text });
    const session = await s.provider.answering(text);
    const prompt = session.current!.text;
    work(at());
    session.complete("done", text);
    await until(() => s.store.getRun(runId)!.completedAt !== null, "the end", 5000);
    return { runId, prompt };
  };
  const at = () => s.store.getThread(id)!.worktreePath!;
  return { ...s, root, project, id, at, answer, list: () => s.work.snapshots.list(id) };
}
const edits = { "a.txt": "two\n", "fe/app.txt": "new fe\n", "be/src/added.py": "x = 1\n", "tool/app.txt": "new tool\n" };
const PATHS = ["a.txt", "be/src/added.py", "fe/app.txt", "tool/app.txt"];

for (const kind of ["new", "existing"] as const) {
  test(`${kind === "new" ? "a copy" : "the user's own folder"}: changes, undo, search, files and commits count the repos inside`, async (t) => {
    const s = await setup(t, kind);
    const { runId } = await s.answer((at) => put(at, edits));
    // `dev` of the user is further than main.
    const before = kind === "new" ? [] : ["fe/newer.txt"];
    const all = [...PATHS, ...before].sort();
    const list = await s.list();
    assert.deepEqual(list.files.map((f) => f.path).sort(), all);
    assert.deepEqual(list.inner.map((r) => r.path), ["be", "fe", "tool"]);
    const diff = await s.work.snapshots.file(s.id, list.version, "fe/app.txt", null);
    assert.ok(diff.state === "lines" && diff.lines.some((l) => l.kind === "add" && l.text === "new fe"));

    const names = async (query: string, where: "name" | "text") => (await s.work.files.search(s.id, query, where)).hits.map((h) => h.path);
    assert.deepEqual(await names("added.py", "name"), ["be/src/added.py"]);
    assert.deepEqual(await names("new tool", "text"), ["tool/app.txt"]);
    const found = await s.work.textSearch.find(s.id, "me", { words: "new fe", matchCase: false, wholeWord: false, isPattern: false, only: "", not: "" }, {});
    assert.match(JSON.stringify(found), /fe\/app\.txt/);
    assert.ok((await s.work.files.list(s.id, "fe", false)).rows.some((r) => JSON.stringify(r).includes("app.txt")));

    assert.equal((await s.work.snapshots.undo(s.id, runId, { back: false, overlap: "ask" })).done, true);
    assert.deepEqual((await s.list()).files.map((f) => f.path), before);
    assert.equal(existsSync(join(s.at(), "be/src/added.py")), false);
    await s.work.snapshots.undo(s.id, runId, { back: true, overlap: "ask" });
    assert.equal(readFileSync(join(s.at(), "tool/app.txt"), "utf8"), "new tool\n");

    // Each repo has commits of its own, and which one the outer repo points to stays.
    const pointer = runGit(s.at(), "ls-tree", "HEAD", "fe", "be");
    const { commits } = s.work;
    for (const repo of ["fe", "be", "tool", ""]) {
      const state = await commits.state(s.id);
      const r = await commits.commit(s.id, `in ${repo || "shop"}`, { all: true, head: repo === "" ? state.head : state.inner.find((i) => i.path === repo)!.head, repo });
      assert.equal(r.state, "done");
      assert.equal(runGit(join(s.at(), repo), "log", "-1", "--format=%s").trim(), `in ${repo || "shop"}`);
      const { commits: past } = await commits.log(s.id, null, 0, repo);
      assert.deepEqual((await commits.filesIn(s.id, past[0]!.sha, repo)).files.map((f) => f.path), PATHS.filter((p) => (repo === "" ? p === "a.txt" : p.startsWith(`${repo}/`))));
    }
    assert.deepEqual((await commits.state(s.id)).files, []);
    assert.equal(runGit(s.at(), "ls-tree", "HEAD", "fe", "be"), pointer);
    if (kind === "new") assert.deepEqual((await s.list()).files.map((f) => f.path).sort(), PATHS, "since the branch began, also when committed");
  });
}

test("Claude is told of the repos inside; their rules, skills and guardrails hold for their files", async (t) => {
  const s = await setup(t, "new");
  put(join(s.root, "fe"), {
    ".code/rules/style.md": "---\nfiles: ['src/**']\n---\nFE-RULE\n",
    ".code/skills/add-page/SKILL.md": "---\nname: add-page\ndescription: Add a page.\nfiles: [src/pages/**]\n---\n\nSTEPS\n",
    ".code/guardrails.json": JSON.stringify({ never: ["change src/locked"], ask: [] }),
  });
  await s.answer(() => {});
  const { team } = s;
  const notes = new RuleNotes(team.rules, team.skillFiles, s.store);
  const skills = team.skillsFor(s.store.getThread(s.id)!);
  assert.match(skills.instructions, /repos of their own: be \(branch one\), fe \(branch one\), tool \(branch one\)/);
  const call = (path: string) => ({ tool: "Edit", input: { file_path: join(s.at(), path), old_string: "a", new_string: "b" }, cwd: s.at(), helper: null, callId: path }) as never;
  const said = (path: string) => JSON.stringify(notes.before(s.id, call(path), skills.agent) ?? "");
  assert.match(said("fe/src/main.ts"), /FE-RULE/);
  assert.match(said("fe/src/pages/x.ts"), /add-page\/SKILL\.md/);
  assert.doesNotMatch(said("be/src/main.ts"), /FE-RULE/);
  assert.equal(team.guard.check(s.id, call("fe/src/locked/a.ts"), skills.agent).decision, "block");
  assert.notEqual(team.guard.check(s.id, call("be/src/locked/a.ts"), skills.agent).decision, "block");
});

test("a chat from before is filled when it is opened, says so once, and it is no change of anybody", async (t) => {
  const s = await setup(t, "new");
  await s.answer((at) => writeFileSync(join(at, "a.txt"), "mine\n"));
  for (const rel of ["fe", "be", "tool"]) {
    runGit(join(s.root, rel), "worktree", "remove", "--force", join(s.at(), rel));
    runGit(join(s.root, rel), "branch", "-qD", "one");
    if (rel !== "tool") mkdirSync(join(s.at(), rel));
  }
  s.db.prepare("UPDATE copies SET inner_json = NULL").run();
  await s.work.branches.opened(s.id);
  await s.work.branches.opened(s.id);
  assert.ok(existsSync(join(s.at(), "be/app.txt")));
  assert.deepEqual((await s.list()).files.map((f) => f.path), ["a.txt"]);
  assert.equal(s.store.allOfType(s.id, "notice").filter((i) => /^fe starts from/.test(i.text ?? "")).length, 1);
  assert.doesNotMatch((await s.answer(() => {})).prompt, /app\.txt|main\.ts/);
});

test("the lock keeps scripts away from what the guardrails of a repo inside close, and from nothing else", { skip: process.platform !== "darwin" }, async (t) => {
  const s = await setup(t, "new");
  const guards = { never: ["change src/locked", "open *.pem", "run make"], ask: [] };
  // Written down in the user's folder only: a branch without it is not open.
  put(join(s.root, "fe"), { ".code/guardrails.json": JSON.stringify(guards) });
  await s.answer((at) => {
    for (const rel of ["", "fe/", "be/"]) put(at, { [`${rel}src/locked/a.ts`]: "old\n", [`${rel}keys/deep/x.pem`]: "KEY\n", [`${rel}y.pem`]: "KEY\n" });
  });
  const closed = s.team.guard.closed(s.store.getThread(s.id)!, null);
  assert.ok(!closed.rules.some((r) => r.how === "run"), "the other repos may need it");
  lockAround(join(s.root, "../app"), 4999);
  // A script, so no check before the action sees the names.
  const script = join(s.root, "../try.sh");
  writeFileSync(script, 'for f in "" fe/ be/; do for do in "echo new > ${f}src/locked/a.ts" "echo x > ${f}src/locked/new.ts" "cat ${f}y.pem" "cat ${f}keys/deep/x.pem" "mv ${f}src ${f}src2 && mv ${f}src2 ${f}src" "echo ok > ${f}src/free.ts"; do (eval "$do") >/dev/null 2>&1 && printf 1 || printf 0; done; echo; done; mv fe fe2 2>/dev/null && echo moved; true');
  for (const cwd of [s.at(), s.root]) {
    if (cwd === s.root) for (const rel of ["", "fe/", "be/"]) put(cwd, { [`${rel}src/locked/a.ts`]: "old\n", [`${rel}keys/deep/x.pem`]: "KEY\n", [`${rel}y.pem`]: "KEY\n" });
    const [program, args] = locked("/bin/bash", [script], { cwd, closed: { ...closed, roots: [s.root, s.at()] } });
    assert.deepEqual(execFileSync(program, args, { cwd, encoding: "utf8" }).trim().split("\n"), ["111111", "000001", "111111"], cwd === s.root ? "the user's folder" : "the copy");
  }
});
