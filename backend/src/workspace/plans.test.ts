// Plan: what Claude shows becomes a version, the user changes, refuses or starts it, and Claude is told each of it once.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changesText, fileText, moveText, type Plan, planGaps, planLines, planOnly, planPart, planPath, readChanges, readFileText, readMove, readPlan } from "../../../shared/plan.ts";
import type { MethodName, MethodParams, MethodResult } from "../../../shared/protocol.ts";
import { commentsForClaude } from "../chats/comments.ts";
import { registerRunMethods } from "../runs/methods.ts";
import type { FakeSession } from "../test/fakeProvider.ts";
import { until } from "../test/fakeClaude.ts";
import { startTestServer } from "../test/wsHarness.ts";
import { chatTools } from "../tools/chatTools.ts";
import { csvPlan, SMALL_PLAN } from "../test/fakePlans.ts";
import { PLAN_TOOL } from "../tools/planTool.ts";
import { MethodRegistry } from "../ws/methods.ts";
import { registerWorkMethods } from "./methods.ts";

/** One from before there were all the parts: it opens, starts and can be changed. */
const OLD = { title: "Download reports as CSV", summary: "A button saves the rows.", steps: [{ title: "Turn rows into CSV", details: "Commas and quotes", files: [{ path: "src/csv.ts", how: "new" as const }] }, { title: "Add the button", details: "", files: [{ path: "a.txt", how: "changed" as const }] }], risk: "Big files are slow" };
const PLAN = planOnly(OLD);

async function setup(t: TestContext) {
  const s = await startTestServer();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-plans-")));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "First");
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const project = s.store.createProject({ title: "shop", rootPath: dir });
  const { id: threadId } = s.store.createThread({ projectId: project.id, model: "claude-sonnet-4-5", runtimeMode: "approval-required", interactionMode: "plan", mode: "plan", agentType: "planner", workspaceKind: "existing", worktreePath: dir });
  const m = new MethodRegistry();
  registerRunMethods(m, s.runs, s.work);
  registerWorkMethods(m, s.work, s);
  const call = async <M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> => {
    const r = await m.call(method, params, true);
    if (!r.ok) throw new Error(r.error.message);
    return r.result as MethodResult<M>;
  };
  let n = 0;
  const send = async (text: string) => (await call("thread.send", { commandId: `c${++n}`, threadId, text }), s.provider.answering(text));
  const show = (to: FakeSession, plan: object = OLD, isError = false) => {
    const toolUseId = `p${++n}`;
    to.emit("event", { type: "tool.started", toolUseId, name: "mcp__user__plan", input: { ...plan } });
    to.emit("event", { type: "tool.done", toolUseId, output: "ok", isError });
  };
  const idle = () => until(() => !["running", "queued", "waiting"].includes(s.store.getThread(threadId)!.runState), "the answer to end");
  const planned = async (text = "Plan it") => {
    const claude = await send(text);
    show(claude);
    claude.complete("It is ready.", `m${++n}`);
    await idle();
    return (await call("plans.get", { threadId })).versions.at(-1)!;
  };
  const states = async () => (await call("plans.get", { threadId })).versions.map((v) => `${v.version} ${v.by} ${v.state}`);
  return { ...s, dir, git, threadId, call, send, show, planned, idle, states, thread: () => s.store.getThread(threadId)! };
}

test("a plan is shown, waits in the Inbox, and starts coding once, however often it is clicked", async (t) => {
  const s = await setup(t);
  const v = await s.planned();
  assert.deepEqual([v.version, v.by, v.state, v.steps, s.thread().badge], [1, "claude", "open", PLAN.steps, "plan"]);
  const [d] = s.team.decisions.listOpen();
  assert.deepEqual([d!.kind, d!.title, d!.details], ["plan", PLAN.title, { itemId: v.itemId, problem: PLAN.summary, steps: ["Turn rows into CSV", "Add the button"], files: 2, minutes: null, dollars: null }]);
  writeFileSync(join(s.dir, "a.txt"), "changed\n");
  writeFileSync(join(s.dir, "other.txt"), "x\n");
  s.git("add", ".");
  s.git("commit", "-qm", "Somebody else");
  assert.deepEqual((await s.call("plans.get", { threadId: s.threadId })).moved, { files: ["a.txt", "other.txt"], inPlan: 1 });

  await Promise.all([s.call("plans.start", { threadId: s.threadId, itemId: v.itemId }), s.call("plans.start", { threadId: s.threadId, itemId: v.itemId }), s.team.decisions.answer(d!.id, { choice: "start" }, "a1")]);
  const claude = await s.provider.answering("Start coding from the plan.");
  assert.match(claude.current!.text, /<plan>\n# Download reports as CSV\n\n## Context\nA button saves the rows\.\n\n## Code changes\n1\. Turn rows into CSV\n {3}Commas and quotes\n {3}- src\/csv\.ts, new\n2\. Add the button\n {3}- a\.txt\n\n## Risks\n- Big files are slow\n<\/plan>/);
  assert.match(claude.current!.text, /changed since it was written[^\n]*"a\.txt", "other\.txt"/);
  assert.deepEqual([s.thread().mode, s.thread().badge, await s.states(), s.team.decisions.openCount()], ["auto", null, ["1 claude started"], 0]);
  assert.equal(s.store.getSnapshot(s.threadId)!.runs.length, 2);
  claude.complete("Done.");
  await s.idle();
  await assert.rejects(s.call("plans.save", { threadId: s.threadId, commandId: "e1", itemId: v.itemId, plan: PLAN, over: false }), /Coding has started/);
  await assert.rejects(s.call("plans.refuse", { threadId: s.threadId, itemId: v.itemId }), /Coding has started/);
});

test("a question after the plan is answered: the left bar says again that the plan waits", async (t) => {
  const s = await setup(t);
  await s.planned();
  const claude = await s.send("Also as JSON?");
  s.store.setBadge(s.threadId, "question");
  claude.complete("Yes.", "q1");
  await s.idle();
  s.store.setBadge(s.threadId, null);
  assert.equal(s.thread().badge, "plan");
});

test("the user's own version: kept once, Claude is told once, and nobody's newer one is lost", async (t) => {
  const s = await setup(t);
  const one = await s.planned();
  const mine = { ...PLAN, title: "Mine", steps: [PLAN.steps[0]!] };
  const save = (commandId: string, itemId: string, plan: object = mine, over = false) => s.call("plans.save", { threadId: s.threadId, commandId, itemId, plan: plan as typeof PLAN, over });
  assert.deepEqual(await save("e1", one.itemId), { state: "saved", version: 2 });
  assert.deepEqual(await save("e1", one.itemId), { state: "saved", version: 2 }, "a lost connection");
  await assert.rejects(save("e2", one.itemId, { ...mine, steps: [] }), /at least one step/);
  assert.deepEqual(await s.states(), ["1 claude replaced", "2 you open"]);
  assert.deepEqual(s.team.decisions.listOpen().map((d) => d.title), ["Mine"]);
  const three = await s.planned("Test it too");
  assert.match(s.provider.sessions.at(-1)!.turns.at(-1)!.text, /<note>The user changed the plan[\s\S]*# Mine[\s\S]*Test it too$/);
  assert.equal(three.version, 3);
  assert.deepEqual(await save("e3", "gone"), { state: "newer" });
  assert.deepEqual(await save("e3", "gone", mine, true), { state: "saved", version: 4 });
  await assert.rejects(s.call("plans.start", { threadId: s.threadId, itemId: three.itemId }), /newer version/);
  await s.send("a");
  s.provider.sessions.at(-1)!.complete("ok", "mm");
  await s.idle();
  const last = await s.send("b");
  assert.equal(last.current!.text, "b", "told once");
});

test("no to a plan: Claude is told, it can still be started; an empty one is never shown", async (t) => {
  const s = await setup(t);
  const claude = await s.send("Plan it");
  s.show(claude, { title: "x", steps: [] }, true);
  s.show(claude, { title: "x", steps: [] });
  claude.complete("Hm.");
  await s.idle();
  assert.deepEqual([await s.states(), s.thread().badge], [[], null]);
  const v = await s.planned("Again");
  await s.team.decisions.answer(s.team.decisions.listOpen()[0]!.id, { choice: "no" }, "a1");
  assert.deepEqual([await s.states(), s.thread().badge], [["1 claude refused"], null]);
  assert.match((await s.send("Something else")).current!.text, /^<note>The user said no to the last plan/);
  s.provider.sessions.at(-1)!.complete("ok", "m9");
  await s.idle();
  await s.call("plans.start", { threadId: s.threadId, itemId: v.itemId });
  await s.provider.answering("Start coding from the plan.");
  assert.deepEqual(await s.states(), ["1 claude started"]);
});

test("a change asked for in the Inbox goes to Claude; changing something on Auto without the plan closes the question", async (t) => {
  const s = await setup(t);
  await s.planned();
  await s.team.decisions.answer(s.team.decisions.listOpen()[0]!.id, { choice: "change", text: "Use a library" }, "a1");
  const claude = await s.provider.answering("Use a library");
  s.show(claude);
  claude.complete("ok", "m7");
  await s.idle();
  assert.equal(s.team.decisions.openCount(), 1);
  await s.call("thread.set", { threadId: s.threadId, mode: "auto", agent: "planner" });
  const on = await s.send("Just do it quickly");
  assert.equal(s.team.decisions.openCount(), 1, "only asking about it leaves it open");
  on.emit("event", { type: "tool.started", toolUseId: "w1", name: "mcp__user__way", input: { way: "code" } });
  assert.deepEqual([s.team.decisions.openCount(), s.thread().badge], [0, null]);
});

test("a start that waits can be taken back and clicked again", async (t) => {
  const s = await setup(t);
  const claude = await s.send("Plan it");
  s.show(claude);
  const itemId = (await s.call("plans.get", { threadId: s.threadId })).versions[0]!.itemId;
  await s.call("plans.start", { threadId: s.threadId, itemId });
  const waiting = s.store.getSnapshot(s.threadId)!.runs.at(-1)!;
  assert.equal(waiting.status, "queued");
  await s.call("waiting.remove", { threadId: s.threadId, runId: waiting.id });
  assert.deepEqual([await s.states(), s.thread().badge], [["1 claude open"], "plan"]);
  await s.call("plans.start", { threadId: s.threadId, itemId });
  claude.complete("ok");
  assert.match((await s.provider.answering("Start coding from the plan.")).current!.text, /<plan>/);
});

test("what Claude gives is made clean; lines, files and comments keep their words", async () => {
  assert.deepEqual(readPlan({ title: " a\nb ", steps: ["do it", { title: "", details: " ", files: [] }, { title: "c", files: ["/repo/x.ts, new", "./y.ts", { path: "y.ts", how: "odd" }] }] }, "/repo"), { plan: planOnly({ title: "a b", steps: [{ title: "do it", files: [] }, { title: "c", files: [{ path: "x.ts", how: "new" }, { path: "y.ts", how: "changed" }] }] as never }) });
  for (const [plan, problem] of [[{}, "title"], [{ title: "a" }, "steps"], [{ title: "a", steps: [{ details: "x" }] }, "step"], [{ title: "a", steps: [{ title: "b", files: ["../x"] }] }, "file"], [{ title: "a", steps: [{ title: "b".repeat(301) }] }, "long"]] as const) assert.deepEqual(readPlan(plan), { problem });
  assert.deepEqual(readFileText("a, b.ts, deleted"), { path: "a, b.ts", how: "deleted" });
  assert.equal(fileText({ path: "x", how: "new" }), "x, new");
  assert.deepEqual(planLines(PLAN).map((l) => l.key), ["title", "summary", "step.0", "details.0", "file.0.0", "step.1", "file.1.0", "risk.0"]);
  const c = { id: "1", side: "now" as const, line: 3, code: "Add the button", text: "Which one?" };
  assert.equal(commentsForClaude([{ ...c, path: planPath(2) }]), 'The user commented on these lines of the plan.\n- "Add the button"\n  Which one?\n\n');
  await assert.rejects(PLAN_TOOL.run({ title: "a" }), /no steps/);
  assert.ok(chatTools("plan").includes(PLAN_TOOL) && !chatTools("brainstorm").includes(PLAN_TOOL) && !chatTools("investigate").includes(PLAN_TOOL));
});

test("a step in another repo is given away there; the start of a plan for one repo says nothing about that", async (t) => {
  for (const repo of ["", "shop-api"]) {
    const s = await setup(t);
    const claude = await s.send("Plan it");
    const plan = csvPlan(false);
    s.show(claude, { ...plan, steps: [{ ...plan.steps[0]!, repo }, ...plan.steps.slice(1)] });
    claude.complete("ok", "m");
    await s.idle();
    await s.call("plans.start", { threadId: s.threadId, itemId: (await s.call("plans.get", { threadId: s.threadId })).versions[0]!.itemId });
    await until(() => s.provider.sessions.at(-1)?.current?.text.includes("<plan>") === true, "the start");
    const { text } = s.provider.sessions.at(-1)!.current!;
    if (repo === "") assert.doesNotMatch(text, /add_folder/);
    else assert.match(text, /in shop-api is done there[^]*mcp__user__add_folder[^]*\(coder, in shop-api\)/);
  }
});

test("a plan with a part missing goes back to Claude with what is missing, all at once; a whole one is shown", async () => {
  const good = csvPlan(false);
  for (const plan of [good, csvPlan(true), SMALL_PLAN]) assert.match(String(await PLAN_TOOL.run(plan as never)), /The user sees the plan/);
  const said = async (patch: object) => PLAN_TOOL.run({ ...good, ...patch } as never).then(() => "shown", (err: Error) => err.message);
  assert.match(await said({ summary: "", before: [], tests: [], after: [] }), /summary:[^]*before: files change[^]*after:[^]*tests: there is no test case/);
  const change = (what: string, how = "changed") => ({ steps: [{ title: "Do it", who: "coder", context: "Like b.ts:3", done: "npm test passes", files: [{ path: "a.ts", how, changes: [{ part: "", what }] }] }] });
  for (const what of ["", "Update the code", "Adjust as needed", "Changes"]) assert.match(await said(change(what)), /changes: say for a\.ts which function/, what);
  assert.equal(await said(change("Update the code to skip empty rows")), "shown");
  assert.match(await said({ steps: [{ title: "Do it", files: [] }] }), /who does step 1[^]*give step 1 its context[^]*for step 1 how one sees that it is done[^]*step 1 names no file/);
  assert.match(await said({ before: [{ text: "It adds the numbers" }] }), /before: give file and line/);
  assert.match(await said({ after: good.before }), /same as before/);
  assert.match(await said({ tests: [{ ...good.tests[0], expect: "" }] }), /what must come out for “Two rows[^]*of the kind stays/);
  assert.match(await said({ command: "" }), /the command that runs/);
  assert.match(await said({ where: "In /Users/me/work/shop-api/src/a.ts", command: "cd /home/me/shop && npm test" }), /places: \/Users\/me\/work\/shop-api\/src\/a\.ts, \/home\/me\/shop is a folder of this computer/);
  assert.match(await said({ repos: [{ repo: "api", uses: "", state: "works", why: "" }] }), /for api say what it uses and why it still works/);
  // Something all new has no "before", and nothing that has to stay.
  assert.deepEqual(planGaps((readPlan({ ...good, before: [], tests: [good.tests[0]], ...change("Holds the new settings page", "new") }) as { plan: Plan }).plan), []);
});

test("what the user writes by hand comes out as it went in, and each agent can read its own part", () => {
  const { plan } = readPlan(csvPlan(false)) as { plan: Plan };
  for (const f of plan.steps.flatMap((s) => s.files)) assert.deepEqual(readChanges(changesText(f.changes)), f.changes);
  assert.deepEqual(readChanges("save(id: string): Writes it\n    a();\n\n    b();\nNo part here"), [{ part: "save(id: string)", what: "Writes it", code: "a();\n\nb();" }, { part: "", what: "No part here", code: "" }]);
  for (const m of [...plan.before, ...plan.after].filter((m) => m.at === null || /:\d/.test(m.at))) assert.deepEqual(readMove(moveText(m)), m);
  assert.deepEqual(readMove("Sums them (in cents)"), { text: "Sums them (in cents)", at: null });
  assert.match(planPart(plan, "tests"), /A comma in a name \(edge case; src\/reports\/csv\.test\.ts\)[^]*Must come out:[^]*Run:\nnpm test$/);
  assert.match(planPart(plan, "changes"), /1\. Turn rows into CSV[^]*Context: Do it like money[^]*csv\.ts, new[^]*Done when: `npm test/);
  assert.match(planPart(plan, "context"), /api-server: Sends the rows[^]*Still works/);
  const keys = planLines(plan).map((l) => l.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("another mode: Claude is told once how it goes and that the old one is over, also after its memory is gone", async (t) => {
  const s = await setup(t);
  const said = async (text: string, mode?: "auto" | "brainstorm" | "plan" | "debug") => {
    if (mode) await s.call("thread.set", { threadId: s.threadId, mode, agent: "planner" });
    const claude = await s.send(text);
    const { text: whole } = claude.current!;
    claude.complete("ok", `mode-${text}`);
    await s.idle();
    return whole;
  };
  assert.match(await said("a"), /^<mode>\n# How the plan is made/);
  assert.equal(await said("b"), "b");
  assert.match(await said("c", "auto"), /^<mode>\nThe user switched this chat from Detail to Auto\. What you were told about Detail is over[^]*call mcp__user__way first\.\n<\/mode>\n\nc$/);
  assert.equal(await said("d"), "d");
  const e = await said("e", "brainstorm");
  assert.match(e, /from Auto to Brainstorm[^]*These tools are gone: mcp__user__way, mcp__user__plan, mcp__user__report\. From now on nothing may be changed\.[^]*# How a brainstorm goes/);
  assert.match(await said("f", "debug"), /from Brainstorm to Debug[^]*# How a mistake is found/);
  s.store.setClaudeSession(s.threadId, null, false);
  assert.match(await said("g"), /^<mode>\n# How a mistake is found/);
  assert.deepEqual(s.store.getSnapshot(s.threadId)!.runs.map((r) => r.mode), ["plan", "plan", "auto", "auto", "brainstorm", "debug", "debug"]);
});
