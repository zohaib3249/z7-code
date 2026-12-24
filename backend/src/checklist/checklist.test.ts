import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Changes } from "../lib/changes.ts";
import type { ToolCall } from "../providers/types.ts";
import { RunManager } from "../runs/RunManager.ts";
import { until } from "../test/fakeClaude.ts";
import { FakeProvider, type FakeSession } from "../test/fakeProvider.ts";
import { newStore, seedThread } from "../test/fixtures.ts";
import { Checklist } from "./checklist.ts";

let n = 0;
function home(t: TestContext) {
  const deps = newStore();
  const provider = new FakeProvider();
  const dir = mkdtempSync(join(tmpdir(), "z7-list-"));
  const threadId = seedThread(deps.store, { worktreePath: dir }).id;
  let plan: { title: string; repo: string }[] = [];
  /** As after a start of the app. */
  const make = () => {
    const list: Checklist = new Checklist({ db: deps.db, store: deps.store, changes: new Changes(), runs: () => runs, planOf: () => plan });
    const runs: RunManager = new RunManager({ db: deps.db, store: deps.store, stream: deps.stream, provider, checklist: list, retryMs: 5, stopGraceMs: 30 });
    return { list, runs };
  };
  let at = make();
  t.after(async () => {
    await at.runs.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const list = () => at.list;
  const send = async (text: string, more = {}) => {
    const { runId } = await at.runs.dispatch({ commandId: `c${++n}`, threadId, text, ...more });
    return { runId, s: await provider.answering(text) };
  };
  const end = async (s: FakeSession, runId: string) => {
    s.complete("ok", `m${++n}`);
    await until(() => deps.store.getRun(runId)!.completedAt !== null && !at.runs.isAnswering(threadId), "it ended");
  };
  /** A call as Claude makes it: first the check, then what it does. Returns what Claude is told with it. */
  const use = (s: FakeSession, tool: string, input: Record<string, unknown> = {}, { data, helper = null }: { data?: unknown; helper?: string | null } = {}) => {
    const said = at.list.check(threadId, { tool, input, cwd: dir, helper } satisfies ToolCall);
    if (said && "block" in said) return said.block;
    const toolUseId = `t${++n}`;
    s.emit("event", { type: "tool.started", toolUseId, name: tool, input, ...(helper ? { parent: "h" } : {}) });
    s.emit("event", { type: "tool.done", toolUseId, output: "", isError: false, data });
    return said?.note ?? "";
  };
  const make3 = (s: FakeSession) => ["Read", "Write", "Test"].forEach((subject, i) => use(s, "TaskCreate", { subject, description: "" }, { data: { task: { id: String(i + 1) } } }));
  const points = () => at.list.view(threadId).points;
  const short = () => points().filter((p) => !p.old).map((p) => `${p.text}: ${p.state}`);
  const id = (text: string) => points().find((p) => p.text === text)!.id;
  const set = (text: string, state: "todo" | "done" | "out") => at.list.change(threadId, { do: "state", id: id(text), state });
  const comment = (on: string, text: string) => at.list.change(threadId, { do: "comment", id: id(on), key: `k${++n}`, text });
  const add = (text: string) => at.list.change(threadId, { do: "add", key: `k${++n}`, text });
  const restart = async () => {
    await at.runs.shutdown();
    at = make();
  };
  return { ...deps, provider, threadId, list, runs: () => at.runs, send, end, use, make3, points, short, id, set, comment, add, restart, planIs: (p: typeof plan) => (plan = p) };
}

test("Claude's list stays over its answers and a restart; helpers don't put theirs in; a finished one makes room for the next", async (t) => {
  const h = home(t);
  const a = await h.send("one");
  h.make3(a.s);
  h.use(a.s, "TaskCreate", { subject: "Of a helper" }, { data: { task: { id: "4" } }, helper: "tester" });
  h.use(a.s, "TaskUpdate", { taskId: "1", status: "completed" });
  h.use(a.s, "TaskUpdate", { taskId: "2", status: "in_progress" }, { helper: "coder" });
  assert.deepEqual(h.short(), ["Read: done", "Write: doing", "Test: todo"]);
  assert.deepEqual(h.list().counts(), { [h.threadId]: { done: 1, total: 3 } });
  await h.end(a.s, a.runId);
  await h.restart();
  const b = await h.send("two");
  assert.doesNotMatch(b.s.current!.text, /checklist/, "nothing changed, and Claude still knows it");
  for (const taskId of ["2", "3"]) h.use(b.s, "TaskUpdate", { taskId, status: "completed" });
  assert.deepEqual([h.short(), h.list().counts()], [["Read: done", "Write: done", "Test: done"], {}]);
  h.use(b.s, "TaskCreate", { subject: "Also this" }, { data: { task: { id: "5" } } });
  assert.equal(h.short().length, 4, "in the same answer it is the same list");
  h.use(b.s, "TaskUpdate", { taskId: "5", status: "completed" });
  await h.end(b.s, b.runId);
  const c = await h.send("three");
  h.use(c.s, "TaskCreate", { subject: "New work" }, { data: { task: { id: "6" } } });
  assert.deepEqual([h.short(), h.points().filter((p) => p.old).length], [["New work: todo"], 4]);
});

test("a comment on a done point while Claude works: told once with its next step, done only after work and with an answer", async (t) => {
  const h = home(t);
  const { s } = await h.send("one");
  h.make3(s);
  h.use(s, "TaskUpdate", { taskId: "1", status: "completed" });
  h.comment("Read", "What about empty files?");
  assert.deepEqual([h.short()[0], h.points()[0]!.mark], ["Read: todo", "new"]);
  const said = h.use(s, "TaskList");
  assert.match(said, /^Message from the user, sent in Z7 Code: I changed the checklist\.\n- #1 “Read” is not done: it is open again\.\n- On #1 “Read” I wrote: What about empty files\?/);
  assert.equal(h.points()[0]!.mark, "seen");
  assert.match(h.use(s, "TaskUpdate", { taskId: "1", status: "completed", metadata: { reply: "Fine." } }), /have not worked on it/);
  assert.equal(h.use(s, "Edit", { file_path: "a.ts" }), "", "only once");
  assert.match(h.use(s, "TaskUpdate", { taskId: "1", status: "completed" }), /The user wrote on this point: What about empty files\?/);
  assert.equal(h.use(s, "TaskUpdate", { taskId: "1", status: "completed", metadata: { reply: "They give an empty list now." } }), "");
  const [p] = h.points();
  assert.deepEqual([p!.state, p!.mark, p!.notes.map((x) => [x.by, x.text])], ["done", null, [["you", "What about empty files?"], ["claude", "They give an empty list now."]]]);
});

test("changes while Claude is idle go with the next message, once; the button sends them; twice is once", async (t) => {
  const h = home(t);
  const a = await h.send("one");
  h.make3(a.s);
  await h.end(a.s, a.runId);
  h.set("Test", "out");
  assert.equal(h.list().view(h.threadId).work, false, "nothing to do about it");
  await h.list().goOn(h.threadId);
  h.add("Tell finance");
  h.list().change(h.threadId, { do: "reword", id: h.id("Write"), text: "Write the file", was: "Write" });
  assert.equal(h.list().view(h.threadId).work, true);
  await Promise.all([h.list().goOn(h.threadId), h.list().goOn(h.threadId)]);
  const s = await h.provider.answering("Go on with what I changed on the checklist.");
  const text = s.current!.text;
  for (const part of [/I left out #3 “Test”/, /I added \(id p4\) “Tell finance”/, /#2 “Write” is called “Write the file” now/]) assert.match(text, part);
  assert.equal(s.turns.length, 2);
  h.use(s, "TaskCreate", { subject: "tell  finance", metadata: { point: "p4" } }, { data: { task: { id: "4" } } });
  assert.match(h.use(s, "TaskUpdate", { taskId: "3", status: "in_progress" }), /The user left this point out/);
  assert.deepEqual(h.short(), ["Read: todo", "Write the file: todo", "Test: out", "Tell finance: todo"]);
  await h.end(s, h.store.getSnapshot(h.threadId)!.runs.at(-1)!.id);
  assert.doesNotMatch((await h.send("two")).s.current!.text, /checklist/);
});

test("Claude writes while the user changes: what the user did stays, and Claude hears of it", async (t) => {
  const h = home(t);
  const { s } = await h.send("one");
  h.make3(s);
  // The check was before the user's change, the result comes after it.
  s.emit("event", { type: "tool.started", toolUseId: "late", name: "TaskUpdate", input: { taskId: "2", status: "completed", subject: "Write it all" } });
  h.list().change(h.threadId, { do: "reword", id: h.id("Write"), text: "Write as CSV", was: "Write" });
  h.set("Write as CSV", "out");
  s.emit("event", { type: "tool.done", toolUseId: "late", output: "", isError: false });
  assert.deepEqual(h.short(), ["Read: todo", "Write as CSV: out", "Test: todo"]);
  const said = h.use(s, "Read");
  assert.match(said, /is called “Write as CSV” now/);
  assert.match(said, /I left out #2/);
});

test("two tabs: a point that changed meanwhile is not written over; the same click twice adds one", async (t) => {
  const h = home(t);
  h.add("One");
  h.list().change(h.threadId, { do: "reword", id: h.id("One"), text: "First", was: "One" });
  assert.throws(() => h.list().change(h.threadId, { do: "reword", id: h.id("First"), text: "Other", was: "One" }), /It now says: “First”/);
  for (const _ of [1, 2]) h.list().change(h.threadId, { do: "add", key: "same", text: "Two" });
  h.list().change(h.threadId, { do: "move", id: h.id("Two"), before: h.id("First") });
  assert.deepEqual(h.short(), ["Two: todo", "First: todo"]);
  h.list().change(h.threadId, { do: "delete", id: h.id("Two") });
  assert.throws(() => h.list().change(h.threadId, { do: "comment", id: "p2", key: "z", text: "x" }), /not there any more/);
});

test("a point of the user goes only with a reason, and then it is left out, not deleted", async (t) => {
  const h = home(t);
  h.add("Translate it");
  const { s } = await h.send("one");
  assert.match(s.current!.text, /I added \(id p1\) “Translate it”/);
  h.use(s, "TaskCreate", { subject: "Translate it" }, { data: { task: { id: "1" } } });
  assert.match(h.use(s, "TaskUpdate", { taskId: "1", status: "deleted" }), /not taken away without a word/);
  h.use(s, "TaskUpdate", { taskId: "1", status: "deleted", metadata: { reply: "There are no texts." } });
  assert.deepEqual([h.short(), h.points()[0]!.notes[0]!.text], [["Translate it: out"], "There are no texts."]);
});

test("the steps of a plan come first; a new conversation and a shortened one get the whole list", async (t) => {
  const h = home(t);
  h.add("Mine");
  h.planIs([{ title: "Write", repo: "" }, { title: "Read it", repo: "api" }]);
  const a = await h.send("go", { plan: { itemId: "x", version: 1 } });
  assert.deepEqual(h.short(), ["Write: todo", "Read it (api): todo", "Mine: todo"]);
  assert.match(a.s.current!.text, /From Z7 Code: the steps of the plan are the points of the checklist now:\n- \(id p2\) “Write”/);
  h.use(a.s, "TaskCreate", { subject: "Write" }, { data: { task: { id: "1" } } });
  h.use(a.s, "TaskUpdate", { taskId: "1", status: "completed" });
  h.comment("Mine", "By Friday");
  assert.match(h.list().shortened(h.threadId)!, /- #1 “Write”, done\.\n- \(id p3\) “Read it \(api\)”, to do\.\n- \(id p1\) “Mine”, to do, added by the user\. The user wrote on it, not answered yet: By Friday/);
  assert.equal(h.use(a.s, "Read"), "", "it has it now");
  await h.end(a.s, a.runId);
  h.store.setClaudeSession(h.threadId, null, false);
  assert.match((await h.send("again")).s.current!.text, /this is the checklist of this chat as it is now/);
});

test("Claude's own list is gone: it is told all of it, and makes the point again", async (t) => {
  const h = home(t);
  const { s } = await h.send("one");
  h.make3(s);
  h.use(s, "TaskUpdate", { taskId: "2", status: "completed" }, { data: { success: false } });
  assert.match(h.use(s, "Read"), /\(id p2\) “Write”, to do/);
  h.use(s, "TaskCreate", { subject: "Write", metadata: { point: "p2" } }, { data: { task: { id: "9" } } });
  h.use(s, "TaskUpdate", { taskId: "9", status: "completed" });
  assert.deepEqual(h.short(), ["Read: todo", "Write: done", "Test: todo"]);
});

test("the end of an answer waits once for what the user just wrote", async (t) => {
  const h = home(t);
  const { s } = await h.send("one");
  h.make3(s);
  assert.equal(h.list().ending(h.threadId), null, "open points alone don't hold it");
  h.comment("Test", "On a phone too");
  assert.match(h.list().ending(h.threadId)!, /On a phone too/);
  assert.equal(h.list().ending(h.threadId), null);
});

test("another program than Claude: its list is kept, and what the user changes goes with the next message, not lost before", async (t) => {
  const h = home(t);
  h.db.prepare("UPDATE threads SET model = 'opencode:m' WHERE id = ?").run(h.threadId);
  const a = await h.send("build");
  h.use(a.s, "TodoWrite", { todos: [{ content: "Look", status: "completed" }, { content: "Change", status: "in_progress" }] });
  assert.deepEqual(h.short(), ["Look: done", "Change: doing"]);
  h.add("Tell finance");
  assert.equal(h.use(a.s, "Edit") + h.use(a.s, "Edit") + h.use(a.s, "Edit") + h.use(a.s, "Read"), "", "it can't be told in between");
  await h.end(a.s, a.runId);
  const { runId } = await h.runs().dispatch({ commandId: "next", threadId: h.threadId, text: "go on" });
  const s = await h.provider.answering("go on");
  const said = s.turns.at(-1)!.text;
  assert.match(said, /I added .*Tell finance/);
  assert.ok(!said.includes("TaskCreate"));
  await h.end(s, runId);
});

test("who changes three times without a list is reminded once per answer; with a list, or after few changes, nobody is", async (t) => {
  const h = home(t);
  const a = await h.send("build it");
  assert.equal(h.use(a.s, "Edit") + h.use(a.s, "Bash") + h.use(a.s, "Write", {}, { helper: "coder" }), "");
  assert.equal(h.use(a.s, "Edit", {}, { helper: "coder" }), "", "a helper doesn't keep the list");
  assert.match(h.use(a.s, "Read"), /no checklist.*select:TaskCreate,TaskUpdate/);
  assert.equal(h.use(a.s, "Edit"), "", "only once");
  await h.end(a.s, a.runId);
  const b = await h.send("more");
  assert.equal(h.use(b.s, "Edit") + h.use(b.s, "Edit"), "");
  h.make3(b.s);
  assert.equal(h.use(b.s, "Edit") + h.use(b.s, "Edit"), "");
  await h.end(b.s, b.runId);
});
