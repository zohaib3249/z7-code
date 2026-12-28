import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rulesHome } from "../test/rulesRepo.ts";
import { RuleNotes } from "./notes.ts";
import type { ToolCall } from "../providers/types.ts";

const PY = { rule: "---\nfiles: ['tests/**']\n---\nNames of tests start with zz_. TEST-RULE\n" };

function setup(t: TestContext) {
  const h = rulesHome(t);
  h.put("demo-rewards/.code/rules/tests.md", PY.rule);
  h.put("team/repos/demo-rewards/settle.md", "# Settling\n\nOnly `rewards/src/settle.py` closes a campaign. SETTLE-LINE\n");
  h.put("team/repos/demo-rewards/skills/add-campaign-handler/SKILL.md", "---\nname: add-campaign-handler\ndescription: Add a campaign.\nfiles: [rewards/src/handlers/**]\n---\n\nHANDLER-STEPS\n");
  const thread = h.start("lead");
  const { agent } = h.team.skillsFor(thread);
  let now = 0;
  const notes = new RuleNotes(h.team.rules, h.team.skillFiles, h.store, () => (now += 5000));
  let id = 0;
  const call = (who: string | null, tool: string, input: Record<string, unknown>, helperId = who ?? undefined) => {
    const callId = `c${++id}`;
    const cwd = join(h.dir, "demo-rewards");
    const answer = notes.before(thread.id, { tool, input: typeof input.file_path === "string" ? { ...input, file_path: join(cwd, input.file_path) } : input, cwd, helper: who, callId, ...(helperId ? { helperId } : {}) } as ToolCall, agent);
    return { stop: answer && "reason" in answer ? answer.reason : null, note: answer && "note" in answer ? answer.note : null, shown: notes.handed(callId) };
  };
  return { ...h, thread, notes, call, at: (n: number) => (now = n) };
}
const edit = (file_path: string) => ({ file_path, old_string: "a", new_string: "b" });

test("a change without the rule in view is stopped once for each agent, with the rule; then it goes through", (t) => {
  const { call } = setup(t);
  for (const who of [null, "coder"]) {
    const first = call(who, "Edit", edit("tests/test_a.py"));
    assert.match(first.stop!, /TEST-RULE/);
    assert.deepEqual(first.shown, { titles: ["Tests"], stopped: true });
    assert.deepEqual(call(who, "Edit", edit("tests/test_a.py")), { stop: null, note: null, shown: null });
    assert.equal(call(who, "Write", { file_path: "tests/test_b.py", content: "" }).stop, null, "once, not for each file");
  }
  assert.equal(call("coder", "Edit", edit("rewards/src/a.py")).stop, null, "nothing is written about it");
});

test("who reads the file first gets the rule with it and is not stopped; the reviewer too, others not", (t) => {
  const { call } = setup(t);
  assert.match(call("coder", "Read", { file_path: "tests/test_a.py" }).note!, /TEST-RULE/);
  assert.equal(call("coder", "Edit", edit("tests/test_a.py")).stop, null);
  assert.match(call("reviewer", "Read", { file_path: "tests/test_a.py" }).note!, /TEST-RULE/);
  assert.equal(call("points-investigator", "Read", { file_path: "tests/test_a.py" }).note, null);
});

test("a page that names the file and a skill for such files count too; one that was opened doesn't", (t) => {
  const { call, dir, put } = setup(t);
  put("team/repos/demo-rewards/overview.md", "# Overview\n\n`rewards/src/settle.py` is one of the main files. OVERVIEW-LINE\n");
  const page = call("coder", "Edit", edit("rewards/src/settle.py"));
  assert.match(page.stop!, /settle\.md[\s\S]*SETTLE-LINE/);
  assert.doesNotMatch(page.stop!, /OVERVIEW-LINE/, "it names every main file and says nothing about changing one");
  assert.deepEqual(page.shown!.titles, ["Settle of demo-rewards"]);
  assert.match(call("coder", "Edit", edit("rewards/src/handlers/x.py")).stop!, /add-campaign-handler/);
  call("coder", "Skill", { skill: "z7:add-campaign-handler" }, "second");
  assert.equal(call("coder", "Edit", edit("rewards/src/handlers/x.py"), "second").stop, null);
  call(null, "Read", { file_path: join("..", "team/repos/demo-rewards/settle.md") });
  assert.equal(call(null, "Edit", edit("rewards/src/settle.py")).stop, null, dir);
});

test("a command that writes the file is stopped, a test run only gets the note", (t) => {
  const { call } = setup(t);
  assert.match(call("coder", "Bash", { command: "cp a.py tests/test_c.py" }).stop!, /TEST-RULE/);
  assert.equal(call("coder", "Bash", { command: "pytest tests/test_a.py" }, "other").stop, null);
  const script = (last: string) => ({ command: `python3 - <<'EOF'\np = 'tests/test_a.py'\ns = open(p).read()\n${last}\nEOF` });
  assert.equal(call("coder", "Bash", script("print(s)"), "third").stop, null);
  assert.match(call("coder", "Bash", script("open(p, 'w').write(s + 'x')"), "third").stop!, /TEST-RULE/, "a change from inside a script");
});

test("calls made at the same moment are all stopped: they were written before the rule could be read", (t) => {
  const s = setup(t);
  assert.ok(s.call("coder", "Edit", edit("tests/test_a.py")).stop);
  s.at(5400 - 5000);
  assert.ok(s.call("coder", "Edit", edit("tests/test_b.py")).stop);
  assert.equal(s.call("coder", "Edit", edit("tests/test_b.py")).stop, null);
});

test("a new Claude session or a shortened talk knows nothing of it any more; the next message does", (t) => {
  const { call, notes, thread } = setup(t);
  assert.ok(call(null, "Edit", edit("tests/test_a.py")).stop);
  notes.newMessage(thread.id, "s1");
  notes.newMessage(thread.id, "s1");
  assert.equal(call(null, "Edit", edit("tests/test_a.py")).stop, null);
  notes.forget(thread.id);
  assert.ok(call(null, "Edit", edit("tests/test_a.py")).stop);
  notes.newMessage(thread.id, "s1");
  notes.newMessage(thread.id, "s2");
  assert.ok(call(null, "Edit", edit("tests/test_a.py")).stop);
});

test("with its first commit an agent is asked for a note on what the next one has to know; in a mode that only looks nobody is stopped, and the reviewer has the rules", (t) => {
  const { team, thread, dir } = setup(t);
  const skills = team.skillsFor(thread);
  const cwd = join(dir, "demo-rewards");
  const check = (tool: string, input: object, helper: string | null, interactionMode = "default") => team.check({ threadId: thread.id, skills, interactionMode, model: { model: "opus" } } as unknown as Parameters<typeof team.check>[0], { tool, input, cwd, helper } as ToolCall) as { decision: string; note?: string };
  assert.equal(skills.notes, true);
  assert.equal(check("Bash", { command: "git status" }, null).note, undefined);
  assert.match(check("Bash", { command: "git add -A && git commit -qm x" }, null).note!, /mcp__Notes__add/);
  assert.equal(check("Bash", { command: "git commit -qm y" }, null).note, undefined, "once");
  assert.match(check("Bash", { command: "git commit -qm z" }, "coder").note!, /mcp__Notes__add/, "each agent has its own view");
  team.notes.add("n1", { host: "github.com", owner: "Example-Science-Lab", name: "demo-rewards" }, "b", thread.id, "Writes rewards-2 too (a.py:1)");
  assert.equal(check("Bash", { command: "git commit -qm z" }, "tester").note, undefined, "there is one");
  const read = { file_path: join(cwd, "tests/test_a.py") };
  assert.match(check("Read", read, "reviewer", "plan").note!, /TEST-RULE/);
  assert.equal(check("Read", read, null, "plan").note, undefined);
});

const HANDLER = "rewards/src/handlers/x.py";
test("files changed without the skill made for them: said once at the end, to whoever changed them, and shown to the user", (t) => {
  const { call, notes, thread, store } = setup(t);
  const run = store.sendMessage({ commandId: "m", threadId: thread.id, text: "go", status: "queued" }).run;
  store.setRunStatus(run.id, "running", {});
  assert.equal(notes.unread(thread.id), null, "nothing was changed");
  assert.match(call(null, "Edit", edit(HANDLER)).stop!, /add-campaign-handler/);
  assert.equal(notes.unread(thread.id), null, "that one was stopped");
  assert.equal(call(null, "Edit", edit(HANDLER)).stop, null);
  assert.match(notes.unread(thread.id)!, /rewards\/src\/handlers\/x\.py: open the skill z7:add-campaign-handler/);
  assert.equal(notes.unread(thread.id), null, "never a second time");
  const said = store.getItem(`skill:${run.id}::add-campaign-handler`);
  assert.match(said!.text!, /^Claude changed rewards\/src\/handlers\/x\.py without reading the skill/);

  for (let i = 0; i < 2; i++) call("coder", "Edit", edit(HANDLER));
  assert.equal(notes.unread(thread.id), null, "not the main agent's");
  assert.match(notes.unread(thread.id, "coder", "Coder")!, /add-campaign-handler/);
  for (let i = 0; i < 2; i++) call("coder", "Edit", edit(HANDLER), "second");
  call("coder", "Skill", { skill: "z7:add-campaign-handler" }, "second");
  assert.equal(notes.unread(thread.id, "second", "Coder"), null, "it was read after all");
});

test("a skill whose name or files a task speaks of is named with why, once; for a helper with its first call", (t) => {
  const { notes, thread, team } = setup(t);
  const open = team.skillsFor(thread).openSkill;
  const named = notes.named(thread.id, "Please add handlers for the spring campaign", open);
  assert.match(named, /- add-campaign-handler, because the task speaks of “add campaign handler”: open the skill z7:add-campaign-handler/);
  assert.equal(notes.named(thread.id, "Add a campaign handler", open), "");
  const task = (call: Partial<ToolCall>) => notes.task(thread.id, { tool: "Read", input: {}, cwd: "/", helper: null, ...call }, null, open);
  assert.equal(task({ tool: "Agent", input: { prompt: "Change rewards/src/handlers/x.py" }, callId: "a" }), "");
  const first = { helper: "coder", helperId: "h", startedBy: "a", callId: "b" };
  assert.match(task(first), /add-campaign-handler, because it is for files like rewards\/src\/handlers\/x\.py/);
  assert.equal(task(first), "");
  assert.equal(notes.named(thread.id, "What does the campaign page show?", open, "x"), "", "one word of its name is not enough");
});
