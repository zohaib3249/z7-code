import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderList, MethodName, ModelOption, Project, RepoSettingsView } from "../../../shared/protocol.ts";
import { newStore } from "../test/fixtures.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerChatMethods } from "./methods.ts";

function setup(t: TestContext) {
  const { store } = newStore();
  const registry = new MethodRegistry();
  registerChatMethods(registry, store);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "z7-repos-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "shop/.git"), { recursive: true });
  mkdirSync(join(root, "Notes"));
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, "file.txt"), "");
  const ok = async <T>(method: MethodName, params: unknown): Promise<T> => {
    const r = await registry.call(method, params);
    assert.ok(r.ok, r.ok ? "" : r.error.message);
    return r.result as T;
  };
  const fails = async (method: MethodName, params: unknown, code: string, words: RegExp) => {
    const r = await registry.call(method, params);
    assert.ok(!r.ok);
    assert.equal(r.error.code, code, r.error.message);
    assert.match(r.error.message, words);
  };
  return { store, root, ok, fails };
}

test("the picker lists folders, marks repos and leaves out files and hidden folders", async (t) => {
  const { root, ok, fails } = setup(t);
  const list = await ok<FolderList>("folders.list", { path: root });
  assert.deepEqual(list.folders.map((f) => [f.name, f.isRepo]), [["Notes", false], ["shop", true]]);
  assert.equal(list.isRepo, false);
  assert.ok(list.parent);
  assert.ok((await ok<FolderList>("folders.list", { path: null })).path.startsWith("/"));
  await fails("folders.list", { path: join(root, "nope") }, "not_found", /no folder/);
  await fails("folders.list", { path: join(root, "file.txt") }, "bad_request", /is a file/);
  await fails("folders.list", { path: "shop" }, "bad_request", /full path/);
});

test("open a repo once", async (t) => {
  const { store, root, ok, fails } = setup(t);
  const p = await ok<Project>("project.open", { path: join(root, "shop") });
  assert.deepEqual([p.title, p.rootPath], ["shop", join(root, "shop")]);
  assert.equal((await ok<Project>("project.open", { path: `${root}/shop/` })).id, p.id);
  assert.equal(store.listProjects().length, 1);
  // It needs no git.
  assert.equal((await ok<Project>("project.open", { path: join(root, "Notes") })).title, "Notes");
});

test("the models on offer", async (t) => {
  const { ok } = setup(t);
  const models = await ok<ModelOption[]>("models.list", {});
  assert.deepEqual(models[0], { id: "opus", label: "Opus (latest)", provider: "claude", efforts: ["low", "medium", "high", "xhigh", "max"], context: 1_000_000 });
  for (const { label } of models) assert.ok(label);
});

test("repo settings: ask, yes to exactly what was shown, ask again after a change, no stays no", async (t) => {
  const { root, ok, fails } = setup(t);
  const repo = join(root, "shop");
  const projectId = (await ok<Project>("project.open", { path: repo })).id;
  const view = () => ok<RepoSettingsView>("project.settings", { projectId });
  assert.equal((await view()).state, "none");
  mkdirSync(join(repo, ".claude/skills/x"), { recursive: true });
  writeFileSync(join(repo, ".claude/settings.local.json"), "{}");
  assert.equal((await view()).state, "none", "the user's own local file is not the repo's");
  writeFileSync(join(repo, ".claude/skills/x/SKILL.md"), "a");
  const first = await view();
  assert.deepEqual([first.state, first.files], ["ask", [".claude/skills/x/SKILL.md"]]);
  writeFileSync(join(repo, ".claude/skills/x/SKILL.md"), "b");
  await fails("project.useSettings", { projectId, use: true, hash: first.hash }, "conflict", /changed/);
  const second = await view();
  assert.equal((await ok<RepoSettingsView>("project.useSettings", { projectId, use: true, hash: second.hash })).state, "on");
  writeFileSync(join(repo, ".claude/settings.json"), "{}");
  assert.equal((await view()).state, "ask");
  await ok("project.useSettings", { projectId, use: false, hash: null });
  assert.equal((await view()).state, "off");
});
