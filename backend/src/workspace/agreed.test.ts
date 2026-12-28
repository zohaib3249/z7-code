// Brainstorm: questions that wait, also over a restart, what is settled, and the way on to a plan.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item, QuestionPayload } from "../chats/types.ts";
import { registerRunMethods } from "../runs/methods.ts";
import { RunManager } from "../runs/RunManager.ts";
import type { FakeSession } from "../test/fakeProvider.ts";
import { until } from "../test/fakeClaude.ts";
import { startTestServer } from "../test/wsHarness.ts";
import { MethodRegistry } from "../ws/methods.ts";

async function setup(t: TestContext) {
  const s = await startTestServer();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-agreed-")));
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const project = s.store.createProject({ title: "shop", rootPath: dir });
  const { id: threadId } = s.store.createThread({ projectId: project.id, model: "claude-sonnet-4-5", runtimeMode: "approval-required", interactionMode: "plan", mode: "brainstorm", agentType: "planner", workspaceKind: "existing", worktreePath: dir });
  let n = 0;
  const runs = { now: s.runs };
  const methods = () => {
    const m = new MethodRegistry();
    registerRunMethods(m, runs.now, s.work);
    return m;
  };
  const send = async (text: string, more: Record<string, unknown> = {}) => {
    const r = await methods().call("thread.send", { commandId: `c${++n}`, threadId, text, ...more });
    if (!r.ok) throw new Error(r.error.message);
    return r.result as { kind: string };
  };
  const start = async (text = "Export the page") => (await send(text), s.provider.answering(text));
  const cards = () => s.store.getSnapshot(threadId, { window: false })!.items.filter((i) => i.type === "user_input_request") as Item<QuestionPayload>[];
  const messages = () => s.store.getSnapshot(threadId, { window: false })!.items.filter((i) => i.type === "user_message").map((i) => i.text);
  const restart = async () => {
    await runs.now.shutdown();
    const next = new RunManager({ db: s.db, store: s.store, stream: s.stream, provider: s.provider, asks: s.work.asks });
    t.after(() => next.shutdown());
    s.team.recover();
    next.recover();
    s.work.connect(next);
    runs.now = next;
  };
  return { ...s, runs, threadId, send, start, cards, messages, restart, thread: () => s.store.getThread(threadId)! };
}
const question = (text: string, options = ["Filtered", "All"], multiSelect = false) => ({ question: text, header: "x", multiSelect, options: options.map((label) => ({ label, description: "" })) });
const asks = (s: FakeSession, id: string, ...questions: ReturnType<typeof question>[]) => s.askFor(id, "AskUserQuestion", { questions });
const uses = (s: FakeSession, id: string, name: string, input: Record<string, unknown>) => {
  s.emit("event", { type: "tool.started", toolUseId: id, name: `mcp__user__${name}`, input });
  s.emit("event", { type: "tool.done", toolUseId: id, output: "Noted.", isError: false });
};

test("a question open at a restart stays open; its answer makes Claude go on, once", async (t) => {
  const s = await setup(t);
  asks(await s.start(), "q1", question("Which rows?"));
  assert.deepEqual([s.thread().runState, s.thread().badge], ["waiting", "question"]);
  await s.restart();
  assert.equal(s.cards()[0]!.status, "pending");
  assert.deepEqual([s.thread().runState, s.thread().badge, s.team.decisions.openCount()], ["finished", "question", 1]);
  await s.restart();
  assert.deepEqual([s.thread().badge, s.team.decisions.openCount()], ["question", 1], "a second time too");

  const id = s.cards()[0]!.payload.decisionId;
  await s.team.decisions.answer(id, { answers: { 1: ["Filtered"] } }, "a1");
  await assert.rejects(s.team.decisions.answer(id, { answers: { 1: ["All"] } }, "a2"), /already answered/);
  await until(() => s.provider.sessions.some((x) => /Which rows\?\n {2}Filtered\n/.test(x.current?.text ?? "")), "Claude gets the answer", 2000);
  assert.deepEqual([s.thread().badge, s.cards()[0]!.payload.answers, s.messages().length], [null, { 1: ["Filtered"] }, 2]);
});

test("what is written while Claude asks is the answer; sent again after a lost connection it is not a second message", async (t) => {
  const s = await setup(t);
  const claude = await s.start();
  asks(claude, "q1", question("Which rows?"), question("Which columns?", ["Name", "Date"], true));
  const one = { commandId: "same", picked: { 2: ["Name", "Date"] } };
  assert.equal((await s.send("only the visible ones", one)).kind, "answered");
  assert.equal((await s.send("only the visible ones", one)).kind, "answered");
  assert.deepEqual(claude.inputs[0]!.answers, { "Which rows?": "only the visible ones", "Which columns?": "Name, Date" });
  assert.equal(s.messages().length, 1);

  // Files don't fit into an answer, so they follow it.
  asks(claude, "q2", question("Which look?"));
  const file = s.work.attachments.add("look.txt", Buffer.from("blue"));
  await s.send("like this", { attachments: [file.id] });
  assert.match(Object.values(claude.inputs[1]!.answers as object)[0], /^like this\n\n\(More belongs/);
  claude.complete("ok");
  await s.provider.answering("This belongs to my answer.");
});

test("what the user writes answers the question of a helper; after a restart the helper is gone", async (t) => {
  const s = await setup(t);
  const claude = await s.start();
  claude.askFor("h1", "mcp__user__ask", { question: "Delete it?" }, { helper: "tester" });
  assert.equal((await s.send("Only the old one")).kind, "answered");
  assert.deepEqual(claude.inputs[0], { question: "Delete it?", answer: "Only the old one" });
  claude.askFor("h2", "mcp__user__ask", { question: "This one too?" }, { helper: "tester" });
  await s.restart();
  assert.equal(s.cards()[1]!.status, "cancelled", "the helper is gone; Claude asks again");
});

test("after a restart: another message instead of the answer closes the question, and so does putting the chat away", async (t) => {
  const s = await setup(t);
  asks(await s.start(), "q1", question("Which rows?"));
  await s.restart();
  await s.runs.now.dispatch({ commandId: "x", threadId: s.threadId, text: "from an automation" });
  assert.deepEqual([s.cards()[0]!.status, s.team.decisions.openCount(), s.thread().badge], ["cancelled", 0, null]);
  asks(await s.provider.answering("from an automation"), "q2", question("Again?"));
  await s.restart();
  await s.runs.now.archive(s.threadId, true);
  assert.deepEqual([s.cards()[1]!.status, s.team.decisions.openCount(), s.thread().badge], ["cancelled", 0, null]);
});

test("decisions: answers, what Claude noted, what is left out; the last word on a question counts", async (t) => {
  const s = await setup(t);
  const claude = await s.start();
  asks(claude, "q1", question("Which rows?"), question("Which columns?", ["Name", "Date"], true));
  assert.deepEqual(s.work.agreed.get(s.threadId).rows.map((r) => r.answer), [null, null]);
  await assert.rejects(s.work.agreed.plan(s.threadId), /Answer it first/);
  await assert.rejects(s.work.agreed.change(s.threadId, "z", { itemId: s.cards()[0]!.id, questionId: "1", answer: "All" }), /still waits/);
  await s.team.decisions.answer(s.cards()[0]!.payload.decisionId, { answers: { 2: ["Name", "Date"] }, text: "You decide" }, "a1");
  uses(claude, "t1", "agree", { question: "Where is the button?", answer: "Beside the date filter" });
  uses(claude, "t2", "leave_out", { what: "- Excel files\nscheduled exports" });
  const words = () => s.work.agreed.get(s.threadId).rows.map((r) => [r.question, r.answer, r.left]);
  assert.deepEqual(words(), [["Which rows?", "You decide", true], ["Which columns?", "Name, Date", false], ["Where is the button?", "Beside the date filter", false]]);
  uses(claude, "t3", "agree", { question: "which rows", answer: "Only the filtered ones" });
  assert.deepEqual(words()[0], ["Which rows?", "Only the filtered ones", false]);
  assert.deepEqual(s.work.agreed.get(s.threadId).leftOut, ["Excel files", "scheduled exports"]);
  claude.complete("That is all I need.");

  // Another answer later: Claude is told, and the list says the new one.
  const [rows] = s.work.agreed.get(s.threadId).rows;
  const change = { itemId: rows!.itemId, questionId: rows!.questionId, answer: "All" };
  await Promise.all([s.work.agreed.change(s.threadId, "same", change), s.work.agreed.change(s.threadId, "same", change)]);
  const told = "I changed my answer.\n\nWhich rows?\nBefore: Only the filtered ones\nNow: All";
  (await s.provider.answering(told)).complete("Fine.");
  assert.deepEqual([words()[0]![1], s.messages().filter((m) => m === told).length], ["All", 1]);
  await until(() => s.thread().runState === "finished", "the end");

  // Clicked twice: one message, now in Detail.
  await Promise.all([s.work.agreed.plan(s.threadId), s.work.agreed.plan(s.threadId)]);
  await s.work.agreed.plan(s.threadId);
  const plan = s.messages().filter((m) => m!.startsWith("Write the plan"));
  assert.deepEqual(plan, ["Write the plan from what we agreed.\n\n- Which rows? All\n- Which columns? Name, Date\n- Where is the button? Beside the date filter\n\nNot part of this: Excel files, scheduled exports"]);
  assert.deepEqual([s.thread().mode, s.thread().agentType], ["plan", "planner"]);
  assert.deepEqual(s.store.getSnapshot(s.threadId)!.runs.map((r) => r.mode), ["brainstorm", "brainstorm", "plan"]);
});

test("decisions: who decided and why; an agent can't change the user's, and is shown what hangs together", async (t) => {
  const s = await setup(t);
  const claude = await s.start();
  const [agree] = s.work.agreed.tools(s.threadId);
  uses(claude, "t1", "agree", { question: "Which columns?", answer: "Name and date", by: "user" });
  uses(claude, "t2", "agree", { question: "How is the file written?", answer: "Row by row as a stream", by: "you", why: "Big exports ran out of memory" });
  assert.deepEqual(s.work.agreed.get(s.threadId).rows.map((r) => [r.answer, r.by, r.why]), [["Name and date", "user", null], ["Row by row as a stream", "agent", "Big exports ran out of memory"]]);
  await assert.rejects(async () => agree!.run({ question: "which columns", answer: "Only the name", by: "you" }), /The user decided this: "Name and date"/);
  assert.equal(await agree!.run({ question: "Which columns?", answer: "Only the name", by: "user" }), "Noted.");
  assert.match(String(await agree!.run({ question: "Is there a header?", answer: "Yes, with the name of each column", by: "you" })), /hang together[^]*- Which columns\? Name and date \(the user decided\)$/);
  await assert.rejects(async () => agree!.run({ question: "Which columns?", answer: "x" }), /`by` is/);

  assert.match(s.work.agreed.note(s.threadId, "Please add the city to the columns"), /Already decided[^]*Which columns\? Name and date[^]*note it again/);
  assert.equal(s.work.agreed.note(s.threadId, "Thanks, what else is open?"), "", "nothing to do with one of them");
  claude.complete("ok");
  await until(() => s.thread().runState === "finished", "the end");
  const row = s.work.agreed.get(s.threadId).rows[1]!;
  await s.work.agreed.change(s.threadId, "c", { itemId: row.itemId, questionId: null, answer: "All at once" });
  assert.ok(s.messages().at(-1)!.startsWith("I decided this differently."));
  assert.deepEqual(s.work.agreed.get(s.threadId).rows[1]!.by, "user", "now it is the user's");
  assert.equal(s.work.agreed.get(s.threadId).rows[1]!.why, null);
});

test("the team works in every mode; an agent the user picked stays", async (t) => {
  const s = await setup(t);
  s.work.chats.set(s.threadId, "auto", "lead");
  assert.equal(s.thread().agentType, "lead");
  s.work.chats.set(s.threadId, "debug", "reviewer");
  s.work.chats.set(s.threadId, "auto", "reviewer");
  assert.equal(s.thread().agentType, "reviewer");
});
