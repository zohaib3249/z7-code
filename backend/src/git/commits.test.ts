// Committing by the user's own hands: what goes in, what is thrown away, what is refused, and what was before.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { seedThread } from "../test/fixtures.ts";
import { startTestServer } from "../test/wsHarness.ts";

const NO_WHO = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };

async function setup(t: TestContext, { who = true } = {}) {
  const old = { ...process.env };
  Object.assign(process.env, NO_WHO, { EMAIL: "" });
  const top = realpathSync(mkdtempSync(join(tmpdir(), "z7-commit-")));
  const trash = join(top, "trash");
  mkdirSync(trash);
  process.env.FAKE_TRASH = trash;
  const s = await startTestServer();
  const dir = join(top, "repo");
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  git("init", "-q", "-b", "work");
  git("config", "user.useConfigOnly", "true");
  if (who) for (const [k, v] of [["user.name", "Ada"], ["user.email", "ada@example.com"]] as const) git("config", k, v);
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    await s.work.stop();
    rmSync(top, { recursive: true, force: true });
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];
    Object.assign(process.env, old);
  });
  const { id } = seedThread(s.store, { workspaceKind: "existing", worktreePath: dir });
  const put = (name: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const { commits } = s.work;
  const list = async () => (await commits.state(id)).files.map((f) => `${f.path}${f.from ? `<${f.from}` : ""} ${f.staged ?? "-"}/${f.now ?? "-"}${f.clash ? "!" : ""}`);
  const commit = async (message: string, all = true) => commits.commit(id, message, { all, head: (await commits.state(id)).head });
  return { ...s, dir, id, put, git, commits, list, commit, trash };
}

test("in and out of the next commit, from the very first one on; names with odd signs and moved files too", async (t) => {
  const { put, commits, id, list, commit, git, dir } = await setup(t);
  put("a.txt", "one\n".repeat(20));
  put(":(glob) *ü\n.txt", "x");
  assert.deepEqual((await list()).sort(), [":(glob) *ü\n.txt -/new", "a.txt -/new"]);
  await commits.stage(id, [":(glob) *ü\n.txt", "a.txt"], true);
  await commits.stage(id, [":(glob) *ü\n.txt"], false);
  assert.deepEqual(await list(), ["a.txt new/-", ":(glob) *ü\n.txt -/new"]);
  const first = await commit("  First one\n\n# kept as it is\n", false);
  assert.equal(first.state, "done");
  assert.equal(git("log", "-1", "--format=%an <%ae>%n%B"), "Ada <ada@example.com>\nFirst one\n\n# kept as it is");
  renameSync(join(dir, "a.txt"), join(dir, "b.txt"));
  await commits.stage(id, ["a.txt", "b.txt"], true);
  assert.deepEqual(await list(), ["b.txt<a.txt moved/-", ":(glob) *ü\n.txt -/new"]);
  await commits.stage(id, ["b.txt"], false);
  assert.deepEqual((await list()).sort(), [":(glob) *ü\n.txt -/new", "a.txt -/deleted", "b.txt -/new"]);
  put("a.txt", "two\n");
  await commits.stage(id, ["a.txt"], true);
  put("a.txt", "three\n");
  assert.ok((await list()).includes("a.txt changed/changed"));
});

test("throw away: back to what the next commit has; a new file goes to the Trash; the rest is not touched", async (t) => {
  const { put, commits, id, commit, dir, list, trash } = await setup(t);
  put("a.txt", "1");
  put("b.txt", "1");
  await commit("x");
  put("a.txt", "2");
  await commits.stage(id, ["a.txt"], true);
  put("a.txt", "3");
  put("b.txt", "2");
  put("new.txt", "n");
  await commits.discard(id, ["a.txt", "new.txt", "not-there"]);
  assert.deepEqual([readFileSync(join(dir, "a.txt"), "utf8"), readFileSync(join(dir, "b.txt"), "utf8"), existsSync(join(dir, "new.txt")), readdirSync(trash).some((n) => n.endsWith("-new.txt"))], ["2", "2", false, true]);
  assert.deepEqual(await list(), ["a.txt changed/-", "b.txt -/changed"]);
});

test("commit all: files with passwords stay out and it is said; clicked twice makes one; without a name it asks", async (t) => {
  const { put, commits, id, commit, git, list } = await setup(t, { who: false });
  put("a.txt", "1");
  put(".env", "A=1");
  assert.deepEqual(await commit("x"), { state: "who" });
  await assert.rejects(commits.setWho(id, "Ada", "ada"), /not an email/);
  await commits.setWho(id, "Ada", "ada@example.com");
  const { head } = await commits.state(id);
  const r = await commits.commit(id, "x", { all: true, head });
  assert.deepEqual([r.state, r.state === "done" && r.left, git("ls-files")], ["done", 1, "a.txt"]);
  await assert.rejects(commits.commit(id, "x", { all: true, head }), /committed meanwhile/);
  await assert.rejects(commit("y"), /nothing to commit/);
  await assert.rejects(commit(" "), /Write in a few words/);
  assert.deepEqual(await list(), [".env -/new"]);
});

test("the repo's own check says no: its words come back, nothing is committed", async (t) => {
  const { put, commit, commits, id, dir } = await setup(t);
  put("a.txt", "1");
  mkdirSync(join(dir, ".git/hooks"), { recursive: true });
  writeFileSync(join(dir, ".git/hooks/pre-commit"), "#!/bin/sh\nprintf '\\033[31mlint: a.txt is not nice\\033[0m\\n' >&2\nexit 1\n");
  chmodSync(join(dir, ".git/hooks/pre-commit"), 0o755);
  assert.deepEqual(await commit("x"), { state: "refused", words: "lint: a.txt is not nice" });
  assert.equal((await commits.state(id)).head, null);
});

test("a merge with both sides changed: shown, not committed until settled, then finished", async (t) => {
  const { put, commit, commits, id, git, list } = await setup(t);
  put("a.txt", "base\n");
  await commit("base");
  git("switch", "-q", "-c", "other");
  put("a.txt", "theirs\n");
  await commit("theirs");
  git("switch", "-q", "work");
  put("a.txt", "ours\n");
  await commit("ours");
  assert.throws(() => git("merge", "other"));
  assert.deepEqual([await list(), (await commits.state(id)).going], [["a.txt -/changed!"], "merge"]);
  await assert.rejects(commit("merge"), /both sides/);
  await assert.rejects(commits.discard(id, ["a.txt"]), /both sides/);
  put("a.txt", "ours and theirs\n");
  await commits.stage(id, ["a.txt"], true);
  assert.equal((await commit("merge", false)).state, "done");
  assert.equal((await commits.state(id)).going, null);
});

test("history of the branch and of one file over a new name; every version can be read", async (t) => {
  const { put, commit, commits, id, dir } = await setup(t);
  put("a.txt", "line\n".repeat(10));
  put("other.txt", "x");
  await commit("one\n\nMore words.");
  renameSync(join(dir, "a.txt"), join(dir, "b.txt"));
  await commit("two");
  put("b.txt", `${"line\n".repeat(10)}end\n`);
  put("latin.txt", Buffer.from([0x63, 0xe9]));
  put("pic.bin", Buffer.from([0, 1]));
  await commit("three");
  put("b.txt", "now");
  const all = await commits.log(id, null, 0);
  assert.deepEqual(all.commits.map((c) => [c.subject, c.body, c.author, c.unsent]), [["three", "", "Ada", false], ["two", "", "Ada", false], ["one", "More words.", "Ada", false]]);
  const one = await commits.log(id, "b.txt", 0);
  assert.deepEqual(one.commits.map((c) => [c.subject, c.file?.kind, c.file?.path, c.file?.from]), [["three", "changed", "b.txt", null], ["two", "moved", "b.txt", "a.txt"], ["one", "new", "a.txt", null]]);
  assert.equal((await commits.log(id, null, 2)).commits.length, 1);
  const [three, , first] = all.commits;
  assert.deepEqual((await commits.filesIn(id, three!.sha)).files.map((f) => `${f.kind} ${f.path}`), ["changed b.txt", "new latin.txt", "new pic.bin"]);
  assert.deepEqual((await commits.filesIn(id, first!.sha)).files.map((f) => f.path), ["a.txt", "other.txt"]);
  const read = async (path: string, at: string) => {
    const r = await commits.textAt(id, path, at);
    return r.state === "text" ? r.text.split("\n").length : r.state;
  };
  assert.deepEqual([await read("b.txt", "head"), await read("b.txt", `${three!.sha}^`), await read("b.txt", `${first!.sha}^`), await read("pic.bin", "head"), await read(".env", "head")], [12, 11, "none", "binary", "secret"]);
  assert.deepEqual(await commits.textAt(id, "latin.txt", "head"), { state: "text", text: "cé" });
  await assert.rejects(commits.textAt(id, "b.txt", "--help"), /not there/);
});
