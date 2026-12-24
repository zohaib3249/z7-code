import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AutoStop } from "../../../shared/auto.ts";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import type { FakeSession } from "../test/fakeProvider.ts";

const says = (words: RegExp) => (e: unknown) => e instanceof Error && words.test(e.message);
let n = 0;
const id = () => `inner-${++n}`;
const TESTS = "node --test";

/** A chat in a repo with two repos of their own inside: fe goes into develop, be into main. */
async function chat(t: TestContext, { byItself = false, stop = "needed", unsent = false, local = false }: { /** The outer repo has no place on GitHub. */ local?: boolean; byItself?: boolean; stop?: AutoStop; /** The user made a commit in be that is not on GitHub. */ unsent?: boolean } = {}) {
  const h = await autoHome(t, { byItself });
  h.change((w) => w.accounts[0]!.repos!.push(...["fe", "be"].map((name) => ({ owner: "acme", name }))));
  await h.work.github.refresh();
  const hubs = { fe: h.onHub("acme", "fe", { "a.ts": "1\n" }), be: h.onHub("acme", "be", { "b.ts": "1\n" }) };
  h.pushTo(hubs.fe, "develop", { "dev.ts": "1\n" });
  for (const [name, bare] of Object.entries(hubs)) {
    runGit(h.path, "clone", "-q", bare, name);
    runGit(join(h.path, name), "remote", "set-url", "origin", `https://github.com/acme/${name}.git`);
  }
  runGit(join(h.path, "fe"), "switch", "-q", "develop");
  appendFileSync(join(h.path, ".git/info/exclude"), "fe\nbe\n");
  if (unsent) {
    writeFileSync(join(h.path, "be/mine.ts"), "1\n");
    runGit(join(h.path, "be"), "add", "-A");
    runGit(join(h.path, "be"), "commit", "-q", "-m", "Half a thought");
  }
  if (local) runGit(h.path, "remote", "remove", "origin");
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: id(), projectId: h.project.id, mode: "auto", agent: byItself ? "lead" : "coder", from: { new: "export-csv" }, text: "Add the export", attachments: [], stop });
  const a = await h.agent();
  const folder = a.opts.cwd;
  const commit = (rel: string, words: string) => {
    writeFileSync(join(folder, rel, `new-${++n}.ts`), "1\n");
    runGit(join(folder, rel), "add", "-A");
    runGit(join(folder, rel), "commit", "-q", "-m", words);
  };
  const { pull } = h.auto;
  const fresh = () => (pull as unknown as { known: Map<string, unknown> }).known.clear();
  const pulls = () => (h.now().pulls ?? []) as { number: number; name: string; base: string; body?: string; text?: string }[];
  const tip = (name: "fe" | "be", branch: string) => runGit(hubs[name], "rev-parse", branch).trim();
  // Auto
  const report = (step: string, outcome: string, more: Record<string, string> = {}) => h.rounds().tool(threadId).run({ step, outcome, line: `${step} is over`, short: outcome, ...more });
  const run = (s: FakeSession, tool: string, input: Record<string, unknown>) => {
    const toolUseId = `tool-${++n}`;
    s.emit("event", { type: "tool.started", toolUseId, name: tool, input } as never);
    s.emit("event", { type: "tool.done", toolUseId, name: tool, output: "", isError: false } as never);
  };
  const tested = async () => {
    await report("code", "done");
    run(a, "Bash", { command: TESTS });
    await report("test", "passed", { command: TESTS });
    await report("review", "clean");
  };
  const send = () => report("pull", "done", { title: "Export as CSV", text: "For the reports" });
  const round = () => h.rounds().view(threadId).round!;
  const github = async (number: number, patch: Record<string, unknown>) => {
    h.edit(number, patch);
    fresh();
    await h.rounds().look(threadId);
  };
  return { ...h, threadId, a, folder, commit, pull, fresh, pulls, hubTip: tip, report, tested, send, round, github };
}
type Chat = Awaited<ReturnType<typeof chat>>;
const end = async (h: Chat) => {
  h.a.complete("Done.");
  await until(() => h.store.getThread(h.threadId)!.runState === "finished", "the answer ended");
};
const NEW = (repo: string) => ({ repo, title: "Export as CSV", text: "For the reports", draft: false, commandId: id() });
const check = (state: string) => [{ name: "Unit tests", state, runId: 5 }];

test("each repo inside with commits gets its own pull request into its own branch; they name each other; the folder goes when all are merged", async (t) => {
  const h = await chat(t);
  assert.deepEqual((await h.pull.get(h.threadId)).inner.map((i) => [i.path, i.can, i.commits, i.pull]), [["be", true, 0, null], ["fe", true, 0, null]]);
  h.commit("fe", "Export button");
  h.commit("be", "Export route");
  await end(h);
  const fe = await h.pull.get(h.threadId, "fe");
  assert.deepEqual([fe.not, fe.branch, fe.base, fe.here!.commits, fe.here!.own], [null, "export-csv", "develop", 1, []]);
  await assert.rejects(h.pull.open(h.threadId, NEW("")), says(/nothing in this branch that main/));
  await h.pull.open(h.threadId, NEW("fe"));
  await h.pull.open(h.threadId, NEW("be"));
  const all = h.pulls();
  assert.deepEqual(all.map((p) => [p.name, p.base]), [["fe", "develop"], ["be", "main"]]);
  const text = async (rel: string) => (h.fresh(), (await h.pull.get(h.threadId, rel)).pull!);
  const [one, two] = [await text("fe"), await text("be")];
  assert.ok(one.text.endsWith(`Goes together with ${two.url}`), one.text);
  assert.ok(two.text.endsWith(`Goes together with ${one.url}`), two.text);
  await h.pull.merge(h.threadId, { style: "squash", headSha: one.headSha, commandId: id() }, "fe");
  h.fresh();
  assert.deepEqual((await h.pull.get(h.threadId)).inner.map((i) => i.pull?.state), ["open", "merged"]);
  assert.notEqual(h.store.getThread(h.threadId)!.badge, "merged");
  await assert.rejects(h.pull.putAway(h.threadId), says(/The work in be is not merged yet/));
  await h.pull.merge(h.threadId, { style: "squash", headSha: two.headSha, commandId: id() }, "be");
  h.fresh();
  await h.pull.get(h.threadId);
  assert.equal(h.store.getThread(h.threadId)!.badge, "merged");
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: true });
  assert.equal(existsSync(h.folder), false);
  assert.equal(readFileSync(join(h.path, "fe/dev.ts"), "utf8"), "1\n");
});

test("the outer repo is not on GitHub: its old commits don't keep the folder, a new one does", async (t) => {
  const h = await chat(t, { local: true });
  h.commit("fe", "Export button");
  await end(h);
  assert.match((await h.pull.get(h.threadId)).not!, /not on GitHub/);
  await h.pull.open(h.threadId, NEW("fe"));
  h.fresh();
  await h.pull.merge(h.threadId, { style: "squash", headSha: (await h.pull.get(h.threadId, "fe")).pull!.headSha, commandId: id() }, "fe");
  h.fresh();
  h.commit("", "Only here");
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: false, files: 0, commits: 1, own: { count: 0, files: [] } });
  runGit(h.folder, "reset", "-q", "--hard", "HEAD~1");
  assert.deepEqual(await h.pull.putAway(h.threadId), { gone: true });
});

test("commits of the user from before the chat are no work of it, and go along only after a yes", async (t) => {
  const h = await chat(t, { unsent: true });
  assert.equal((await h.pull.get(h.threadId, "be")).here!.commits, 0);
  h.commit("be", "Export route");
  await end(h);
  assert.deepEqual(await h.pull.open(h.threadId, NEW("be")), { own: ["Half a thought"] });
  assert.deepEqual(await h.pull.push(h.threadId, "be"), { own: ["Half a thought"] });
  assert.equal(h.pulls().length, 0);
  assert.throws(() => h.hubTip("be", "export-csv"));
  assert.ok("number" in (await h.pull.open(h.threadId, { ...NEW("be"), sure: true })));
  h.commit("be", "One more");
  assert.ok("account" in (await h.pull.push(h.threadId, "be")));
});

test("Auto: files in no commit are named with their repo, then one pull request each, and the checks of all are watched", async (t) => {
  const h = await chat(t, { byItself: true });
  await h.rounds().took(h.threadId, "code");
  h.commit("fe", "Export button");
  h.commit("be", "Export route");
  writeFileSync(join(h.folder, "fe/left.ts"), "1\n");
  await h.tested();
  assert.match(String(await h.send()), /1 file in fe is changed but in no commit/);
  h.commit("fe", "The rest");
  await h.report("test", "none");
  await h.report("review", "clean");
  assert.match(String(await h.send()), /Pull requests \d+ and \d+ are open/);
  assert.deepEqual(h.pulls().map((p) => [p.name, p.base]), [["be", "main"], ["fe", "develop"]]);
  const [be, fe] = h.pulls().map((p) => p.number) as [number, number];
  await end(h);
  h.edit(fe, { checks: check("running") });
  await h.github(be, { checks: check("ok") });
  assert.equal(h.round().state, "running");
  const turns = h.a.turns.length;
  // GitHub shows the old commit for a moment after the fix.
  await h.github(fe, { checks: check("failed"), logs: { 5: "boom" }, headSha: h.hubTip("fe", "export-csv") });
  await until(() => h.a.turns.length > turns, "it is asked for a fix");
  assert.match(JSON.stringify(h.a.turns.at(-1)), /repo in the folder fe/);
  const [before, other] = [h.hubTip("fe", "export-csv"), h.hubTip("be", "export-csv")];
  h.commit("fe", "Fix the test");
  await end(h);
  await h.rounds().look(h.threadId);
  await until(() => h.hubTip("fe", "export-csv") !== before, "the fix is sent");
  assert.equal(h.hubTip("be", "export-csv"), other);
  await h.github(fe, { checks: check("ok"), headSha: h.hubTip("fe", "export-csv") });
  await until(() => h.round().state === "done", "it is over");
  assert.match(h.round().why!, new RegExp(`Pull requests ${be} and ${fe} are ready, all checks passed`));
});

test("Auto: nothing in any repo, nothing to open; commits of the user's own and “before the pull request” are asked first", async (t) => {
  await t.test("nothing", async (t) => {
    const h = await chat(t, { byItself: true, unsent: true });
    await h.rounds().took(h.threadId, "code");
    await h.tested();
    await h.send();
    assert.match(h.round().why!, /Nothing had to change/);
  });
  await t.test("own", async (t) => {
    const h = await chat(t, { byItself: true, unsent: true });
    await h.rounds().took(h.threadId, "code");
    h.commit("be", "Export route");
    await h.tested();
    assert.match(String(await h.send()), /The user looks at it first/);
    assert.match(h.round().ask!.text, /in be from the branch export-csv, into main\. Commits of yours in be .*“Half a thought”/);
    assert.equal(h.pulls().length, 0);
    await end(h);
    await h.team.decisions.answer(h.round().ask!.decisionId, { choice: "yes" }, id());
    await until(() => h.pulls().length === 1, "it is opened");
  });
});

test("Auto: the user wants nothing sent, also from the repos inside", async (t) => {
  const h = await chat(t, { byItself: true });
  await h.rounds().took(h.threadId, "code", "no");
  h.commit("fe", "Export button");
  await h.tested();
  await h.report("pull", "none");
  assert.match(h.round().why!, /on the branch export-csv in fe, in this chat’s own copy.*Nothing was sent/);
  assert.equal(h.pulls().length, 0);
  assert.throws(() => h.hubTip("fe", "export-csv"));
});

test("Auto: work on no branch of its own is not lost: the lead puts it on one first", async (t) => {
  const h = await chat(t, { byItself: true });
  await h.rounds().took(h.threadId, "code");
  // As a plain `git submodule update` leaves it.
  runGit(join(h.folder, "fe"), "switch", "-q", "--detach");
  h.commit("fe", "Export button");
  await h.tested();
  assert.match(String(await h.send()), /The commits in fe are on no branch of their own.*git switch -c/);
  assert.equal(h.round().state, "running");
});
