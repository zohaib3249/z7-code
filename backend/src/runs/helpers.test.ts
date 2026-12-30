import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { MethodRegistry, PAGE_ONLY_MESSAGE } from "../ws/methods.ts";
import { registerHelperMethods } from "./helperMethods.ts";

let n = 0;

/** A chat in Code whose agent starts others, as Claude Code tells about them. */
async function home(t: TestContext) {
  const h = await autoHome(t, { byItself: true });
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: `s${++n}`, projectId: h.project.id, mode: "auto", agent: null, from: { new: null }, text: "Look around", attachments: [] });
  const a = await h.agent();
  const emit = (e: object) => a.emit("event", e as never);
  const start = (id: string, name = "Explore") => emit({ type: "tool.started", toolUseId: id, name: "Agent", input: { subagent_type: name, description: `Task of ${id}`, prompt: `Do ${id}` } });
  const does = (id: string, call: string, name = "Read", input: object = { file_path: "x" }) => emit({ type: "tool.started", toolUseId: call, name, input, parent: id });
  const check = (id: string, callId: string, tool = "Read") => h.rounds().check(threadId, { tool, input: { file_path: "x" }, cwd: a.opts.cwd, helper: "Explore", helperId: `agent-${id}`, callId });
  const end = (id: string) => emit({ type: "tool.done", toolUseId: id, output: "Found it.", isError: false });
  const list = () => h.helpers.list(threadId);
  const idOf = (at: number) => list()[at]!.id;
  const messages = () => h.db.prepare("SELECT r.status, r.queue_held AS held, i.text FROM runs r JOIN items i ON i.id = r.user_item_id WHERE r.thread_id = ? ORDER BY r.ordinal").all(threadId) as { status: string; held: number; text: string }[];
  return { ...h, threadId, a, emit, start, does, check, end, list, idOf, messages };
}

test("in any chat: they are listed with their state and time, and one gets what the user wrote at its next step", async (t) => {
  const h = await home(t);
  h.start("one");
  h.start("two");
  // The call is asked about before it is known whose it is, and there are two of a kind.
  await h.helpers.tell(h.threadId, "n1", h.idOf(1), " Only the tests ");
  assert.equal(h.check("two", "c1"), null);
  h.does("two", "c1");
  h.does("two", "c2", "Edit", { file_path: join(h.a.opts.cwd, "limits.ts") });
  assert.match((h.check("two", "c2") as { note: string }).note, /^Message from the user, sent in Z7 Code: Only the tests$/);
  assert.equal(h.check("two", "c3"), null, "once");
  const [a, b] = h.list().map((x) => x.title) as [string, string];
  assert.match(`${a} ${b}`, /^Searcher: [\w -]+ Searcher: [\w -]+$/);
  assert.notEqual(a, b);
  assert.deepEqual([h.helpers.back(h.threadId, "one"), h.helpers.back(h.threadId, "two")], [`The user sees this agent as “${a}”.`, `From Z7 Code: while ${b} worked, the user wrote to it: Only the tests\n\nThe user sees this agent as “${b}”.`], "the main agent hears whose words they were");
  h.end("one");
  const [one, two] = h.list();
  assert.deepEqual([one!.title, one!.state, one!.task, two!.title, two!.state, two!.files], [a, "done", "Task of one", b, "working", ["limits.ts"]]);
  assert.ok(one!.endedAt! >= one!.startedAt && two!.endedAt === null);
  assert.deepEqual(h.helpers.view(h.threadId, two!.id).notes.map((x) => [x.text, x.state]), [["Only the tests", "read"]]);
  assert.deepEqual(h.helpers.items(h.threadId, two!.id).map((i) => i.type), ["subagent", "tool_call", "file_change"]);
  h.does("two", "c4", "Bash", { command: "npm test" });
  h.a.askFor("c4", "Bash", { command: "npm test" }, { blockedPath: "/elsewhere", helper: "Explore" });
  await until(() => h.list()[1]!.state === "needs", "it waits for the user");
  assert.equal(h.list()[0]!.state, "done");
  assert.deepEqual(h.helpers.items(h.threadId, two!.id).map((i) => i.type).slice(3), ["command", "approval_request"]);
});

test("what comes with its last step is not lost: it goes on once more", async (t) => {
  const h = await home(t);
  h.start("one");
  await h.helpers.tell(h.threadId, "n1", h.idOf(0), "And the docs");
  assert.match((h.check("one", "c1", "SubagentHandback") as { block: string }).block, /And the docs/);
  assert.equal(h.check("one", "c2", "SubagentHandback"), null);
});

test("too late: the main agent gets it; an archived chat says so and nothing is kept as sent", async (t) => {
  const h = await home(t);
  h.start("one");
  h.end("one");
  const id = h.idOf(0);
  await h.helpers.tell(h.threadId, "n1", id, "Look at limits.ts too");
  assert.match(h.messages()[1]!.text, /^Resume Searcher: [\w -]+ \(“Task of one”\) with this: Look at limits\.ts too$/);
  await h.runs.archive(h.threadId, true);
  await assert.rejects(h.helpers.tell(h.threadId, "n2", id, "More"), /archived/);
  assert.deepEqual(h.helpers.view(h.threadId, id).notes.map((x) => x.id), ["n1"]);
});

test("the user stops the whole chat: what an agent did not read waits for them and starts nothing", async (t) => {
  const h = await home(t);
  h.start("one");
  await h.helpers.tell(h.threadId, "n1", h.idOf(0), "Wait");
  await h.runs.stop(h.threadId);
  await until(() => h.messages().length === 2, "it is kept");
  await until(() => h.store.getThread(h.threadId)!.runState !== "running", "it stopped");
  assert.deepEqual([h.messages()[1]!.status, h.messages()[1]!.held], ["queued", 1]);
  assert.equal(h.list()[0]!.state, "stopped");
});

test("only the page talks to them or stops them, and only to those of the chat", async (t) => {
  const h = await home(t);
  h.start("one");
  const helperId = h.idOf(0);
  const methods = new MethodRegistry();
  registerHelperMethods(methods, h.helpers);
  const tell = { threadId: h.threadId, helperId, text: "Hi", commandId: "n1" };
  for (const [name, params] of [["helpers.tell", tell], ["helpers.stop", { threadId: h.threadId, helperId }]] as const) {
    assert.deepEqual(await methods.call(name, params, false), { ok: false, error: { code: "bad_request", message: PAGE_ONLY_MESSAGE } });
    assert.equal((await methods.call(name, { ...params, threadId: randomUUID() }, true)).ok, false);
  }
  assert.deepEqual(h.helpers.view(h.threadId, helperId).notes, []);
  assert.equal((await methods.call("helpers.tell", tell, true)).ok, true);
  assert.equal((await methods.call("helpers.stop", { threadId: h.threadId, helperId }, true)).ok, true);
  assert.ok("block" in h.check("one", "c1")!);
  assert.equal(h.check("one", "c2", "SubagentHandback"), null, "it may still say what is done");
  assert.match(h.helpers.back(h.threadId, "one")!, /the user stopped Searcher/);
  h.end("one");
  await until(() => h.list()[0]!.state === "stopped", "it says so");
  // A stop after its last step stopped nothing.
  h.start("two");
  h.helpers.stop(h.threadId, h.idOf(1));
  h.end("two");
  assert.equal(h.list()[1]!.state, "done");
});

test("one of another program: it can be gone on with, by its own conversation, and only with the tool that started it", async (t) => {
  const h = await home(t);
  const tokens = (n: number) => [{ model: "codex:big", input: n, output: 0, cacheWritten: 0, cacheRead: 0, dollars: n }];
  const work = (call: string, more: Record<string, unknown>, session: string | null, dollars: number) => {
    h.emit({ type: "tool.started", toolUseId: call, name: "Agent", input: { subagent_type: "tester", description: "Refunds: runs them", prompt: "x", model: "codex:big", ...more } });
    h.emit({ type: "helper.named", toolUseId: call, agentId: "own-1", ...(session === null ? {} : { session }) });
    h.emit({ type: "helper.cost", toolUseId: call, dollars, tokens: tokens(dollars) });
    h.emit({ type: "tool.done", toolUseId: call, output: "Done", isError: false });
  };
  work("a", {}, null, 0);
  assert.equal(h.helpers.conversation(h.threadId, "own-1"), null, "it never got to a conversation");
  work("b", { wakes: "own-1" }, "s1", 2);
  work("c", { wakes: "own-1" }, "s1", 3);
  assert.deepEqual(h.helpers.conversation(h.threadId, "own-1"), { name: "tester", model: "codex:big", session: "s1", dollars: 5, tokens: tokens(5) });
  assert.match(h.helpers.earlier(h.threadId)!, /own-1\), done[^]*start_agents \(agentId = its id\)/);
  assert.match(h.helpers.earlier(h.threadId, false)!, /own-1/);
  h.start("one");
  h.emit({ type: "helper.named", toolUseId: "one", agentId: "claudes" });
  h.end("one");
  assert.match(h.helpers.earlier(h.threadId)!, /SendMessage[^]* or [^]*start_agents/);
  assert.doesNotMatch(h.helpers.earlier(h.threadId, false)!, /claudes|SendMessage/);
});

test("who started whom: at any depth, for which message, and with those of a part from before", async (t) => {
  const h = await home(t);
  h.start("one");
  h.emit({ type: "tool.started", toolUseId: "two", name: "Agent", input: { subagent_type: "Explore", description: "Deeper", prompt: "" }, parent: "one" });
  h.emit({ type: "tool.started", toolUseId: "three", name: "Agent", input: { subagent_type: "Explore", description: "Deepest", prompt: "" }, parent: "two" });
  h.emit({ type: "tool.started", toolUseId: "no", name: "Agent", input: { subagent_type: "Explore", description: "Not allowed", prompt: "" }, parent: "one" });
  h.emit({ type: "tool.done", toolUseId: "no", output: "Blocked: a helper can't start another helper.", isError: true });
  const { asks, helpers } = h.helpers.overview(h.threadId);
  assert.deepEqual(helpers.map((x) => [x.task, x.parentId]), [["Task of one", null], ["Deeper", helpers[0]!.id], ["Deepest", helpers[1]!.id]], "one that was refused never began");
  assert.deepEqual(asks.map((a) => [a.text, a.source, a.state]), [["Look around", "user", "working"]]);
  assert.ok(helpers.every((x) => x.askId === asks[0]!.id));

  const there = await h.work.chats.start({ commandId: `s${++n}`, projectId: h.project.id, mode: "auto", agent: null, from: { new: null }, text: "The other side", attachments: [] });
  const run = h.db.prepare("SELECT id FROM runs WHERE thread_id = ?").get(there.threadId) as { id: string };
  h.db.prepare("INSERT INTO repo_work (id, from_thread, to_thread, repo, run_id) VALUES ('w', ?, ?, 'api', ?)").run(h.threadId, there.threadId, run.id);
  h.db.prepare("UPDATE threads SET part_of = ? WHERE id = ?").run(h.threadId, there.threadId);
  h.store.upsertItem({ id: "far", threadId: there.threadId, runId: run.id, type: "subagent", status: "running", text: "", payload: { name: "coder", title: "Coder", task: "There", prompt: "", result: null, lastAction: null, actions: 0, dollars: null } });
  const [part] = h.helpers.overview(h.threadId).parts;
  assert.deepEqual([part!.agent, part!.repo, part!.given.map((g) => g.askId), part!.helpers.map((x) => x.task)], [true, "api", [asks[0]!.id], ["There"]]);
});

test("one that a helper started: it gets its own words, its questions are its own, and it stops with the one above", async (t) => {
  const h = await home(t);
  h.start("one");
  const deeper = (id: string) => h.emit({ type: "tool.started", toolUseId: id, name: "Agent", input: { subagent_type: "Explore", description: `Task of ${id}`, prompt: "" }, parent: "one" });
  deeper("two");
  deeper("three");
  const first = h.helpers.items(h.threadId, h.idOf(0))[0] as { payload: { lastAction: string; actions: number } };
  assert.deepEqual([first.payload.lastAction, first.payload.actions], ["Waits for 2 agents", 2]);
  const check = (id: string, callId: string, tool = "Read") => h.rounds().check(h.threadId, { tool, input: { file_path: "x" }, cwd: h.a.opts.cwd, helper: "Explore", helperId: `agent-${id}`, callId, startedBy: id });
  // Three of a kind run, and none of these calls is known yet.
  await h.helpers.tell(h.threadId, "n1", h.idOf(2), "Only the tests");
  assert.deepEqual([check("one", "c1"), check("two", "c2")], [null, null]);
  assert.match((check("three", "c3") as { note: string }).note, /Only the tests/);
  h.does("three", "c4", "Bash", { command: "npm test" });
  h.a.askFor("c4", "Bash", { command: "npm test" }, { blockedPath: "/elsewhere", helper: "Explore" });
  await until(() => h.list()[2]!.state === "needs", "it waits for the user");
  assert.deepEqual(h.helpers.items(h.threadId, h.idOf(2)).map((i) => i.type), ["subagent", "command", "approval_request"]);
  h.end("two");
  h.helpers.stop(h.threadId, h.idOf(0));
  assert.deepEqual(["one", "three"].map((id) => "block" in check(id, `${id}-late`)!), [true, true]);
  h.end("three");
  h.end("one");
  await until(() => h.list()[0]!.state === "stopped", "it says so");
  assert.deepEqual(h.list().map((x) => x.state), ["stopped", "done", "stopped"], "the one that was done before stays done");
});

test("a message without agents is only there when no other has any; what goes on by itself counts to the message before", async (t) => {
  const h = await home(t);
  assert.deepEqual(h.helpers.overview(h.threadId).asks.map((a) => a.text), ["Look around"]);
  h.start("one");
  h.end("one");
  const { id: first } = h.db.prepare("SELECT id FROM runs WHERE thread_id = ?").get(h.threadId) as { id: string };
  const add = (id: string, source: string, ordinal: number) => {
    h.store.upsertItem({ id: `u-${id}`, threadId: h.threadId, runId: first, type: "user_message", status: "completed", text: id, payload: {} });
    const cols = (h.db.prepare("SELECT name FROM pragma_table_info('runs')").all() as { name: string }[]).map((c) => c.name);
    const from: Record<string, string> = { id: `'${id}'`, source: `'${source}'`, ordinal: String(ordinal), user_item_id: `'u-${id}'`, status: "'completed'" };
    h.db.exec(`INSERT INTO runs (${cols.join(", ")}) SELECT ${cols.map((c) => from[c] ?? c).join(", ")} FROM runs WHERE id = '${first}'`);
  };
  add("goes-on", "auto", 101);
  add("second", "user", 102);
  const late = (id: string, runId: string) => h.store.upsertItem({ id, threadId: h.threadId, runId, type: "subagent", status: "completed", text: "", payload: { name: "coder", title: "Coder", task: id, prompt: "", result: "ok", lastAction: null, actions: 0, dollars: null } });
  late("by-itself", "goes-on");
  assert.deepEqual(h.helpers.overview(h.threadId).asks.map((a) => [a.text, a.state]), [["Look around", "done"]]);
  late("again", "second");
  const { asks, helpers } = h.helpers.overview(h.threadId);
  assert.deepEqual(helpers.map((x) => asks.find((a) => a.id === x.askId)?.text), ["Look around", "Look around", "second"]);
});
