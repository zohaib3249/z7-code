// A chat in a folder that has no git: it works right in it, and nothing asks git for a repo further up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openProject } from "../lib/folders.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import { startTestServer } from "../test/wsHarness.ts";

test("a folder without git, inside a repo: chats work in it, files are found, git is left alone", async (t) => {
  const s = await startTestServer();
  const above = realpathSync(mkdtempSync(join(tmpdir(), "z7-plain-")));
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(above, { recursive: true, force: true });
  });
  runGit(above, "init", "-q", "-b", "main");
  writeFileSync(join(above, "above.txt"), "x");
  runGit(above, "add", "-A");
  runGit(above, "commit", "-q", "-m", "first");
  const dir = join(above, "notes");
  mkdirSync(join(dir, "deep/node_modules/x"), { recursive: true });
  writeFileSync(join(dir, "deep/todo.md"), "buy Milk\n");
  writeFileSync(join(dir, "deep/node_modules/x/todo.js"), "milk");

  const project = openProject(s.store, dir);
  const [row] = (await s.work.repos.list()).local;
  assert.deepEqual([row!.plain, row!.missing, row!.github], [true, false, null]);
  const list = await s.work.branches.list(project.id);
  assert.deepEqual([list.plain, list.main, list.own!.branch, list.rows, list.unsaved], [true, null, null, [], false]);
  assert.equal(await s.work.branches.refresh(project.id), null);

  const base = { projectId: project.id, mode: "auto" as const, agent: null, text: "tidy up", attachments: [] };
  await assert.rejects(s.work.chats.start({ ...base, commandId: "a", from: { new: null } }), /folder without git/);
  const { threadId } = await s.work.chats.start({ ...base, commandId: "b", from: { here: true } });
  const session = await s.provider.answering("tidy up");
  writeFileSync(join(dir, "new.md"), "x");
  session.complete("done", "m1");
  await until(() => s.store.listThreads({}).find((x) => x.id === threadId)!.runState === "finished", "the end", 5000);
  const thread = s.store.getThread(threadId)!;
  assert.deepEqual([thread.worktreePath, thread.workspaceKind, thread.branch], [dir, "existing", null]);
  assert.equal((await s.work.snapshots.list(threadId)).state, "plain");
  assert.equal(runGit(above, "for-each-ref", "refs/z7"), "", "nothing was kept in the repo above");
  assert.deepEqual((await s.work.files.search(threadId, "todo", "name")).hits.map((h) => h.path), ["deep/todo.md"]);
  assert.ok((await s.work.files.search(threadId, "milk", "text")).hits.some((h) => h.path === "deep/todo.md" && h.line === 1));
  await s.work.snapshots.forget(threadId, dir);

  rmSync(dir, { recursive: true });
  assert.equal((await s.work.repos.list()).local[0]!.missing, true);
});

test("everything at once is not a folder to work in", async (t) => {
  const s = await startTestServer();
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
  });
  for (const path of ["/", "~", homedir()]) assert.throws(() => openProject(s.store, path), /holds everything you have/);
});
