import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { stepName, type AutoStop } from "../../../shared/auto.ts";
import { DIRECT, directTool, NO, YES } from "../tools/direct.ts";
import { saysKeep } from "./kept.ts";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { runGit } from "../test/fakeGitHub.ts";
import type { FakeSession } from "../test/fakeProvider.ts";

/** "coder: Maya" -> "coder": which name one gets is not looked at here. */
const noName = (title: string) => title.replace(/: .+$/, "");

const TESTS = "node --test";
let n = 0;

async function home(t: TestContext, { stop = "needed", from = { new: "export-csv" } }: { stop?: AutoStop; from?: { new: string } | { branch: string } | { here: true } } = {}) {
  const h = await autoHome(t, { byItself: true });
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: `start-${++n}`, projectId: h.project.id, mode: "auto", agent: "lead", from, text: "Add the export", attachments: [], stop });
  const view = () => h.rounds().view(threadId);
  const round = () => view().round!;
  const steps = () => round().steps.map((s) => s.state).join(" ");
  const report = async (step: string, outcome: string, more: Record<string, string> = {}) => h.rounds().tool(threadId).run({ step, outcome, line: `${step} is over`, short: outcome, ...more });
  const run = (a: FakeSession, tool: string, input: Record<string, unknown>, isError = false) => {
    const toolUseId = `tool-${++n}`;
    a.emit("event", { type: "tool.started", toolUseId, name: tool, input } as never);
    a.emit("event", { type: "tool.done", toolUseId, name: tool, output: "", isError } as never);
  };
  /** Changed, committed, tested, read. */
  const doWork = async (a: FakeSession) => {
    await h.rounds().took(threadId, "code");
    run(a, "Edit", { file_path: join(a.opts.cwd, "export.ts") });
    h.commit(a, "export.ts", `export const csv = ${++n};\n`, "Add the export");
    await report("code", "done");
    run(a, "Bash", { command: TESTS });
    await report("test", "passed", { command: TESTS });
    await report("review", "clean");
  };
  const PULL = { title: "Export as CSV", text: "For the reports" };
  const open = async (a: FakeSession) => report("pull", "done", PULL);
  const say = (text: string) => h.runs.dispatch({ commandId: `say-${++n}`, threadId, text });
  const pulls = () => h.now().pulls ?? [];
  const number = () => (pulls()[0] as { number: number }).number;
  /** GitHub says something new, and it is looked at. */
  const github = async (patch: Record<string, unknown>) => {
    h.edit(number(), patch);
    (h.auto.pull as unknown as { known: Map<string, unknown> }).known.clear();
    await h.rounds().look(threadId);
  };
  const ended = () => until(() => h.store.getThread(threadId)!.runState === "finished", "it ended");
  const lines = () => h.store.allOfType(threadId, "notice").map((i) => i.text);
  const answers = () => (h.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE thread_id = ?").get(threadId) as { n: number }).n;
  return { ...h, answers, threadId, view, round, steps, report, run, doWork, open, say, pulls, number, github, ended, lines, PULL };
}
const check = (state: string) => [{ name: "Unit tests", state, runId: 5 }];

test("a question gets an answer and no steps", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  assert.equal(await h.rounds().took(h.threadId, "answer"), "");
  a.complete("It is in limits.ts.");
  await h.ended();
  await h.rounds().look(h.threadId);
  assert.deepEqual([h.view().round, a.turns.length], [null, 1]);
});

test("the whole way: steps, a pull request opened once by the app, the checks, the end", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  assert.equal(h.steps(), "skipped done done done now next");
  assert.equal(h.pulls().length, 0);
  assert.match(String(await h.open(a)), /is open and the app watches/);
  assert.equal(h.pulls().length, 1);
  assert.match(String(await h.open(a)), /the app sends it/);
  assert.equal(h.pulls().length, 1);
  a.complete("Done.");
  await h.ended();
  await h.github({ checks: check("running") });
  assert.equal(h.round().steps[5]!.state, "now");
  await h.github({ checks: check("ok") });
  assert.deepEqual([h.round().state, h.steps()], ["done", "skipped done done done done done"]);
  assert.match(h.lines().at(-1)!, /ready, all checks passed/);
  assert.equal(a.turns.length, 1);
});

test("“passed” is not only the agent's word", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.report("code", "done");
  const passed = (command: string) => h.report("test", "passed", { command });
  await assert.rejects(passed(TESTS), /saw no run/);
  await assert.rejects(passed(`${TESTS} | tail`), /pipe/);
  await assert.rejects(passed(`${TESTS} || true`), /pipe/);
  await assert.rejects(passed("ls"), /tests nothing/);
  h.run(a, "Bash", { command: TESTS }, true);
  await assert.rejects(passed(TESTS), /ended with an error/);
  h.run(a, "Bash", { command: TESTS });
  await new Promise((r) => setTimeout(r, 5));
  h.run(a, "Edit", { file_path: join(a.opts.cwd, "x.ts") });
  await assert.rejects(passed(TESTS), /changed after this run/);
  h.run(a, "Bash", { command: TESTS });
  await passed(TESTS);
  await h.report("review", "clean");
  h.commit(a, "later.ts", "1\n", "Later");
  assert.match(String(await h.open(a)), /files changed after the tests/);
  assert.equal(h.pulls().length, 0);
});

test("failing tests: three tries, then the user is asked; without a question it stops and says so", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.report("code", "done");
  assert.match(String(await h.report("test", "failed")), /try 1 of 3/);
  assert.match(String(await h.report("test", "failed")), /try 2 of 3/);
  assert.match(String(await h.report("test", "failed")), /Ask the user/);
  a.complete("I can't.");
  await until(() => h.round().state === "paused", "it stops");
  assert.match(h.round().why!, /failed 3 times/);
  assert.equal((await h.waits("auto")).details.what, "held");
});

test("no tests in the repo: said, and it goes on; no checks on GitHub: it ends", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  h.commit(a, "export.ts", "1\n", "Add");
  await h.report("code", "done");
  assert.match(String(await h.report("test", "none")), /nothing was tested/);
  assert.equal(h.round().steps[2]!.state, "skipped");
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  await new Promise((r) => setTimeout(r, 1050));
  await h.github({});
  assert.match(h.round().why!, /has no checks/);
});

test("before the pull request: asked first, nothing is sent until then, and only once", async (t) => {
  const h = await home(t, { stop: "pull" });
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Look at it.");
  const d = await h.waits("auto");
  assert.deepEqual([h.pulls().length, h.round().state, h.steps().split(" ")[4]], [0, "asking", "asks"]);
  await assert.rejects(async () => h.tip("export-csv"));
  await Promise.all([h.team.decisions.answer(d.id, { choice: "yes" }, "one"), h.team.decisions.answer(d.id, { choice: "yes" }, "two").catch(() => {})]);
  assert.equal(h.pulls().length, 1);
  assert.equal(h.round().steps[5]!.state, "now");
});

test("the plan first: changes are refused until the user starts it", async (t) => {
  const h = await home(t, { stop: "plan" });
  const a = await h.agent();
  const call = (tool: string, input: Record<string, unknown>) => h.rounds().check(h.threadId, { tool, input, cwd: a.opts.cwd, helper: null });
  assert.match((call("Write", { file_path: "/x" }) as { block: string }).block, /plan before anything changes/);
  assert.equal(call("Read", { file_path: "/x" }), null);
  await h.rounds().took(h.threadId, "code");
  await assert.rejects(h.report("plan", "done"), /with the plan tool/);
  await assert.rejects(h.report("code", "done"), /not started the plan/);
  h.run(a, "mcp__user__plan", { title: "Export", summary: "s", steps: [{ title: "Write it", text: "", files: [] }], risk: "" });
  assert.match(String(await h.report("plan", "done")), /starts it/);
  a.complete("Here is the plan.");
  const d = await h.waits("plan");
  await h.ended();
  assert.equal(h.round().state, "asking");
  await h.work.plans.start(h.threadId, d.details.itemId);
  await until(() => a.turns.length === 2 || h.provider.sessions.length === 2, "the plan starts");
  assert.equal(call("Write", { file_path: "/x" }), null);
  assert.equal(h.steps(), "done now next next next next");
});

test("nothing is pushed by an agent", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  for (const command of ["git push", "git -C . push origin x", "npm test && gh pr create --fill", "gh pr merge 4"]) assert.ok("block" in h.rounds().check(h.threadId, { tool: "Bash", input: { command }, cwd: a.opts.cwd, helper: "coder" })!, command);
  assert.equal(h.rounds().check(h.threadId, { tool: "Bash", input: { command: "git commit -m push" }, cwd: a.opts.cwd, helper: null }), null);
});

test("pause in the middle of a step, a second click on Continue does nothing", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.rounds().pause(h.threadId);
  await until(() => h.store.getThread(h.threadId)!.runState !== "running", "it stopped");
  assert.deepEqual([h.round().state, h.round().steps[1]!.since], ["paused", null]);
  await assert.rejects(h.report("code", "done"), /paused/);
  await Promise.all([h.rounds().goOn(h.threadId), h.rounds().goOn(h.threadId)]);
  await until(() => h.provider.sessions.some((s) => s.current?.text.includes("Go on with the work")), "it goes on");
  assert.equal(h.store.getSnapshot(h.threadId)!.runs.length, 2);
  assert.equal(h.round().state, "running");
  void a;
});

test("it ends without saying a step is over: asked to go on twice, then it stops", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  a.complete("I did something.");
  for (let i = 2; i < 4; i++) {
    await until(() => a.turns.length === i && a.current !== null, "asked again", 5000);
    assert.match(a.current!.text, /Go on with the work/);
    a.complete("Hm.", `m${i}`);
  }
  await until(() => h.round().state === "paused", "it stops");
  assert.match(h.round().why!, /without finishing/);
});

test("“I take over” holds for what comes after it, until the user hands it back", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  a.complete("I did something.");
  for (let i = 2; i < 4; i++) {
    await until(() => a.turns.length === i && a.current !== null, "asked again", 5000);
    a.complete("Hm.", `m${i}`);
  }
  await h.team.decisions.answer((await h.waits("auto")).id, { choice: "no" }, "no");
  assert.deepEqual([h.round().state, h.view().taken], ["stopped", true]);
  const quiet = async (rounds = h.rounds()) => {
    const before = h.answers();
    await h.say("Now change the other file");
    const b = await h.agent();
    assert.match(b.current!.text, /The user took this work over/);
    assert.match(await rounds.took(h.threadId, "code"), /no steps to report/);
    await assert.rejects(h.report("test", "none"), /took this work over/);
    h.run(b, "Edit", { file_path: join(b.opts.cwd, "other.ts") });
    b.complete("Changed.", `q${before}`);
    await h.ended();
    await rounds.look(h.threadId);
    assert.deepEqual([h.answers(), h.round().state, h.view().taken], [before + 1, "stopped", true]);
    assert.equal(h.team.decisions.listOpen().length, 0);
  };
  await quiet();
  await quiet(h.restart());
  await h.rounds().handBack(h.threadId);
  assert.equal(h.view().taken, false);
  await h.say("Now the next one");
  const c = await h.agent();
  assert.doesNotMatch(c.current!.text, /took this work over/);
  assert.match(await h.rounds().took(h.threadId, "code"), /goes by itself/);
  assert.equal(h.round().state, "running");
  await h.rounds().takeOver(h.threadId);
  assert.deepEqual([h.round().state, h.view().taken], ["stopped", true]);
});

test("the agent makes the list for this work, changes it on the way, and what has to be seen stays on it", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  const set = async (...steps: [string, string][]) => h.rounds().stepsTool(h.threadId).run({ steps: steps.map(([kind, name]) => ({ kind, name })) } as never);
  const list = () => h.round().steps.map((s) => `${stepName(s)}: ${s.state}`);
  const part = (name: string) => h.report("part", "done", { name });
  await assert.rejects(set(["test", "Test"], ["code", "Code"]), /in this order/);
  await assert.rejects(set(["pull", "Send"], ["part", "Deploy"]), /last step/);
  await assert.rejects(set(["part", "Look"], ["part", "look"]), /same name/);
  assert.match(String(await set(["part", "Find the cause"], ["code", "Fix the total"], ["part", "Look at the page"])), /Go on with “Find the cause”/);
  assert.deepEqual(list(), ["Find the cause: now", "Fix the total: next", "Look at the page: next", "Test and fix: next", "Pull request: next", "Watch checks: next"]);
  await assert.rejects(h.report("code", "done"), /Find the cause/);
  assert.match(String(await part("Find the cause")), /the change itself/);
  h.run(a, "Edit", { file_path: join(a.opts.cwd, "export.ts") });
  h.commit(a, "export.ts", "1\n", "Fix");
  assert.match(String(await h.report("code", "done")), /“Look at the page”/);
  await set(["code", "Fix the total"], ["part", "Look at the page"], ["part", "Write the docs"]);
  assert.deepEqual(list().slice(0, 4), ["Find the cause: done", "Fix the total: done", "Look at the page: now", "Write the docs: next"]);
  assert.match(String(await part("")), /“Write the docs”/);
  assert.match(String(await part("write the docs")), /Now the tests/);
  h.run(a, "Bash", { command: TESTS });
  assert.match(String(await h.report("test", "passed", { command: TESTS })), /report step "pull"/);
  assert.match(String(await h.open(a)), /is open and the app watches/);
  assert.equal(h.pulls().length, 1);
  await assert.rejects(set(["code", "More"]), /list stays/);
  assert.deepEqual(list().slice(-3), ["Test and fix: done", "Pull request: done", "Watch checks: now"]);
});

test("doing it right away: one yes, also with questions off, nothing holds it back, and the steps are back after it", async (t) => {
  const h = await home(t);
  h.team.settings.update({ noQuestions: true });
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  const push = { toolUseId: "p1", tool: "Bash", input: { command: "git push origin main" }, cwd: a.opts.cwd } as never;
  const held = () => h.rounds().check(h.threadId, push) as { block?: string } | null;
  assert.match(held()!.block!, /do_directly/);
  const direct = () => directTool((sends) => h.rounds().direct(h.threadId, sends));
  const call = { what: "Commit, push and merge into main.", skips: "review", sends: "yes" };
  assert.match(String(await direct().run({ ...call, answer: NO })), /usual steps/);
  await assert.rejects(async () => direct().run(call), /no answer/);
  assert.match(held()!.block!, /Blocked/);
  a.askFor("d1", DIRECT, call);
  await until(() => h.runs.asking(h.threadId) !== null, "the card is there though questions are off");
  assert.match(String(await direct().run({ ...call, answer: YES })), /Do all of it now/);
  assert.equal(held(), null);
  assert.deepEqual([h.round().state, h.view().taken], ["stopped", true]);
  a.complete("Merged.");
  await h.ended();
  await h.rounds().look(h.threadId);
  assert.equal(h.answers(), 1);
  await h.say("Now the next one");
  const b = await h.agent();
  assert.doesNotMatch(b.current!.text, /took this work over/);
  assert.equal(h.view().taken, false);
  assert.match(await h.rounds().took(h.threadId, "code"), /goes by itself/);
  assert.match(held()!.block!, /do_directly/);
});

test("a round the user took over before that was kept counts too", async (t) => {
  const h = await home(t);
  await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.rounds().takeOver(h.threadId);
  h.db.prepare("UPDATE auto_rounds SET data_json = json_set(json_remove(data_json, '$.taken'), '$.why', 'You took it over from here.')").run();
  assert.equal(h.view().taken, true);
});

test("only a document changed: no tests and no pull request by themselves; code: they start", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  h.run(a, "Edit", { file_path: join(a.opts.cwd, "docs/NOTES.md") });
  a.complete("Written down.");
  await h.ended();
  await h.rounds().look(h.threadId);
  assert.deepEqual([h.view().round, h.answers()], [null, 1]);
  await h.say("And the code");
  const b = await h.agent();
  h.run(b, "Edit", { file_path: join(b.opts.cwd, "docs/NOTES.md") });
  h.run(b, "Edit", { file_path: join(b.opts.cwd, "export.ts") });
  b.complete("Done.", "m2");
  await until(() => b.current?.text.includes("You changed files") === true, "the steps start");
});

test("asked once about a step: after the user wrote something else, it ends without asking again", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  a.complete("I did something.");
  for (let i = 2; i < 4; i++) {
    await until(() => a.turns.length === i && a.current !== null, "asked again", 5000);
    a.complete("Hm.", `m${i}`);
  }
  await h.waits("auto");
  await h.say("Do this other thing");
  const b = await h.agent();
  await h.rounds().took(h.threadId, "code");
  b.complete("Did it.", "m9");
  await until(() => h.round().state === "stopped", "it ends");
  assert.deepEqual([h.answers(), h.view().taken, h.team.decisions.listOpen().length], [4, false, 0]);
  assert.match(h.round().why!, /asked about it once/);
});

test("the user writes in the middle: the lead is told once, and the work goes on after", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.say("Is the file big?");
  const call = { tool: "Read", input: { file_path: "/x" }, cwd: a.opts.cwd, helper: null };
  assert.match((h.rounds().check(h.threadId, call) as { note: string }).note, /wrote something meanwhile/);
  assert.equal(h.rounds().check(h.threadId, call), null);
  a.complete("One moment.");
  await until(() => a.current?.text.includes("Is the file big?") === true, "it gets the question");
  assert.match(a.current!.text, /in the middle of the work/);
  a.complete("No.");
  await until(() => a.current?.text.includes("Go on with the work") === true, "it goes on");
  assert.equal(h.round().steps[1]!.state, "now");
});

test("a failed check is fixed by the lead and sent by the app, three times at most", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  await h.github({ checks: check("failed") });
  await until(() => a.current?.text.includes("A check failed") === true, "it is asked to fix it");
  assert.equal(await h.rounds().took(h.threadId, "code").then((s) => /The app sends it/.test(s)), true);
  // Looked at again meanwhile: not asked twice.
  await h.rounds().look(h.threadId);
  const head = h.commit(a, "fix.ts", "1\n", "Fix");
  a.complete("Fixed.");
  await until(() => h.tip("export-csv") === head, "the fix is sent");
  assert.equal(h.round().steps[5]!.state, "now");
  await h.github({ checks: check("ok"), headSha: head });
  assert.equal(h.round().state, "done");
});

test("closed on GitHub meanwhile: it ends; merged too", async (t) => {
  for (const [state, wanted] of [["CLOSED", "stopped"], ["MERGED", "done"]]) {
    await t.test(state!, async (t) => {
      const h = await home(t);
      const a = await h.agent();
      await h.doWork(a);
      await h.open(a);
      a.complete("Done.");
      await h.ended();
      await h.github({ state: state!.toLowerCase() });
      assert.equal(h.round().state, wanted);
    });
  }
});

test("in the user's own folder nothing is sent", async (t) => {
  const h = await home(t, { from: { here: true } });
  const a = await h.agent();
  await h.doWork(a);
  // It ends after the review: nothing is asked to be committed, and a late report begins nothing.
  assert.match(String(await h.open(a).catch((e: Error) => e.message)), /The work is over/);
  assert.deepEqual([h.pulls().length, h.round().state], [0, "done"]);
  assert.match(h.round().why!, /your own folder.*put them on a new branch/);
});

test("nothing changed at the end: no pull request; files in no commit: the lead commits first", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.report("code", "done");
  await h.report("test", "none");
  writeFileSync(join(a.opts.cwd, "new.ts"), "1\n");
  assert.match(String(await h.open(a)), /in no commit/);
  assert.equal(h.round().state, "running");
  h.commit(a, "new.ts", "1\n", "New");
  h.run(a, "Bash", { command: "x" });
  const h2 = await h.open(a);
  assert.match(String(h2), /is open/);
  await t.test("and with none", async (t) => {
    const e = await home(t);
    await e.agent();
    await e.rounds().took(e.threadId, "code");
    await e.report("code", "nothing");
    assert.match(e.round().why!, /Nothing had to change/);
    assert.equal(e.pulls().length, 0);
  });
});

test("archived while it works: over; a restart in the middle of the checks goes on looking", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  h.restart();
  await h.github({ checks: check("ok") });
  assert.equal(h.round().state, "done");
  await t.test("archived", async (t) => {
    const e = await home(t);
    await e.agent();
    await e.rounds().took(e.threadId, "code");
    await e.runs.archive(e.threadId, true);
    assert.equal(e.round().state, "stopped");
  });
});

test("chats of automations have no round, and their events wait while one holds the branch", async (t) => {
  const h = await home(t);
  await h.agent();
  await h.rounds().took(h.threadId, "code");
  await until(() => h.rounds().holds({ host: "github.com", owner: "acme", name: "web-shop" }, "export-csv"), "it has the branch");
  const { threadId } = await h.work.chats.start({ commandId: randomUUID(), projectId: h.project.id, mode: "auto", agent: "lead", from: { new: "other" }, text: "x", attachments: [], source: "schedule" });
  assert.equal(await h.rounds().took(threadId, "code"), "");
  assert.deepEqual([h.rounds().view(threadId).can, h.rounds().view(threadId).round], [false, null]);
});

test("Claude's limit: it says until when; an error: it stops and says why", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  const resetAt = new Date(Date.now() + 3_600_000).toISOString();
  a.end({ status: "failed", failure: { kind: "usage_limit", message: "Limit", resetAt } } as never);
  await until(() => h.store.getThread(h.threadId)!.runState === "limited", "it waits");
  assert.deepEqual([h.round().state, h.round().waitsUntil], ["running", resetAt]);
  await h.runs.stop(h.threadId);
  await h.say("Try now");
  const b = await h.agent();
  b.end({ status: "failed", failure: { kind: "provider_error", message: "Claude is not there." } } as never);
  await until(() => h.round().state === "paused", "it stops");
  assert.equal(h.round().why, "Claude is not there.");
});

test("Stop on the card about a limit: the work stops because the user said so", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  h.db.prepare("UPDATE runs SET started_at = ? WHERE thread_id = ?").run(new Date(Date.now() - 10 * 3_600_000).toISOString(), h.threadId);
  a.askFor("t1", "Bash", { command: "pnpm test" });
  await h.runs.answerApproval(h.threadId, (await h.waits("limit")).key, { choice: "stop" });
  await until(() => h.round().state === "paused", "it stops");
  assert.match(h.round().why!, /^You stopped it/);
});

test("the left bar: it works until the checks are over, a question does not end that", async (t) => {
  const h = await home(t);
  const badge = () => h.store.getThread(h.threadId)!.badge;
  const a = await h.agent();
  await h.doWork(a);
  assert.equal(badge(), "auto");
  h.store.setBadge(h.threadId, "question");
  h.store.setBadge(h.threadId, null);
  assert.equal(badge(), "auto");
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  await h.github({ checks: check("running"), mergeable: "MERGEABLE" });
  assert.equal(badge(), "auto");
  h.edit(h.number(), { checks: check("ok") });
  (h.auto.pull as unknown as { known: Map<string, unknown> }).known.clear();
  await h.auto.pull.get(h.threadId);
  assert.deepEqual([h.round().state, badge()], ["running", "auto"], "not ready to merge while it still looks");
  await h.github({ checks: check("ok") });
  assert.equal(h.round().state, "done");
  await until(() => badge() === "ready", "ready to merge");
});

test("a step that was left out and is done later no longer says so", async (t) => {
  const h = await home(t);
  await h.agent();
  await h.rounds().took(h.threadId, "code");
  const plan = () => h.round().steps[0]!;
  assert.deepEqual([plan().state, plan().words], ["skipped", "Not needed here"]);
  await h.rounds().took(h.threadId, "plan");
  assert.deepEqual([plan().state, plan().words], ["now", null]);
});

/** Agents of the lead, as Claude Code tells about them. */
function helpers(h: Awaited<ReturnType<typeof home>>, a: FakeSession) {
  const start = (id: string, name = "coder", description = "Turn rows into CSV") => a.emit("event", { type: "tool.started", toolUseId: id, name: "Agent", input: { subagent_type: name, description, prompt: description } } as never);
  const end = (id: string, isError = false) => a.emit("event", { type: "tool.done", toolUseId: id, name: "Agent", output: "Done.", isError } as never);
  const call = (id: string, file: string) => h.rounds().check(h.threadId, { tool: "Edit", input: { file_path: join(a.opts.cwd, file) }, cwd: a.opts.cwd, helper: "coder", helperId: id, callId: `call-${id}` });
  /** Its first call, so that it is known who it is. */
  const begin = (id: string) => a.emit("event", { type: "tool.started", toolUseId: `call-${id}`, name: "Read", input: { file_path: "x" }, parent: id } as never);
  return { start, end, call, begin };
}

test("two agents on one file: the second reads it again first; a failed one is shown", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  const { start, end, call, begin } = helpers(h, a);
  for (const id of ["one", "two"]) [start(id), begin(id)];
  assert.equal(call("one", "csv.ts"), null);
  assert.match((call("two", "csv.ts") as { block: string }).block, /another agent \(coder: Turn rows, “Turn rows into CSV”\) just changed this file\. Read it/);
  assert.equal(call("two", "button.ts"), null);
  end("one", true);
  assert.equal(call("two", "csv.ts"), null);
  assert.deepEqual(h.round().helpers.map((x) => [noName(x.title), x.stage, x.state]), [["coder", "code", "failed"], ["coder", "code", "working"]]);
  // The lead decides what to do about it; the work isn't over.
  assert.equal(h.round().state, "running");
});

test("a check that a helper lets do is not the review of the whole", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  const { start } = helpers(h, a);
  start("one");
  a.emit("event", { type: "tool.started", toolUseId: "inner", name: "Agent", input: { subagent_type: "reviewer", description: "x", prompt: "x" }, parent: "one" } as never);
  start("own", "reviewer");
  assert.deepEqual(h.round().helpers.map((x) => [noName(x.title), x.stage]), [["coder", "code"], ["reviewer", "code"], ["reviewer", "review"]]);
});

test("told something: only that agent gets it, once; stopped: nothing more is done; too late: the chat gets it", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  const { start, end, call, begin } = helpers(h, a);
  for (const id of ["one", "two"]) [start(id), begin(id)];
  const [one, two] = h.round().helpers.map((x) => x.id) as [string, string];
  const desk = h.helpers;
  await desk.tell(h.threadId, "n1", one, "Use semicolons");
  await desk.tell(h.threadId, "n1", one, "Use semicolons");
  assert.equal(call("two", "b.ts"), null);
  assert.match((call("one", "a.ts") as { note: string }).note, /from the user.*: Use semicolons$/);
  assert.equal(call("one", "a.ts"), null);
  assert.deepEqual(h.helpers.view(h.threadId, one).notes.map((n) => [n.id, n.text, n.state]), [["n1", "Use semicolons", "read"]]);
  desk.stop(h.threadId, one);
  assert.ok("block" in call("one", "a.ts")!);
  end("one");
  await until(() => h.round().helpers[0]!.state === "stopped", "it says so");
  await desk.tell(h.threadId, "n2", two, "And a test");
  end("two");
  await until(() => h.helpers.view(h.threadId, two).notes[0]!.state === "passed on", "it is passed on");
  assert.equal(h.answers(), 2);
});

test("the app was closed in the middle of a step and the answer did not come back: it stops there and asks", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  await h.report("code", "done");
  h.db.prepare("UPDATE runs SET status = 'interrupted', completed_at = ? WHERE thread_id = ?").run(new Date(Date.now() - 600_000).toISOString(), h.threadId);
  const rounds = h.restart();
  await rounds.look(h.threadId);
  assert.deepEqual([h.round().state, h.round().steps[2]!.state], ["paused", "now"]);
  assert.match(h.round().ask!.text, /closed in the middle/);
  assert.equal(a.turns.length, 1);
});

test("checks that never finish: it stops looking and asks", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  await h.github({ checks: check("running") });
  assert.equal(h.round().steps[5]!.words, "0 of 1 done");
  (h.rounds() as unknown as { live: Map<string, { data: { watch: { since: string } } }> }).live.get(h.threadId)!.data.watch.since = new Date(Date.now() - 2 * 3_600_000).toISOString();
  await h.github({ checks: check("running") });
  assert.match(h.round().ask!.text, /still run after more than an hour/);
});

test("not on GitHub: the work ends with what to do about it", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  runGit(h.path, "remote", "remove", "origin");
  await h.open(a);
  assert.deepEqual([h.pulls().length, h.round().state], [0, "done"]);
  assert.match(h.round().why!, /The work is done on the branch export-csv\. .+/);
});

test("a repo on the chat's list goes along: its tests count too, it gets a pull request of its own, and that one is watched", async (t) => {
  const h = await home(t);
  h.clone(h.onHub("acme", "web-api", { "README.md": "api\n" }), "web-api");
  h.change((w) => w.accounts![0]!.repos!.push({ owner: "acme", name: "web-api" }));
  await h.work.github.refresh();
  const a = await h.agent();
  await h.work.folders.tool(h.threadId).run({ folder: "web-api" });
  const there = h.store.getThread(h.store.partsOf(h.threadId)[0]!)!.worktreePath!;
  await h.doWork(a);
  writeFileSync(join(there, "send.ts"), "1\n");
  assert.match(String(await h.open(a)), /[Tt]est/, "changed after the tests");
  h.run(a, "Bash", { command: `${TESTS} again` });
  await h.report("test", "passed", { command: `${TESTS} again` });
  await h.report("review", "clean");
  assert.match(String(await h.open(a)), /1 file in web-api is changed but in no commit/);
  runGit(there, "add", "-A");
  runGit(there, "commit", "-q", "-m", "Send it");
  assert.match(String(await h.open(a)), /are open and the app watches their checks/);
  assert.deepEqual(h.pulls().map((p) => (p as unknown as { name: string }).name).sort(), ["web-api", "web-shop"]);
  a.complete("Done.");
  await h.ended();
  for (const p of h.pulls()) h.edit((p as { number: number }).number, { checks: check("ok") });
  await h.github({});
  assert.equal(h.round().state, "done");
  assert.match(h.lines().at(-1)!, /are ready, all checks passed/);
});

test("a comment on its pull request is left alone by the automation while Auto works, and taken when that is over", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  await h.look();
  h.auto.engine.turn("comment", true);
  h.says(h.number(), "sara", "Is it per user?");
  await h.look();
  assert.equal(h.last("comment"), null);
  await h.github({ checks: check("ok") });
  assert.equal(h.round().state, "done");
  await h.look();
  assert.notEqual(h.last("comment"), null);
});

const HERE = "Not sent, as you wanted";
const settled = (h: Awaited<ReturnType<typeof home>>) => until(() => h.provider.sessions.some((s) => s.current !== null), "it is asked");

test("nothing is sent, because the user said so: said with the way or at the end, and whatever is reported later", async (t) => {
  for (const early of [true, false]) {
    await t.test(early ? "with the way" : "at the end", async (t) => {
      const h = await home(t);
      const a = await h.agent();
      if (early) assert.match(await h.rounds().took(h.threadId, "code", "no"), /up to the commit\. Nothing is sent/);
      await h.doWork(a);
      const said = String(early ? await h.open(a) : await h.report("pull", "none"));
      assert.match(said, /^Nothing was sent/);
      assert.deepEqual([h.pulls().length, h.round().state, h.steps(), h.round().steps[4]!.words], [0, "done", "skipped done done done skipped skipped", HERE]);
      assert.match(h.lines().at(-1)!, /done on the branch export-csv, in this chat’s own copy.*because you wanted it so.*Create pull request/);
      assert.throws(() => h.tip("export-csv"));
      // It says so again, or tries it itself: the same.
      await assert.rejects(h.open(a), /The work is over/);
      assert.match((h.rounds().check(h.threadId, { tool: "Bash", input: { command: "git push origin export-csv" }, cwd: a.opts.cwd, helper: null }) as { block: string }).block, /wants nothing sent/);
      a.complete("Done.");
      await h.ended();
      await h.rounds().look(h.threadId);
      assert.deepEqual([h.pulls().length, a.turns.length], [0, 1]);
      // The user's own click.
      await h.auto.pull.open(h.threadId, { ...h.PULL, draft: false, commandId: "click" });
      assert.equal(h.pulls().length, 1);
    });
  }
});

test("what is in no commit is committed first, also when nothing is sent", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  writeFileSync(join(a.opts.cwd, "new.ts"), "1\n");
  await h.report("test", "none");
  await h.report("review", "clean");
  assert.match(String(await h.report("pull", "none")), /in no commit/);
  assert.equal(h.round().state, "running");
});

test("the wish is taken back, also after a restart: the user is asked once, then it goes on to the checks", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code", "no");
  await h.doWork(a);
  h.restart();
  assert.match(String(await h.open(a)), /^Nothing was sent/);
  a.complete("Done.");
  await h.ended();
  await new Promise((r) => setTimeout(r, 5));
  await h.say("Open the pull request after all");
  await settled(h);
  assert.match(String(await h.open(a)), /looks at it first/);
  assert.equal(h.pulls().length, 0);
  h.provider.sessions.find((s) => s.current)!.complete("Look at it.");
  const d = await h.waits("auto");
  await (h.rounds() as unknown as { deps: { decisions: typeof h.team.decisions } }).deps.decisions.answer(d.id, { choice: "yes" }, "yes");
  assert.deepEqual([h.pulls().length, h.steps()], [1, "skipped done done done done now"]);
});

test("another message is not a yes: “not yet”, then a message, then a wrong report", async (t) => {
  const h = await home(t, { stop: "pull" });
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Look at it.");
  await h.team.decisions.answer((await h.waits("auto")).id, { choice: "no" }, "no");
  await h.say("Leave it on my computer, I look later");
  await settled(h);
  assert.match(String(await h.open(a)), /looks at it first/);
  assert.equal(h.pulls().length, 0);
});

test("an agent that overlooks the wish: the words of the user are enough to be asked first", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.say("And no pull request please.");
  await h.doWork(a);
  assert.match(String(await h.open(a)), /looks at it first/);
  assert.equal(h.pulls().length, 0);
});

test("a step is over only when its agents are; what the user writes meanwhile goes into the same answer, and “no pull request” holds", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.rounds().took(h.threadId, "code");
  a.emit("event", { type: "tool.started", toolUseId: "h1", name: "Agent", input: { subagent_type: "coder", description: "The export", prompt: "Do it" } } as never);
  for (const [step, outcome] of [["code", "done"], ["test", "passed"], ["pull", "done"]] as const) await assert.rejects(h.report(step, outcome, { ...h.PULL, command: TESTS }), /still works, so this step is not over\. End your turn/);
  a.busy = true;
  await h.say("And no pull request please.");
  assert.deepEqual([h.answers(), a.added.map((x) => x.from), /no pull request/.test(a.added[0]!.text)], [1, ["user"], true]);
  a.emit("event", { type: "tool.done", toolUseId: "h1", output: "Done.", isError: false } as never);
  a.busy = false;
  await h.doWork(a);
  assert.match(String(await h.open(a)), /looks at it first/);
  assert.equal(h.pulls().length, 0);
});

test("while the checks are watched: nothing more is sent once the user says so", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  await h.doWork(a);
  await h.open(a);
  a.complete("Done.");
  await h.ended();
  const before = h.tip("export-csv");
  await h.github({ checks: check("failed") });
  await until(() => a.current?.text.includes("A check failed") === true, "it is asked to fix it");
  // The app's own message says "don't push" too. That is not the user's wish.
  await h.rounds().took(h.threadId, "code", "no");
  assert.equal(h.round().state, "running");
  h.commit(a, "fix.ts", "1\n", "Fix");
  await h.say("Don't push anything more");
  a.complete("Fixed.");
  await until(() => a.current?.text.includes("anything more") === true, "it hears it");
  await h.rounds().took(h.threadId, "answer", "no");
  a.complete("All right.");
  await until(() => h.round().state === "done", "it ends");
  assert.equal(h.tip("export-csv"), before);
  assert.match(h.round().why!, /Nothing more is sent/);
});

test("what sounds like the wish, and what doesn't", () => {
  for (const s of ["no pull request", "Fix it but don't push", "don’t open a PR yet", "Do not create a pull request.", "keep it local", "only locally please", "without pushing", "Never send it to GitHub"]) assert.equal(saysKeep(s), true, s);
  for (const s of ["Fix the export", "open a pull request", "Don't push to main", "push notifications don't arrive", "It shows only local time", "Run the tests. Don't push: I do that.", "no comma. Then push it"]) assert.equal(saysKeep(s), false, s);
});

test("points of the user on the checklist come before the pull request; after two times the user is asked", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  const change = (c: Parameters<typeof h.checklist.change>[1]) => h.checklist.change(h.threadId, c);
  change({ do: "add", key: "a", text: "Also as Excel" });
  await h.rounds().took(h.threadId, "code");
  h.run(a, "Edit", { file_path: join(a.opts.cwd, "export.ts") });
  h.commit(a, "export.ts", "export const csv = 1;\n", "Add the export");
  await h.report("code", "done");
  h.run(a, "Bash", { command: TESTS });
  await h.report("test", "passed", { command: TESTS });
  assert.match(String(await h.report("review", "clean")), /still open: \(id p1\) “Also as Excel”[^]*I added[^]*report step "review" again/);
  assert.match(String(await h.open(a)), /report step "pull" again/);
  assert.equal(h.pulls().length, 0);
  assert.match(String(await h.open(a)), /can't go on like this/);
  assert.match(h.round().why!, /still open: Also as Excel/);
  change({ do: "state", id: "p1", state: "out" });
  a.complete("Not done.");
  await h.ended();
  await h.rounds().goOn(h.threadId);
  await h.agent();
  assert.match(String(await h.open(a)), /is open and the app watches/);
});

test("what the user writes on the checklist about sending counts like a message", async (t) => {
  const h = await home(t);
  const a = await h.agent();
  h.checklist.change(h.threadId, { do: "add", key: "a", text: "Commit it, but don't push" });
  h.checklist.change(h.threadId, { do: "state", id: "p1", state: "done" });
  await h.doWork(a);
  await h.open(a);
  assert.equal(h.pulls().length, 0);
  assert.equal(h.round().ask?.what, "pull");
});
