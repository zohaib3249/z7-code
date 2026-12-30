// What the user is asked, what is remembered of the answer, and the same question in the Inbox.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalPayload, Item, QuestionPayload, RuntimeMode } from "../chats/types.ts";
import type { AgentSnapshot } from "../skills/types.ts";
import { until } from "../test/fakeClaude.ts";
import { startTestServer } from "../test/wsHarness.ts";
import { seedThread } from "../test/fixtures.ts";
import { RunManager } from "./RunManager.ts";
import { kindOf } from "./kinds.ts";
import { asksAtEnd, DECIDE, DECIDED_TEXT, NOT_ASKED } from "./noQuestions.ts";

async function setup(t: TestContext, runtimeMode: RuntimeMode = "auto-accept-edits") {
  const s = await startTestServer();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "z7-asks-")));
  t.after(async () => {
    await s.server.close();
    await s.runs.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const newChat = () => seedThread(s.store, { worktreePath: dir, runtimeMode }).id;
  const threadId = newChat();
  let n = 0;
  const ask = async (text: string, to = threadId) => {
    const { runId } = await s.runs.dispatch({ commandId: `c${++n}`, threadId: to, text });
    return { runId, session: await s.provider.answering(text) };
  };
  const cards = (id = threadId) => s.store.getSnapshot(id, { window: false })!.items.filter((i) => i.type === "approval_request") as Item<ApprovalPayload>[];
  const answer = (card: Item<ApprovalPayload>, choice: string, text?: string) => s.team.decisions.answer(card.payload.decisionId!, { choice, ...(text ? { text } : {}) }, `a${++n}`);
  const ended = (id: string) => until(() => s.store.getRun(id)!.completedAt !== null, "the end", 2000);
  return { ...s, dir, threadId, newChat, ask, cards, answer, ended };
}

test("what no guardrail is against runs by itself; what one asks about, or what leaves the folder, waits for the user", async (t) => {
  const { ask, cards, answer, team, dir } = await setup(t);
  const { session } = await ask("go");
  session.askFor("t1", "Bash", { command: "pnpm test" });
  session.askFor("t2", "Edit", { file_path: join(dir, "a.ts"), old_string: "a", new_string: "b" });
  assert.deepEqual([session.answers, cards()], [[["t1", true], ["t2", true]], []]);

  session.askFor("t3", "Bash", { command: "pnpm add papaparse", description: "The CSV step needs it" });
  session.askFor("t4", "Bash", { command: "touch /elsewhere/x" });
  session.askFor("t5", "Read", { file_path: "/elsewhere/x" }, { blockedPath: "/elsewhere" });
  const [install, touch, read] = cards();
  const { decisionId, ...said } = install!.payload;
  assert.deepEqual(said, { tool: "Bash", input: { command: "pnpm add papaparse", description: "The CSV step needs it" }, blockedPath: null, allowed: null, title: "Install papaparse?", words: "run pnpm add papaparse", why: "The CSV step needs it", guardrail: "Install a package", always: "commands that start with `pnpm add`", limit: null, helper: null });
  assert.deepEqual([touch!.payload.guardrail, touch!.payload.always], [null, "exactly this command"]);
  assert.match(read!.payload.why!, /outside this chat's folder/);
  const open = team.decisions.listOpen();
  assert.deepEqual(open.map((d) => d.title), ["Install papaparse?", "Run this command?", "Read this file?"]);
  assert.equal(open[0]!.id, decisionId);

  await answer(install!, "once");
  await answer(touch!, "no", "Use the folder tmp");
  assert.deepEqual(session.answers.slice(2), [["t3", true], ["t4", false, "Use the folder tmp"]]);
  assert.deepEqual(cards().map((c) => [c.status, c.payload.answer ?? null]), [["resolved", "once"], ["resolved", "no"], ["pending", null]]);
  await assert.rejects(answer(install!, "no"), /already answered/);
});

test('what a "never" guardrail is against is refused here too, also when the check before the call did not run', async (t) => {
  for (const mode of ["auto-accept-edits", "approval-required"] as const) {
    const { ask, cards, team } = await setup(t, mode);
    team.guard.save(null, null, "never", "run terraform apply", false);
    const { session } = await ask("go");
    session.askFor("t1", "Bash", { command: "pnpm publish" });
    session.askFor("t2", "Bash", { command: "cd infra && terraform apply -auto-approve" });
    session.askFor("t3", "Bash", { command: "rm -rf /elsewhere" }, { blockedPath: "/elsewhere" });
    assert.deepEqual(session.answers.map(([id, yes]) => [id, yes]), [["t1", false], ["t2", false], ["t3", false]], mode);
    assert.ok(session.answers.every(([, , why]) => why), "Claude is told why");
    assert.deepEqual([cards(), team.decisions.listOpen()], [[], []]);
  }
});

test("in a chat that asks first, everything is asked", async (t) => {
  const { ask, cards } = await setup(t, "approval-required");
  const { session } = await ask("go");
  session.askFor("t1", "Bash", { command: "pnpm test" });
  assert.equal(cards().length, 1);
});

test('"Always in this chat": that kind, that guardrail, this chat; can be taken back; a block still wins', async (t) => {
  const { ask, cards, answer, team, threadId, newChat, work, ended } = await setup(t);
  const { session, runId } = await ask("go");
  session.askFor("t1", "Bash", { command: "pnpm add a" });
  await answer(cards()[0]!, "chat");
  session.askFor("t2", "Bash", { command: "pnpm add b" });
  assert.equal(cards().length, 1, "not asked again");
  session.askFor("t3", "Bash", { command: "npm install b" });
  session.askFor("t4", "Bash", { command: "pnpm add c && touch /etc/x" });
  assert.equal(cards().length, 3);
  assert.deepEqual(work.asks.list(threadId).map((a) => [a.words, a.example]), [["commands that start with `pnpm add`", "run pnpm add a"]]);
  session.complete("ok");
  await ended(runId);

  const other = await ask("other", newChat());
  other.session.askFor("t1", "Bash", { command: "pnpm add b" });
  assert.equal(cards(other.session.threadId).length, 1);
  other.session.complete("ok", "m2");

  // A new guardrail of the user counts from now on, also over what was always allowed.
  team.guard.save(null, null, "ask", "run pnpm add", false);
  team.guard.save(null, null, "never", "run pnpm add evil", false);
  assert.equal(work.asks.look(threadId, { type: "approval.requested", requestId: "x", tool: "Bash", input: { command: "pnpm add evil" }, blockedPath: null, cwd: "/", helper: null }, null) === null, false);
  work.asks.takeBack(threadId, work.asks.list(threadId)[0]!.id);
  const again = await ask("again");
  again.session.askFor("t9", "Bash", { command: "pnpm add b" });
  assert.equal(cards().filter((c) => c.status === "pending").length, 1);
});

test("Stop, a withdrawn request and a restart close the question in the Inbox too, with the reason", async (t) => {
  const { ask, cards, answer, team, runs, threadId, ended, store, db, stream, provider, work } = await setup(t);
  const { session, runId } = await ask("go");
  session.askFor("t1", "Bash", { command: "pnpm add a" });
  await runs.stop(threadId);
  await ended(runId);
  assert.equal(team.decisions.openCount(), 0);
  await assert.rejects(answer(cards()[0]!, "once"), /no longer needs/);

  const b = await ask("more");
  b.session.askFor("t2", "Bash", { command: "pnpm add a" });
  await runs.shutdown();
  assert.equal(team.decisions.openCount(), 1);
  const next = new RunManager({ db, store, stream, provider, asks: work.asks });
  t.after(() => next.shutdown());
  next.recover();
  assert.equal(team.decisions.openCount(), 0);
  await assert.rejects(answer(cards()[1]!, "once"), /closed before you answered/);
});

test("a limit: asked before the next action; going on asks what is still to ask; stop stops", async (t) => {
  const { ask, cards, answer, team, db, threadId, ended, store } = await setup(t);
  const { session, runId } = await ask("go");
  const began = (hoursAgo: number) => db.prepare("UPDATE runs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), runId);
  began(1);
  session.askFor("t1", "Bash", { command: "pnpm add a" });
  const [limit] = cards();
  assert.equal(limit!.payload.limit!.what, "time");
  assert.equal(limit!.payload.always, null);
  assert.deepEqual(team.decisions.listOpen().map((d) => d.kind), ["limit"]);
  await answer(limit!, "more");
  assert.deepEqual(session.answers, [], "the guardrail behind it still asks");
  await answer(cards()[1]!, "once");
  assert.deepEqual(session.answers, [["t1", true]]);
  began(10);
  session.askFor("t2", "Bash", { command: "pnpm test" });
  await answer(cards()[2]!, "stop");
  await ended(runId);
  assert.deepEqual([store.getRun(runId)!.status, session.answers.at(-1)], ["interrupted", ["t2", false]]);
  assert.ok(threadId);
});

test("the kind of a command: its first words where they say enough, else exactly it", () => {
  const key = (command: string) => kindOf("Bash", { command, description: "x" }, "/r").key;
  assert.equal(key("pnpm add a"), key("pnpm add b"));
  assert.equal(key("npm run test"), key("npm run test -- --watch"));
  assert.notEqual(key("npm run test"), key("npm run deploy"));
  for (const c of ["sudo pnpm add a", "X=1 pnpm add a", "pnpm add a; rm b", "pnpm add $(x)", "pnpm add a > /etc/x", "pnpm exec a", 'sh -c "pnpm add a"', "rm a"]) assert.match(key(c), /^Bash \{/, c);
});

test("what the user writes answers Claude first, else the only helper that asks; with two of them each has its card", async (t) => {
  const { ask, runs, threadId } = await setup(t);
  const { session } = await ask("go");
  const asking = () => runs.asking(threadId)?.payload.questions[0]!.question ?? null;
  session.askFor("q1", "mcp__user__ask", { question: "Which prizes?" }, { helper: "planner" });
  assert.equal(asking(), "Which prizes?");
  session.askFor("q2", "mcp__user__ask", { question: "Which table?" }, { helper: "tester" });
  assert.equal(asking(), null);
  session.askFor("q3", "AskUserQuestion", { questions: [{ question: "Which rows?", header: "Rows", options: [{ label: "A", description: "" }, { label: "B", description: "" }], multiSelect: false }] });
  assert.equal(asking(), "Which rows?");
});

test("questions of Claude and of a helper: a card in the chat and in the Inbox, answered with picks or own words", async (t) => {
  const { ask, team, store, threadId, ended } = await setup(t);
  const { runId, session } = await ask("go");
  session.askFor("q1", "AskUserQuestion", { questions: [{ question: "Which rows?", header: "Rows", options: [{ label: "Filtered", description: "What is on the screen" }, { label: "All", description: "" }], multiSelect: false }, { question: "Which columns?", header: "Columns", options: [{ label: "Name", description: "" }, { label: "Date", description: "" }], multiSelect: true }] });
  session.askFor("q2", "mcp__user__ask", { question: "Delete the old table?", choices: "- Yes\n- No" }, { helper: "tester" });
  const cards = () => store.getSnapshot(threadId, { window: false })!.items.filter((i) => i.type === "user_input_request") as Item<QuestionPayload>[];
  assert.deepEqual(cards()[0]!.payload.questions, [
    { id: "1", question: "Which rows?", options: [{ label: "Filtered", note: "What is on the screen" }, { label: "All", note: null }], multiple: false },
    { id: "2", question: "Which columns?", options: [{ label: "Name", note: null }, { label: "Date", note: null }], multiple: true },
  ]);
  assert.deepEqual(team.decisions.listOpen().map((d) => [d.kind, d.title]), [["question", "Claude has 2 questions"], ["question", "Delete the old table?"]]);
  assert.equal(store.getThread(threadId)!.runState, "waiting");
  const [a, b] = cards();
  await assert.rejects(team.decisions.answer(a!.payload.decisionId, { answers: {} }, "x"), /Pick an answer/);
  await team.decisions.answer(a!.payload.decisionId, { answers: { 1: ["All"], 2: ["Name", "Date"] }, text: "Name first" }, "y");
  assert.deepEqual(session.inputs[0]!.answers, { "Which rows?": "All", "Which columns?": "Name, Date (Name first)" });
  await team.decisions.answer(b!.payload.decisionId, { answers: {}, text: "Only on the test database" }, "z");
  assert.deepEqual(session.inputs[1], { question: "Delete the old table?", answer: "Only on the test database" });
  assert.deepEqual(cards().map((c) => [c.status, c.payload.helper, c.payload.text]), [["resolved", null, "Name first"], ["resolved", "tester", "Only on the test database"]]);
  assert.equal(store.getThread(threadId)!.runState, "running");
  session.complete("ok");
  await ended(runId);
});

test("questions switched off: every one is answered at once, what needs an OK is refused, nothing waits; a limit still asks", async (t) => {
  const { ask, cards, team, store, threadId, ended } = await setup(t);
  team.settings.update({ noQuestions: true });
  const { runId, session } = await ask("go");
  const first = session.current!.text;
  session.askFor("q1", "AskUserQuestion", { questions: [{ question: "Which rows?", header: "Rows", options: [{ label: "All", description: "" }, { label: "Some", description: "" }], multiSelect: false }] });
  session.askFor("q2", "mcp__user__ask", { question: "Delete the old table?", choices: "- Yes\n- No" }, { helper: "tester" });
  assert.deepEqual([session.inputs[0]!.answers, session.inputs[1]!.answer], [{ "Which rows?": DECIDE }, DECIDE]);
  session.askFor("t1", "Bash", { command: "pnpm add papaparse" });
  session.askFor("t2", "Bash", { command: "pnpm test" });
  assert.deepEqual(session.answers.slice(2), [["t1", false, NOT_ASKED], ["t2", true]]);
  assert.deepEqual([cards(), team.decisions.listOpen(), store.getThread(threadId)!.runState], [[], [], "running"]);
  const asked = store.getSnapshot(threadId, { window: false })!.items.filter((i) => i.type === "user_input_request") as Item<QuestionPayload>[];
  assert.deepEqual(asked.map((i) => [i.status, i.payload.text, i.payload.notAsked]), [["resolved", DECIDED_TEXT, true], ["resolved", DECIDED_TEXT, true]], "the chat shows what it wanted to know");
  team.guard.limits.reached = () => ({ what: "time", limit: 30, used: 30 });
  session.askFor("t9", "Bash", { command: "pnpm test" });
  assert.equal(cards()[0]!.payload.title, "This chat used its time. Go on?", "a limit is the user's own stop");
  session.complete("ok");
  await ended(runId);
  team.guard.limits.reached = () => null;

  // Switched in the middle of a chat: each message says how it is.
  assert.match(first, /switched questions off/);
  team.settings.update({ noQuestions: false });
  const next = await ask("and now");
  assert.doesNotMatch(next.session.current!.text, /switched questions off/);
  next.session.askFor("t3", "Bash", { command: "pnpm add papaparse" });
  assert.equal(cards().at(-1)!.payload.title, "Install papaparse?");
});

test("an answer that ends with a question goes on, but not in a brainstorm", () => {
  for (const text of ["Done.\n\nShall I push it?", "**Which one do you want?**", "Is this right? \n"]) assert.match(asksAtEnd(text, "auto")!, /Decide it yourself/);
  for (const text of ["Done.", "Is it slow? No.", "Why?\nBecause of the index.", ""]) assert.equal(asksAtEnd(text, "auto"), null);
  assert.equal(asksAtEnd("What is it for?", "brainstorm"), null);
});
