// The main agent wakes one it started, and that one can ask it something. Claude Code is real in the last test, the service behind it is not.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import type { ProviderEvent } from "../providers/types.ts";
import { autoHome } from "../test/autoHome.ts";
import { until } from "../test/fakeClaude.ts";
import { type ApiBlock, type ApiRequest, wordsOf } from "../test/fakeClaudeApi.ts";
import { realClaude } from "../test/realClaude.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { ASK_MAIN } from "../tools/askUser.ts";
import { AGENTS_TOOL, HelperDesk, MOST_MESSAGES, MOST_QUESTIONS, MOST_WAKES } from "./helpers.ts";
import { RunManager } from "./RunManager.ts";

/** "coder: Task one" -> "coder": which name one gets is not looked at here. */
const noName = (title: string) => title.replace(/: .+$/, "");

let n = 0;
async function home(t: TestContext) {
  const h = await autoHome(t, { byItself: true });
  await h.work.branches.refresh(h.project.id);
  const { threadId } = await h.work.chats.start({ commandId: `w${++n}`, projectId: h.project.id, mode: "auto", agent: null, from: { new: null }, text: "Build it", attachments: [] });
  const a = await h.agent();
  const emit = (e: ProviderEvent) => a.emit("event", e as never);
  const start = (id: string, agentId: string, name = "coder", parent?: string) => {
    emit({ type: "tool.started", toolUseId: id, name: "Agent", input: { subagent_type: name, description: `Task ${id}`, prompt: `Do ${id}` }, ...(parent === undefined ? {} : { parent }) } as ProviderEvent);
    emit({ type: "helper.named", toolUseId: id, agentId });
  };
  const wake = (id: string, agentId: string, prompt: string) => {
    const input = { subagent_type: "coder", description: `Fix ${id}`, prompt, wakes: agentId };
    emit({ type: "tool.started", toolUseId: id, name: "Agent", input });
    const said = h.rounds().check(threadId, { tool: "Agent", input, cwd: a.opts.cwd, helper: null, callId: id });
    if (said && "block" in said) emit({ type: "tool.done", toolUseId: id, output: said.block, isError: true });
    return said && "block" in said ? said.block : null;
  };
  const end = (id: string, output = "Done.") => emit({ type: "tool.done", toolUseId: id, output, isError: false });
  const asks = (by: string, agentId: string, callId: string, question: string, startedBy = by) => {
    const said = h.rounds().check(threadId, { tool: ASK_MAIN, input: { question }, cwd: a.opts.cwd, helper: "coder", helperId: agentId, startedBy, callId });
    emit({ type: "tool.started", toolUseId: callId, name: ASK_MAIN, input: { question }, parent: by });
    emit({ type: "tool.done", toolUseId: callId, output: said && "block" in said ? said.block : "Kept.", isError: said !== null });
    return said && "block" in said ? said.block : null;
  };
  return { ...h, threadId, a, emit, start, wake, end, asks, list: () => h.helpers.list(threadId) };
}

test("a question goes back with the answer, the main agent wakes it, and both are seen", async (t) => {
  const h = await home(t);
  h.start("one", "ag1");
  h.start("two", "ag2");
  assert.equal(h.asks("one", "ag1", "q1", "Comma or semicolon?"), null);
  h.end("one", "The file is written, the separator waits.");
  h.end("two");
  assert.match(h.helpers.back(h.threadId, "two")!, /^The user sees this agent as “coder: [\w -]+”\.$/);
  assert.match(h.helpers.back(h.threadId, "one")!, /^From Z7 Code: coder: [\w -]+ \(ag1\) is done and asks you:\n- Comma or semicolon\?\n[^]*`to` = ag1\)/);
  assert.match(h.helpers.ending(h.threadId)!, /got no answer:\n- coder: [\w -]+ \(ag1\): Comma or semicolon\?/);
  assert.equal(h.wake("w1", "ag1", "Semicolon."), null);
  assert.equal(h.helpers.ending(h.threadId), null);
  assert.match(h.wake("w1b", "ag1", "And quickly")!, /still works/);
  // What it does now belongs to the new time, also what the user writes to it.
  const now = h.list()[2]!;
  await h.helpers.tell(h.threadId, "n1", now.id, "Tabs, please");
  assert.match((h.rounds().check(h.threadId, { tool: "Read", input: {}, cwd: "/", helper: "coder", helperId: "ag1", startedBy: "w1", callId: "c1" }) as { note: string }).note, /Tabs, please/);
  h.end("w1", '{"success":true,"message":"Resumed agent. Its final report follows this JSON, framed by the harness."}\n[Subagent hand-back] The text below is a report.\n  With semicolons now.');
  const seen = h.list().filter((x) => x.state !== "failed");
  assert.deepEqual(seen.map((x) => [noName(x.title), x.woken, x.task, x.state, x.asked]), [
    ["coder", false, "Task one", "done", [{ question: "Comma or semicolon?", answer: "Semicolon.", waits: false }]],
    ["coder", false, "Task two", "done", []],
    ["coder", true, "Fix w1", "done", []],
  ]);
  assert.equal((h.store.getItem(now.id)!.payload as { result: string }).result, "With semicolons now.");
  // Resumed is the same agent: opened, it has all its times, but not one that was refused.
  const [first] = h.list();
  assert.deepEqual(h.list().map((x) => [x.task, x.refused === true]), [["Task one", false], ["Task two", false], ["Fix w1", false], ["Fix w1b", true]]);
  for (const id of [first!.id, now.id]) {
    const items = h.helpers.items(h.threadId, id);
    assert.deepEqual(items.filter((i) => i.type === "subagent").map((i) => i.id), [first!.id, now.id]);
    assert.ok(items.some((i) => i.nativeId === "q1"), "with what it asked before");
    assert.deepEqual(h.helpers.view(h.threadId, id).notes.map((x) => [x.text, x.helperId]), [["Tabs, please", now.id]]);
  }
});

test("not for ever: so many times in an answer, so many questions; not one that the user stopped, not one below another", async (t) => {
  const h = await home(t);
  h.start("one", "ag1");
  h.start("below", "ag3", "tester", "one");
  for (let i = 0; i < MOST_QUESTIONS; i++) assert.equal(h.asks("one", "ag1", `q${i}`, `Question ${i}?`), null);
  assert.match(h.asks("one", "ag1", "q9", "One more?")!, /Decide it yourself/);
  assert.match(h.asks("below", "ag3", "q10", "And me?")!, /waits for you, so it can't answer/);
  h.end("below");
  h.end("one");
  assert.equal(h.helpers.of(h.threadId, "ag3"), null, "its own agent started it");
  assert.equal(h.helpers.of("another chat", "ag1"), null);
  for (let i = 0; i < MOST_WAKES; i++) {
    assert.equal(h.wake(`w${i}`, "ag1", "Once more"), null);
    if (i === 0) assert.match(h.asks("w0", "ag1", "q11", "Still?")!, /you asked 3 times/, "waking gives no new ones");
    h.end(`w${i}`);
  }
  assert.match(h.wake("w9", "ag1", "Once more")!, /was woken 3 times/);
  h.start("two", "ag2");
  h.helpers.stop(h.threadId, h.list().at(-1)!.id);
  assert.ok("block" in h.rounds().check(h.threadId, { tool: "Read", input: {}, cwd: "/", helper: "coder", helperId: "ag2", startedBy: "two", callId: "c2" })!);
  h.end("two");
  assert.match(h.wake("w10", "ag2", "Go on")!, /the user stopped coder/);
});

/** As `home`, with all it takes to write while one works. */
async function working(t: TestContext, answerMs?: number, quiet = () => false, alone = () => false) {
  const h = await home(t);
  h.helpers.close();
  const desk = new HelperDesk({ quiet, alone, db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, rulesOf: () => 0, runs: () => h.runs, ...(answerMs === undefined ? {} : { answerMs }) });
  desk.start();
  t.after(() => desk.close());
  h.a.busy = true;
  const call = (tool: string, input: Record<string, unknown>, callId: string, by?: { agentId: string; name?: string; startedBy: string }) => {
    const said = desk.check(h.threadId, { tool, input, cwd: h.a.opts.cwd, helper: by ? (by.name ?? "coder") : null, callId, ...(by ? { helperId: by.agentId, startedBy: by.startedBy } : {}) });
    return said && "block" in said ? said.block : said ? said.note : null;
  };
  const write = (id: string, to: string, message: string) => {
    const input = { to, agent: "coder", message };
    const block = call("SendMessage", input, id);
    h.emit({ type: "tool.started", toolUseId: id, name: "SendMessage", input });
    h.emit({ type: "tool.done", toolUseId: id, output: block ?? "Queued", isError: block !== null });
    return block;
  };
  const ask = (callId: string, question: string, waits = true) => {
    assert.equal(call(ASK_MAIN, { question }, callId, { agentId: "ag1", startedBy: "one" }), null);
    h.emit({ type: "tool.started", toolUseId: callId, name: ASK_MAIN, input: { question }, parent: "one" });
    return desk.ask(h.threadId, callId, question, waits).then((said) => (h.emit({ type: "tool.done", toolUseId: callId, output: said, isError: false }), said));
  };
  return { ...h, desk, call, write, ask, lines: () => desk.list(h.threadId) };
}

test("the main agent writes to one that works: seen as sent, then as read; only so often, but an answer always gets through", async (t) => {
  const h = await working(t);
  h.start("one", "ag1");
  for (let i = 0; i < MOST_MESSAGES; i++) assert.equal(h.write(`m${i}`, "ag1", `Word ${i}`), null);
  h.emit({ type: "message.arrived", toolUseId: "m0" });
  assert.deepEqual(h.lines()[0]!.told.slice(0, 2), [{ text: "Word 0", read: true }, { text: "Word 1", read: false }]);
  assert.match(h.write("m8", "ag1", "One more")!, /wrote 6 times to coder/);
  const asked = h.ask("q1", "Which one?");
  assert.equal(h.lines()[0]!.asked[0]!.waits, true);
  assert.match(h.a.added[0]!.text, /coder: [\w -]+ \(ag1\) asks you while it works[^]*Which one\?[^]*It waits for you/);
  assert.equal(h.a.added[0]!.from, "app", "never as the user");
  assert.equal(h.write("m9", "ag1", "The second"), null);
  assert.match(await asked, /The main agent answered/);
  assert.deepEqual(h.lines()[0]!.asked, [{ question: "Which one?", answer: "The second", waits: false }]);
  assert.equal(h.lines()[0]!.told.length, MOST_MESSAGES, "the answer is no message of its own, and what was refused was not sent");
});

test("the list looks through the chat once, however many agents there are", async (t) => {
  const h = await working(t);
  const reads = () => {
    const real = h.db.prepare.bind(h.db);
    let n = 0;
    h.db.prepare = (sql: string) => (n++, real(sql));
    h.lines();
    h.db.prepare = real;
    return n;
  };
  h.start("one", "ag1");
  h.write("m1", "ag1", "For the first");
  const before = reads();
  for (const i of [2, 3, 4]) h.start(`more${i}`, `ag${i}`);
  h.write("m2", "ag3", "For the third");
  assert.equal(reads(), before);
  assert.deepEqual(h.lines().map((l) => l.told.map((m) => m.text)), [["For the first"], [], ["For the third"], []]);
});

test("with questions switched off a helper asks nobody, also not the main agent, and is told to decide", async (t) => {
  let alone = true;
  const h = await working(t, undefined, undefined, () => alone);
  h.start("one", "ag1");
  const by = { agentId: "ag1", startedBy: "one" };
  assert.match(h.call(ASK_MAIN, { question: "Which one?" }, "q1", by)!, /switched questions off.*say in your answer what is missing/);
  alone = false;
  assert.equal(h.call(ASK_MAIN, { question: "Which one?" }, "q2", by), null, "switched in the middle of the work");
});

test("one that asks and goes on meanwhile; one whose main agent says nothing goes on alone; nobody reachable: it is kept", async (t) => {
  const h = await working(t, 30);
  h.start("one", "ag1");
  assert.match(await h.ask("q1", "Comma?", false), /The main agent has it\. Go on/);
  assert.equal(h.desk.ending(h.threadId, true), null, "it doesn't wait, so nobody is reminded");
  const second = h.ask("q2", "Tabs?");
  assert.match(h.desk.ending(h.threadId, true)!, /coder: [\w -]+ \(ag1\) asked you something and waits/);
  assert.equal(h.desk.ending(h.threadId, true), null, "once");
  assert.match(await second, /has not answered in 5 minutes\. Go on without it/);
  h.a.busy = false;
  assert.match(await h.ask("q3", "Colour?"), /^Kept\./);
});

test("a word of the user or their Stop lets one go on that waits for the main agent; one that they stopped is not written to", async (t) => {
  const h = await working(t);
  h.start("one", "ag1");
  const first = h.ask("q1", "Comma?");
  await h.desk.tell(h.threadId, "n1", h.lines()[0]!.id, "Take the comma");
  assert.match(await first, /Message from the user, sent in Z7 Code: Take the comma/);
  assert.equal(h.desk.view(h.threadId, h.lines()[0]!.id).notes[0]!.state, "read");
  const second = h.ask("q2", "Tabs?");
  h.desk.stop(h.threadId, h.lines()[0]!.id);
  assert.match(await second, /the user stopped you/);
  assert.match(h.write("m1", "ag1", "Go on anyway")!, /the user stopped coder/);
});

test("two may overlap when one only reads; else the user says so; where nobody is there it waits", async (t) => {
  let quiet = false;
  const h = await working(t, undefined, () => quiet);
  const uses = { planner: ["read", "commands"], reviewer: ["read", "commands"], coder: ["read", "change", "commands"], "ui-designer": ["read", "change"], tester: ["read", "change", "commands"] };
  h.db.prepare("UPDATE threads SET agent_snapshot_json = ? WHERE id = ?").run(JSON.stringify({ name: "lead", title: "Team", helpers: Object.entries(uses).map(([name, u]) => ({ name, title: name[0]!.toUpperCase() + name.slice(1), uses: u })) }), h.threadId);
  const call = (name: string, helper: string | null = null) => ({ tool: "Agent", input: { subagent_type: name, description: "Refund tests: run them" }, cwd: "/", helper, callId: `try-${name}` });
  const asks = (name: string) => h.desk.asksFirst(h.threadId, call(name));
  const blocked = (name: string) => h.call("Agent", { subagent_type: name }, `try-${name}`);
  h.start("plan", "ag0", "planner");
  assert.deepEqual([asks("coder"), asks("tester")], [null, null], "a plan is only read");
  h.start("one", "ag1");
  assert.deepEqual(["planner", "reviewer", "coder", "ui-designer", "Explore"].map(asks), [null, null, null, null, null]);
  const asked = asks("tester")!;
  assert.equal(asked.words, "start Tester: Refund tests now");
  assert.match(asked.reason, /^coder: [\w -]+ still works\. Tester: Refund tests may see work that is only half done\./i);
  assert.equal(h.desk.asksFirst(h.threadId, call("tester", "coder")), null, "one that another agent starts waits for nobody");
  assert.equal(blocked("tester"), null, "it is asked, not refused");
  quiet = true;
  assert.match(blocked("tester")!, /^Blocked: coder: [\w -]+ still works/i, "with questions switched off it waits too");
  quiet = false;
  h.db.prepare("UPDATE runs SET source = 'schedule' WHERE thread_id = ?").run(h.threadId);
  assert.match(blocked("tester")!, /^Blocked: coder: [\w -]+ still works/i);
  assert.equal(blocked("reviewer"), null);
  h.end("one");
  assert.deepEqual([asks("tester"), blocked("tester")], [null, null]);
});

test("the main agent reads a file again that one is changing, before it adds its part, and that one hears of it; it looks how far they are only now and then", async (t) => {
  const h = await working(t);
  const look = () => h.desk.tool(h.threadId).run({});
  h.start("one", "ag1");
  const file = join(h.a.opts.cwd, "limits.ts");
  assert.equal(h.call("Edit", { file_path: file }, "e1", { agentId: "ag1", startedBy: "one" }), null);
  h.emit({ type: "tool.started", toolUseId: "e1", name: "Edit", input: { file_path: file }, parent: "one" });
  const coder = { agentId: "ag1", startedBy: "one" };
  assert.match(h.call("Edit", { file_path: file }, "e2")!, /^Blocked, only until you read it again: another agent \(coder: [\w -]+, “Task one”\) just changed this file/);
  assert.match(h.call("Edit", { file_path: file }, "e2b")!, /^Blocked/, "not read yet");
  assert.equal(h.call("Read", { file_path: file }, "r1"), null);
  assert.equal(h.call("Edit", { file_path: file }, "e2c"), null);
  assert.equal(h.call("Edit", { file_path: file }, "e2d"), null, "its own is no news");
  assert.match(h.call("Bash", { command: "ls" }, "b1", coder)!, /the main agent also changes \S*limits\.ts, which you changed before/);
  assert.equal(h.call("Bash", { command: "ls" }, "b2", coder), null, "once");
  assert.match(h.call("Edit", { file_path: file }, "e4", coder)!, /the main agent just changed this file/);
  assert.equal(h.call("Read", { file_path: file }, "r2", coder), null);
  assert.equal(h.call("Edit", { file_path: file }, "e5", coder), null);
  assert.match(String(await look()), /^- coder: [\w -]+ \(ag1\), “Task one”: less than a minute, 1 steps\. [^]*Changed so far: limits\.ts\.$/);
  await assert.rejects(look(), /You looked a moment ago/);
  assert.equal(AGENTS_TOOL, "mcp__user__agents");
  assert.match(h.desk.shortened(h.threadId)!, /Still at work for you[^]*coder: [\w -]+ \(ag1\), “Task one”/);
  h.end("one");
  assert.match(h.call("Write", { file_path: file }, "e3")!, /another agent \(coder: [\w -]+, “Task one”\) also changes \S*limits\.ts, which you changed before/);
  assert.equal(h.call("Write", { file_path: file }, "e3b"), null, "told once, and that one is done");
  assert.equal(h.desk.shortened(h.threadId), null);
});

type Say = ApiBlock | ApiBlock[] | null;
/** The real Claude Code in a chat with a coder, a tester and all else. `lead` and `coder` say what the two do next; null = all is said. */
async function real(t: TestContext, { lead, coder, tester, answerMs, tokens }: { lead: (last: string, r: ApiRequest) => Say | Promise<Say>; coder: (last: string, r: ApiRequest) => Say | Promise<Say>; tester?: (last: string) => Say | Promise<Say>; answerMs?: number; tokens?: () => number }) {
  const claude = realClaude(t);
  const h = rulesHome(t);
  const folder = join(h.dir, "demo-rewards");
  const thread = h.store.createThread({ projectId: h.project.id, model: "claude-sonnet-4-5", runtimeMode: "full-access", workspaceKind: "existing", worktreePath: folder, title: "Export", mode: "auto", agentType: "lead", agentSnapshot: h.team.agents.snapshot(h.project.id, "lead") });
  const is = (r: ApiRequest, name: string) => wordsOf(r.system).includes(`You are "${name}"`);
  const list = (say: Say): ApiBlock[] => (say === null ? [{ text: "All done." }] : Array.isArray(say) ? say : [say]);
  const last = (r: ApiRequest) => wordsOf(r.messages.at(-1));
  const api = await claude.api(async (r) => {
    if (/Respond with TEXT|summary of the conversation/i.test(last(r))) return [{ text: "<summary>SHORT-STORY</summary>" }];
    return is(r, "Coder") ? list(await coder(last(r), r)) : is(r, "Tester") ? list((await tester?.(last(r))) ?? null) : is(r, "Team") ? list(await lead(last(r), r)) : [{ text: "ok" }];
  }, tokens);
  const config = join(h.dir, "home");
  let runs: RunManager;
  const desk = new HelperDesk({ db: h.db, store: h.store, bus: h.bus, changes: h.team.changes, rulesOf: () => 0, runs: () => runs, ...(answerMs === undefined ? {} : { answerMs }) });
  desk.start();
  const make = () =>
    (runs = new RunManager({ db: h.db, store: h.store, stream: h.stream, skillsFor: (th) => h.team.skillsFor(th), folderFor: async () => ({ path: folder, notes: [] }), provider: new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: config, CLAUDE_CONFIG_DIR: join(config, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000" },
      check: async (opts, call) => { const said = desk.check(opts.threadId, call); if (said && "block" in said) return { decision: "block", reason: said.block }; const verdict = await h.team.check(opts, call); return said ? { ...verdict, note: [said.note, "note" in verdict ? verdict.note : undefined].filter(Boolean).join("\n\n") } : verdict; },
      helperBack: (id, call) => desk.back(id, call), helperOf: (id, agent) => desk.of(id, agent), ending: (id, _, working) => desk.ending(id, working), tools: createToolbox(h.team.tools, h.team, undefined, undefined, (id) => [desk.tool(id)], undefined, (id) => (callId, question, waits) => desk.ask(id, callId, question, waits)) }) }));
  make();
  t.after(async () => (desk.close(), runs.shutdown()));
  const send = async (text: string) => runs.dispatch({ commandId: text, threadId: thread.id, text });
  const over = (what: string) => until(() => !["running", "waiting", "queued"].includes(h.store.getThread(thread.id)!.runState), `the answer to ${what}`, 45_000).catch((e: Error) => { throw new Error(`${e.message}; ${h.store.getThread(thread.id)!.runState}; ${JSON.stringify(desk.list(thread.id))}`); });
  const items = () => h.store.getSnapshot(thread.id, { window: false })!.items;
  return { ...h, config, folder, threadId: thread.id, desk, send, over, items, of: (name: string) => api.requests.filter((r) => is(r, name)), last, runs: () => runs, restart: async () => { await runs.shutdown(); make(); }, list: () => desk.list(thread.id).filter((x) => x.state !== "failed"), idOf: (name = "Coder") => desk.list(thread.id).map((x) => (h.store.getItem(x.id)!.payload as { title: string; agentId?: string })).find((p) => p.title === name)!.agentId! };
}
const start = (type = "coder", more = {}): ApiBlock => ({ tool: "Agent", input: { subagent_type: type, description: `Task of the ${type}`, prompt: `Do the ${type}'s part`, ...more } });
const write = (to: string, message: string): ApiBlock => ({ tool: "SendMessage", input: { to, summary: message, message } });
const slow = (seconds: number): ApiBlock => ({ tool: "Bash", input: { command: `node -e "setTimeout(() => {}, ${seconds * 1000})"`, description: "Wait" } });
const BEGAN = /Async agent launched|Resuming agent/;

test("the real Claude Code: the main agent writes to one that works, and it is there at the next step; all is one answer", { timeout: 90_000 }, async (t) => {
  let told = 0;
  const h = await real(t, {
    lead: (last) => (/^Go$/m.test(last) ? start("coder", { run_in_background: false }) : BEGAN.test(last) ? write(h.idOf(), "USE-TABS") : /USE-TABS|Message queued/.test(last) ? ((told += 1), { text: "It knows." }) : /CODER-DONE/.test(last) ? { text: "All is done." } : null),
    coder: (last) => (/coder's part/.test(last) ? slow(2) : /USE-TABS/.test(last) ? slow(1) : { text: "CODER-DONE" }),
  });
  await h.send("Go");
  await until(() => told > 0, "it was written");
  assert.deepEqual(h.list().map((x) => [x.state, x.told]), [["working", [{ text: "USE-TABS", read: false }]]]);
  assert.equal(h.store.getThread(h.threadId)!.runState, "running", "the main agent said its part, the coder works");
  await until(() => h.list()[0]!.told[0]!.read, "it is with the coder");
  assert.equal(h.list()[0]!.state, "working");
  await h.over("Go");
  assert.equal(h.of("Coder").filter((r) => /USE-TABS/.test(h.last(r))).length, 1);
  assert.deepEqual(h.items().filter((i) => i.type === "assistant_message" && i.parentItemId === null).map((i) => i.text), ["It knows.", "All is done."]);
  assert.equal(new Set(h.items().map((i) => i.runId)).size, 1);
  const item = h.store.getItem(h.list()[0]!.id)!.payload as { result: string; dollars: number | null };
  assert.equal(item.result, "CODER-DONE");
  assert.ok(item.dollars! > 0, "its cost is counted");
});

test("the real Claude Code: one asks in the middle of its work, the main agent answers, and it goes on; two at once don't mix", { timeout: 90_000 }, async (t) => {
  const h = await real(t, {
    lead: (last) => {
      if (/^Go$/m.test(last)) return [start(), { tool: "Agent", input: { subagent_type: "helper", description: "Look", prompt: "Look around" } }];
      const asks = /\((\w+)\) asks you while it works[^\n]*\n(.*)/.exec(last);
      if (asks) return write(asks[1]!, `ANSWER to ${asks[2]}`);
      return { text: "I wait." };
    },
    coder: (last) => (/coder's part/.test(last) ? { tool: ASK_MAIN, input: { question: "Comma or semicolon?" } } : /ANSWER to Comma/.test(last) ? slow(1) : { text: "CODER-DONE" }),
  });
  await h.send("Go");
  await h.over("Go");
  const [first] = h.list();
  assert.deepEqual([first!.asked, first!.told], [[{ question: "Comma or semicolon?", answer: "ANSWER to Comma or semicolon?", waits: false }], []]);
  assert.equal(h.list().filter((x) => x.name === "coder").length, 1, "it was not woken for it");
  const got = h.of("Coder").find((r) => /ANSWER to Comma/.test(h.last(r)))!;
  assert.match(h.last(got), /The main agent answered/);
  assert.ok(!h.of("Team").some((r) => /is done and asks you/.test(h.last(r))), "an answered question is not asked again");
});

test("the real Claude Code: no answer in time, so it goes on and says so; the question comes with its answer", { timeout: 90_000 }, async (t) => {
  let ends = 0;
  const h = await real(t, {
    answerMs: 1500,
    lead: (last) => (/^Go$/m.test(last) ? start() : /is done and asks you/.test(last) ? write(h.idOf(), "LATE-ANSWER") : { text: `Hm ${(ends += 1)}.` }),
    coder: (last) => (/coder's part/.test(last) ? { tool: ASK_MAIN, input: { question: "Comma?" } } : /LATE-ANSWER/.test(last) ? { text: "CODER-AGAIN" } : { text: "CODER-ALONE" }),
  });
  await h.send("Go");
  await h.over("Go");
  assert.match(h.last(h.of("Coder")[1]!), /has not answered in/);
  assert.ok(h.of("Team").some((r) => /Coder: [\w -]+ \(\w+\) asked you something and waits/.test(h.last(r))), "it is reminded once when it ends its turn without an answer");
  assert.match(h.last(h.of("Team").find((r) => /is done and asks you/.test(h.last(r)))!), /- Comma\?[^]*CODER-ALONE/, "both in one go");
  assert.deepEqual(h.list().map((x) => [x.woken, x.state, x.asked]), [[false, "done", [{ question: "Comma?", answer: "LATE-ANSWER", waits: false }]], [true, "done", []]]);
});

test("the real Claude Code: a coder starts two coders, they build at the same time, each with its own part of one file", { timeout: 90_000 }, async (t) => {
  const at = (name: string) => join(h.folder, name);
  const file = (name: string, content = "x") => (): ApiBlock => ({ tool: "Write", input: { file_path: at(name), content } });
  const read = (): ApiBlock => ({ tool: "Read", input: { file_path: at("same.txt") } });
  const edit = (from: string, to: string) => (): ApiBlock => ({ tool: "Edit", input: { file_path: at("same.txt"), old_string: from, new_string: to } });
  const part = (n: number): ApiBlock => ({ tool: "Agent", input: { subagent_type: "coder", description: `Part ${n}`, prompt: `PART-${n}` } });
  const steps: Record<string, (() => ApiBlock)[]> = {
    "1": [file("same.txt", "alpha\nbeta\n"), () => slow(4), edit("alpha", "ALPHA"), read, edit("alpha", "ALPHA"), file("one.txt")],
    "2": [() => slow(1), edit("beta", "BETA"), read, edit("beta", "BETA"), () => slow(7), file("two.txt")],
  };
  const h = await real(t, {
    lead: (last) => (/^Go$/m.test(last) ? start() : null),
    coder: (last, r) => {
      const n = /PART-(\d)/.exec(wordsOf(r.messages[0]))?.[1];
      if (n !== undefined) return steps[n]!.shift()?.() ?? { text: `PART-DONE ${n}` };
      return /coder's part/.test(last) ? [part(1), part(2)] : { text: "BOTH-DONE" };
    },
  });
  await h.send("Go");
  await h.over("Go");
  const [first, one, two] = h.list();
  assert.deepEqual([one, two].map((x) => [x!.name, x!.parentId, x!.state]), [["coder", first!.id, "done"], ["coder", first!.id, "done"]]);
  assert.ok(one!.startedAt < two!.endedAt! && two!.startedAt < one!.endedAt!, "at the same time");
  assert.equal(readFileSync(at("same.txt"), "utf8"), "ALPHA\nBETA\n", "both parts are there");
  assert.deepEqual(["one.txt", "two.txt"].map((f) => existsSync(at(f))), [true, true]);
  const refused = h.items().filter((i) => i.type === "file_change" && i.status === "failed").map((i) => [i.parentItemId, (i.payload as { output: string }).output]);
  assert.deepEqual(refused.map(([by]) => by), [two!.id, one!.id], JSON.stringify(refused));
  assert.match(refused[0]![1]!, /File has not been read yet/, "Claude Code's own check comes first");
  assert.match(refused[1]![1]!, /^Blocked, only until you read it again: another agent \(Coder: [\w -]+, “Part 2”\) just changed this file/);
  const heard = (n: number) => h.of("Coder").filter((r) => wordsOf(r.messages[0]).includes(`PART-${n}`)).map((r) => wordsOf(r.messages)).at(-1)!;
  assert.match(heard(2), /another agent \(Coder: [\w -]+, “Part 1”\) also changes \S*same\.txt, which you changed before/);
});

test("the real Claude Code: a message that comes too late wakes it, and that is shown as such", { timeout: 90_000 }, async (t) => {
  const h = await real(t, {
    lead: async (last) => (/^Go$/m.test(last) ? start() : BEGAN.test(last) ? (await until(() => h.of("Coder").length > 1, "it ends"), write(h.idOf(), "ONE-MORE")) : { text: "Fine." }),
    coder: async (last) => (/coder's part/.test(last) ? slow(0) : /ONE-MORE/.test(last) ? { text: "CODER-AGAIN" } : (await new Promise((r) => setTimeout(r, 1500)), { text: "CODER-DONE" })),
  });
  await h.send("Go");
  await h.over("Go");
  assert.deepEqual(h.list().map((x) => [x.woken, x.task, x.state, x.told]), [[false, "Task of the coder", "done", []], [true, "ONE-MORE", "done", []]]);
  assert.deepEqual(h.list().map((x) => (h.store.getItem(x.id)!.payload as { result: string }).result), ["CODER-DONE", "CODER-AGAIN"]);
});

test("the real Claude Code: the user is answered while helpers work; Stop ends them all; a restart in the middle goes on", { timeout: 120_000 }, async (t) => {
  let how = "";
  const h = await real(t, {
    lead: (last) => (/USER-ASKS/.test(last) ? { text: "ANSWER-FOR-USER" } : /^Go$/m.test(last) || /^Go-on$/m.test(last) ? start() : /GO-ON-WITH-IT|Continue where you left off/.test(last) ? write(h.idOf(), "CARRY-ON") : { text: "I wait." }),
    coder: (last) => (/CARRY-ON/.test(last) ? { text: "CODER-CARRIED-ON" } : how === "" || /sleep|coder's part/.test(last) ? slow(30) : { text: "CODER-DONE" }),
  });
  await h.send("Go");
  await until(() => h.items().some((i) => i.text === "I wait."), "the main agent waits", 20_000);
  const { runId, kind } = await h.send("USER-ASKS how far it is");
  assert.equal(kind, "started");
  await until(() => h.items().some((i) => i.text === "ANSWER-FOR-USER"), "the user is answered", 10_000);
  assert.equal((await h.send("USER-ASKS how far it is")).kind, "replayed", "twice is once");
  const own = h.items().filter((i) => i.type === "user_message");
  assert.deepEqual([own.map((i) => i.text), new Set(own.map((i) => i.runId)).size, own[1]!.runId], [["Go", "USER-ASKS how far it is"], 1, runId]);
  assert.equal(h.list()[0]!.state, "working");
  assert.match(wordsOf(h.of("Team").find((r) => /USER-ASKS/.test(h.last(r)))!.messages.at(-1)), /The user wrote this while agents work for you/);
  // Restart: the run goes on by itself, and the main agent wakes the one that was cut off.
  how = "restarted";
  await h.restart();
  h.runs().recover();
  await until(() => h.of("Coder").some((r) => /CARRY-ON/.test(h.last(r))), "it goes on", 30_000);
  await h.over("the restart");
  assert.deepEqual(h.list().map((x) => [x.woken, x.state]), [[false, "stopped"], [true, "done"]]);

  how = "";
  await h.send("Go-on");
  await until(() => h.list().length === 3 && h.list()[2]!.state === "working" && h.of("Coder").length > 2, "a new one works", 20_000);
  await h.runs().stop(h.threadId);
  await h.over("the stop");
  assert.equal(h.list()[2]!.state, "stopped");
  assert.equal(h.store.db.prepare("SELECT status FROM runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1").get(h.threadId)!.status, "interrupted");
  const calls = h.of("Coder").length + h.of("Team").length;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(h.of("Coder").length + h.of("Team").length, calls, "nobody goes on");
});

for (const [how, more] of [["beside the main agent", {}], ["while the main agent waits for it", { run_in_background: false }]] as const)
  test(`the real Claude Code: stopped by the user while it works ${how}, then woken: the same agent goes on with all it knew`, { timeout: 90_000 }, async (t) => {
    let after = false;
    const h = await real(t, {
      lead: (last) => (/^Go$/m.test(last) ? start("coder", more) : /^Go on with it$/m.test(last) ? write(h.idOf(), "CARRY-ON") : { text: "I wait." }),
      coder: (last) => (after ? { text: "CODER-CARRIED-ON" } : /coder's part/.test(last) ? slow(0) : slow(30)),
    });
    await h.send("Go");
    await until(() => h.of("Coder").length === 2, "it is in the middle of its work", 20_000);
    await until(() => h.store.getThread(h.threadId)?.waitsFor?.join() === "Coder: Task", "the chat says for whom it waits", 5_000);
    await h.runs().stop(h.threadId);
    await h.over("the stop");
    assert.equal(h.list()[0]!.state, "stopped");
    assert.equal(h.store.getThread(h.threadId)?.waitsFor, undefined);
    const calls = h.of("Coder").length + h.of("Team").length;
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(h.of("Coder").length + h.of("Team").length, calls, "nobody goes on");
    after = true;
    assert.match(h.desk.earlier(h.threadId)!, new RegExp(`- Coder: [\\w -]+ \\(${h.idOf()}\\), stopped in the middle: “Task of the coder”`));
    if (how === "beside the main agent") {
      // As one is that was stopped with an older version of the app.
      await h.restart();
      const [meta] = readdirSync(h.config, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(`agent-${h.idOf()}.meta.json`));
      const path = join(h.config, meta!);
      writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), stoppedByUser: true }));
    }
    await h.send("Go on with it");
    await h.over("the next answer");
    assert.deepEqual(h.list().map((x) => [x.woken, x.state]), [[false, "stopped"], [true, "done"]], JSON.stringify(h.store.getItem(h.list().at(-1)!.id)!.payload));
    assert.equal(h.list()[1]!.before, h.list()[0]!.id, "the page knows what it goes on from");
    const woken = h.of("Coder").at(-1)!;
    assert.match(h.last(woken), /CARRY-ON/);
    assert.match(wordsOf(woken.messages), /coder's part/, "it still knows its task");
    assert.equal(woken.messages.filter((m) => m.role === "assistant").length >= 1, true, "and what it did");
  });

test("the real Claude Code: woken after a restart and after the chat was shortened; nobody else is written to", { timeout: 120_000 }, async (t) => {
  let used = 10;
  const steps: (() => ApiBlock)[] = [
    () => start(),
    () => write("some-other-session", "Hello"),
    () => ((used = 10), { text: "First answer." }),
    () => write(h.idOf(), "AFTER-RESTART"),
    () => ((used = 195_000), { tool: ASK_MAIN, input: { question: "Who am I?" } }),
    () => ((used = 10), write(h.idOf(), "AFTER-SHORTENED")),
  ];
  const h = await real(t, { tokens: () => used, lead: (last) => (BEGAN.test(last) ? { text: "I wait." } : (steps.shift()?.() ?? null)), coder: () => said.shift() ?? { text: "CODER-DONE" } });
  const said: ApiBlock[] = [{ tool: "SendMessage", input: { to: "main", summary: "x", message: "x" } }, { text: "CODER-ONE" }];
  await h.send("one");
  await h.over("one");
  const { of, last } = h;
  assert.ok(of("Team").some((r) => /Blocked: here you can only write to an agent you started/.test(last(r))));
  assert.ok(!of("Coder")[0]!.tools!.some((x) => x.name === "SendMessage"));
  await h.restart();
  await h.send("two");
  await h.over("two");
  assert.ok(of("Coder").some((r) => /AFTER-RESTART/.test(last(r)) && /coder's part/.test(wordsOf(r.messages))), "it still knows all of it");
  assert.ok(of("Coder").some((r) => /AFTER-SHORTENED/.test(last(r)) && /AFTER-RESTART/.test(wordsOf(r.messages))), "the helper knows it, though the main agent only has the short story");
  assert.match(wordsOf(of("Team").at(-1)!.messages), /SHORT-STORY/);
  assert.match(wordsOf(of("Team").map((r) => r.messages.at(-1))), /only an agent that the main agent started asks it/);
  assert.deepEqual(h.list().map((x) => [noName(x.title), x.task, x.woken, x.state]), [["Coder", "Task of the coder", false, "done"], ["Coder", "AFTER-RESTART", true, "done"], ["Coder", "AFTER-SHORTENED", true, "done"]]);
  assert.equal(h.store.allOfType(h.threadId, "approval_request").length, 0);
});

test("the real Claude Code: a command whose time is up is ended, and starts nothing later", { timeout: 60_000 }, async (t) => {
  const h = await real(t, { lead: (last) => (/^Go$/m.test(last) ? { tool: "Bash", input: { command: `node -e "setTimeout(() => {}, 20000)"`, timeout: 1500, description: "Wait" } } : { text: "I go on." }), coder: () => null });
  await h.send("Go");
  await h.over("Go");
  await new Promise((r) => setTimeout(r, 1500));
  assert.match(h.last(h.of("Team")[1]!), /took longer than its timeout and was ended/);
  assert.ok(!h.of("Team").some((r) => /was moved to the background/.test(wordsOf(r.messages))));
  assert.equal(h.of("Team").length, 2);
});

const beside = (command: string, description: string): ApiBlock => ({ tool: "Bash", input: { command, description, run_in_background: true } });
const quick = (word: string): ApiBlock => ({ tool: "Bash", input: { command: `echo ${word}`, description: "Look" } });

test("the real Claude Code: a command goes on beside the work, the answer waits for it, and the agent hears how it ended", { timeout: 90_000 }, async (t) => {
  let waits: string[] | undefined;
  const h = await real(t, {
    lead: (last) => (/^Go$/m.test(last) ? beside("sleep 4; echo RESULT-42; exit 3", "Run the tests") : /running in (the )?background/i.test(last) ? quick("MEANWHILE") : /MEANWHILE/.test(last) ? { text: "I wait for the tests." } : /task-notification|RESULT-42|failed/i.test(last) ? { text: "The tests failed." } : { text: `What? ${last.slice(0, 300)}` }),
    coder: () => null,
  });
  await h.send("Go");
  await until(() => h.items().some((i) => i.text === "I wait for the tests."), "its first say");
  await until(() => (waits = h.store.getThread(h.threadId)!.waitsFor) !== undefined, "it only waits");
  assert.deepEqual(waits, ["$ Run the tests"]);
  const command = () => h.items().find((i) => (i.payload as { input?: { description?: string } } | null)?.input?.description === "Run the tests")!;
  assert.deepEqual([h.store.getThread(h.threadId)!.runState, command().status], ["running", "running"]);
  await h.over("Go");
  assert.deepEqual(h.items().filter((i) => i.type === "assistant_message").map((i) => i.text), ["I wait for the tests.", "The tests failed."]);
  assert.deepEqual([command().status, (command().payload as { output: string }).output.trim()], ["failed", "RESULT-42"]);
  assert.equal(new Set(h.items().map((i) => i.runId)).size, 1);
});

test("the real Claude Code: the user's Stop also ends what goes on beside it, and the chat goes on afterwards", { timeout: 90_000 }, async (t) => {
  const mark = join(tmpdir(), `z7-test-beside-${process.pid}`);
  const h = await real(t, {
    lead: (last) => (/^Go$/m.test(last) ? beside(`sleep 2; touch '${mark}'`, "Slow") : /^Again$/m.test(last) ? { text: "Here." } : { text: "I wait." }),
    coder: () => null,
  });
  await h.send("Go");
  await until(() => h.store.getThread(h.threadId)!.waitsFor !== undefined, "it only waits");
  await h.runs().stop(h.threadId);
  await h.over("Go");
  assert.equal(h.items().find((i) => i.type === "command")!.status, "cancelled");
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(existsSync(mark), false);
  await h.send("Again");
  await h.over("Again");
  assert.equal(h.items().at(-1)!.text, "Here.");
});
