import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Changes } from "../lib/changes.ts";
import { SettingsStore } from "../settings/store.ts";
import { newStore } from "../test/fixtures.ts";
import { tempHome } from "../test/tempHome.ts";
import { GitHub } from "./github.ts";

const FAKE = fileURLToPath(new URL("../test/fakeGh.mjs", import.meta.url));
interface World {
  slow?: number;
  accounts: { host?: string; login: string; state?: string; error?: string; fail?: string; repos?: { owner: string; name: string; private?: boolean; archived?: boolean; fork?: boolean; pushedAt?: string }[] }[];
}

function setup(t: TestContext, first: World, command = FAKE) {
  const { db } = newStore();
  const home = tempHome();
  t.after(home.cleanup);
  const file = join(home.dir, "gh.json");
  const world = (w: World) => writeFileSync(file, JSON.stringify(w));
  world(first);
  const changes = new Changes();
  const told: string[] = [];
  changes.listen((w) => told.push(w));
  const settings = new SettingsStore(db, changes, join(home.dir, "data"));
  const github = new GitHub({ db, changes, settings, command, env: { ...process.env, FAKE_GH: file, GH_TOKEN: "from-the-shell" } });
  t.after(() => github.stop());
  const calls = () => readFileSync(`${file}.log`, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; token: string | null });
  return { db, github, settings, told, world, calls };
}
const repo = (owner: string, name: string, more = {}) => ({ owner, name, ...more });
const states = (g: GitHub) => g.accounts().map((a) => [a.login, a.state, a.repos]);

test("repos of all accounts, newest first; one seen by two accounts comes once", async (t) => {
  const { github, told, calls } = setup(t, {
    accounts: [
      { login: "me", repos: [repo("me", "old", { pushedAt: "2020-01-01T00:00:00Z" }), repo("acme", "web", { pushedAt: "2026-01-01T00:00:00Z", private: true }), repo("me", "empty")] },
      { login: "work", repos: [repo("acme", "web", { pushedAt: "2026-01-01T00:00:00Z", private: true }), repo("work", "web", { pushedAt: "2025-01-01T00:00:00Z", archived: true, fork: true })] },
    ],
  });
  await github.refresh();
  assert.deepEqual(github.repos().map((r) => [r.owner, r.name, r.accounts.join()]), [["acme", "web", "me,work"], ["work", "web", "work"], ["me", "old", "me"], ["me", "empty", "me"]]);
  assert.deepEqual([github.repos()[1]!.archived, github.repos()[1]!.fork], [true, true]);
  assert.ok(github.checkedAt());
  assert.deepEqual(told, ["repos", "repos"]);
  // The shell's token is never used, and no token is on a command line.
  assert.ok(calls().every((c) => c.token !== "from-the-shell" && !c.args.join(" ").includes("token-of")));
});

test("GitHub not reachable: the old list stays, with its age", async (t) => {
  const { github, world } = setup(t, { accounts: [{ login: "me", repos: [repo("me", "a")] }] });
  await github.refresh();
  const at = github.checkedAt();
  world({ accounts: [{ login: "me", fail: "error connecting to api.github.com" }] });
  await github.refresh();
  assert.deepEqual([states(github), github.checkedAt()], [[["me", "unreachable", 1]], at]);
  world({ accounts: [{ login: "me", state: "timeout" }] });
  await github.refresh();
  assert.deepEqual(states(github), [["me", "unreachable", 1]]);
});

test("a sign-in that ended keeps its repos; signed out in gh takes them away", async (t) => {
  const { github, world } = setup(t, { accounts: [{ login: "me", repos: [repo("me", "a")] }, { login: "work", repos: [repo("work", "b")] }] });
  await github.refresh();
  world({ accounts: [{ login: "me", state: "error", error: "HTTP 401: Bad credentials" }, { login: "work", fail: "gh: Bad credentials (HTTP 401)" }] });
  await github.refresh();
  assert.deepEqual(states(github), [["me", "signed-out", 1], ["work", "signed-out", 1]]);
  world({ accounts: [{ login: "me", repos: [repo("me", "a")] }] });
  await github.refresh();
  assert.deepEqual(states(github), [["me", "ok", 1]]);
  world({ accounts: [] });
  await github.refresh();
  assert.deepEqual([states(github), github.repos()], [[], []]);
});

test("a hidden account is not asked and not shown; showing it again asks", async (t) => {
  const { github, settings, calls } = setup(t, { accounts: [{ login: "me", repos: [repo("me", "a")] }, { login: "work", repos: [repo("work", "b")] }] });
  settings.update({ hiddenAccounts: ["work"] });
  github.start();
  await github.refresh();
  assert.deepEqual(github.repos().map((r) => r.name), ["a"]);
  assert.ok(!calls().some((c) => c.token === "token-of-work"));
  settings.update({ hiddenAccounts: [] });
  assert.equal(github.refreshing, true);
  await github.refresh();
  assert.deepEqual(github.repos().map((r) => r.name).sort(), ["a", "b"]);
});

test("two refreshes at once are one; closing ends a slow one", async (t) => {
  const { github, calls } = setup(t, { slow: 30_000, accounts: [{ login: "me" }] });
  assert.equal(github.refresh(), github.refresh());
  while (!calls_ok(calls)) await new Promise((r) => setTimeout(r, 10));
  await github.stop();
  assert.deepEqual([calls().filter((c) => c.args[1] === "status").length, states(github)], [1, [["me", "ok", 0]]]);
});
const calls_ok = (calls: () => { args: string[] }[]) => {
  try {
    return calls().some((c) => c.args[0] === "api");
  } catch {
    return false; // no log yet
  }
};

test("no gh on this computer: said, nothing breaks", async (t) => {
  const { github } = setup(t, { accounts: [] }, "/nope/gh");
  await github.refresh();
  assert.deepEqual([github.ghMissing, github.accounts(), github.repos()], [true, [], []]);
});
