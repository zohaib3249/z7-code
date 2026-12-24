import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { until } from "../test/fakeClaude.ts";
import { fakeGitHub } from "../test/fakeGitHub.ts";
import { claudeStatus } from "../providers/claude/status.ts";
import { fileURLToPath } from "node:url";

const refused = (words: RegExp) => (e: unknown) => e instanceof AppError && words.test(e.message);

test("what this computer has", async (t) => {
  const f = fakeGitHub(t);
  const v = await f.work.setup.view();
  assert.deepEqual([v.gitMissing, v.ghMissing, v.claude, v.signIn], [false, false, { state: "ok", name: "someone@example.com" }, { state: "none" }]);
  assert.match(v.suggestedFolder, /\/Work$/);
  f.store.createProject({ title: "a", rootPath: "/code/a" });
  assert.equal((await f.work.setup.view()).suggestedFolder, "/code");
});

test("Claude: signed out, not there, or answering something else", async () => {
  const fake = fileURLToPath(new URL("../test/fakeClaudeCli.mjs", import.meta.url));
  const out = await claudeStatus(fake, { ...process.env, FAKE_CLAUDE_SIGNED_OUT: "1" });
  assert.equal(out.state, "signed-out");
  assert.match(out.state === "signed-out" ? out.command! : "", / auth login$/);
  assert.equal((await claudeStatus("/nope/claude")).state, "missing");
  assert.equal((await claudeStatus("/bin/echo")).state, "unknown");
});

test("sign in: the code is shown, both tabs see one sign-in, the new account appears and the terminal keeps its own", async (t) => {
  const f = fakeGitHub(t, { login: { name: "work", after: 300, repos: [{ owner: "acme", name: "web" }] }, accounts: [{ login: "me", active: true }] });
  const { signIn } = f.work.github;
  signIn.start("github.com");
  signIn.start("github.com");
  await until(() => signIn.state.state === "waiting" && signIn.state.code !== null, "the code");
  assert.deepEqual(signIn.state, { state: "waiting", code: "AB12-CD34", url: "https://github.com/login/device" });
  await until(() => signIn.state.state === "done", "the end");
  assert.deepEqual(signIn.state, { state: "done", login: "work" });
  assert.deepEqual(f.work.github.accounts().map((a) => a.login), ["me", "work"]);
  assert.equal(f.calls().filter((c) => c.args[1] === "login").length, 1);
  assert.deepEqual(f.calls().filter((c) => c.args[1] === "switch").map((c) => c.args.at(-1)), ["me"]);
  assert.ok(!f.calls().some((c) => c.args.includes("--git-protocol")));
});

test("sign in: called off, refused, or too late", async (t) => {
  const f = fakeGitHub(t, { login: { name: "work", after: 20_000 }, accounts: [] });
  const { signIn } = f.work.github;
  signIn.start("github.com");
  await until(() => signIn.state.state === "waiting" && signIn.state.code !== null, "the code");
  assert.deepEqual(signIn.cancel(), { state: "none" });
  for (const [fail, words] of [["error: access_denied", /refused/], ["error: token expired", /not used in time/], ["error connecting to github.com", /could not be reached/]] as const) {
    f.world({ login: { name: "work", after: 1, fail }, accounts: [] });
    signIn.start("github.com");
    await until(() => signIn.state.state === "failed", fail);
    assert.match(signIn.state.state === "failed" ? signIn.state.message : "", words);
  }
});

test("rules repo: cloned from GitHub when it is not here, used from here when it is, and refused when it is something else", async (t) => {
  const f = fakeGitHub(t);
  f.team.settings.update({ workingFolder: f.working });
  await assert.rejects(f.work.setup.useRules("acme/rules"), refused(/None of your accounts can open/));
  assert.deepEqual(f.store.listProjects(), [], "what can't be had is not in the list");
  f.onHub("acme", "rules", { "global/rules/a.md": "x" });
  await f.work.setup.useRules("acme/rules");
  assert.equal(f.team.settings.get().teamRepo, join(f.working, "rules"));
  await f.work.setup.useRules("https://github.com/Acme/Rules.git");
  assert.equal(f.team.settings.get().teamRepo, join(f.working, "rules"));
  assert.ok(!existsSync(join(f.working, "Rules-2")));
  f.onHub("acme", "web");
  await assert.rejects(f.work.setup.useRules("acme/web"), refused(/does not look like a skills repo/));
  await assert.rejects(f.work.setup.useRules("what is this"), refused(/owner\/name/));
  await f.work.setup.useRules("");
  assert.equal(f.team.settings.get().teamRepo, null);
});
