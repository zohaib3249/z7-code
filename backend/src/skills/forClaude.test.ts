import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tempHome } from "../test/tempHome.ts";
import { asStarted, agentForSession, agentRefusal, placeText } from "./forClaude.ts";
import { BUILTIN_AGENTS } from "./builtin.ts";
import type { SessionAgent, SessionHelper, ToolCall } from "../providers/types.ts";
import type { AgentSnapshot, HelperSnapshot } from "./types.ts";

const helper: HelperSnapshot = { name: "tester", title: "Tester", folder: "", description: "Runs tests", instructions: "Test.", uses: ["read", "commands"], helpers: [], model: null, context: [], never: [], ask: ["use slack"], skills: [], stopForOk: null };
const snapshot: AgentSnapshot = { ...helper, name: "reports", title: "Reports", description: "Knows reports", instructions: "Never break totals.", uses: ["read"], helpers: [helper], context: [{ name: "stack.md", always: true, text: "Use pnpm\n" }, { name: "more.md", always: false, text: "Long story" }] };

test("the agent is told who it is, its always files, and where the others are; the copy stays", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const s = agentForSession(snapshot, { copies: home.dir, rules: "Rules of this repo" });
  assert.match(s.instructions, /"Reports": Knows reports[\s\S]*Never break totals[\s\S]*Use pnpm[\s\S]*- more\.md[\s\S]*may not change files[\s\S]*Rules of this repo/);
  assert.doesNotMatch(s.instructions, /Long story/);
  assert.equal(readFileSync(join(s.readFolders[0]!, "context/more.md"), "utf8"), "Long story");
  assert.match(s.agent!.helpers[0]!.prompt, /Test\.[\s\S]*Rules of this repo/, "helpers get the rules too");
  assert.deepEqual(agentForSession(snapshot, { copies: home.dir, rules: "Rules of this repo" }), s, "the same again: no new process");
  assert.ok(existsSync(s.readFolders[0]!));
  const text = agentForSession({ ...snapshot, helpers: [helper] }, { copies: home.dir, rules: "" }).instructions;
  assert.match(text, /# Helpers \(sub-agents\) you can start\nA helper and a sub-agent are the same[^\n]*The tool lists them[\s\S]*It knows only what you write/, "also in a repo without rules");
});

test("what an agent may use holds at every call, for it and for its helpers", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const { agent } = agentForSession(snapshot, { copies: home.dir, rules: "" });
  const call = (tool: string, helper: string | null = null, input = {}) => agentRefusal(agent, { tool, input, helper });
  assert.equal(call("Read"), null);
  assert.equal(call("AskUserQuestion"), null);
  assert.match(call("Edit")!, /Reports may not change files/);
  assert.match(call("Bash")!, /may not run commands/);
  assert.match(call("mcp__slack__send")!, /may not use this tool/);
  assert.match(call("Workflow")!, /may not use/);
  assert.equal(call("Bash", "tester"), null);
  assert.match(call("Write", "tester")!, /Tester may not change files/);
  assert.match(call("Read", "general-purpose")!, /not one the user set up/);
});

test("own tool servers: only the ones given to it, each for itself", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const { agent } = agentForSession(snapshot, { copies: home.dir, rules: "", toolsOf: (name) => (name === "tester" ? ["notes"] : ["signoz"]) });
  const call = (tool: string, helper: string | null) => agentRefusal(agent, { tool, input: {}, helper });
  assert.equal(call("mcp__signoz__search", null), null);
  assert.match(call("mcp__notes__add", null)!, /may not use this tool/);
  assert.equal(call("mcp__notes__add", "tester"), null);
  assert.match(call("mcp__signoz__search", "tester")!, /may not use this tool/);
  assert.match(call("mcp__signozx__search", null)!, /may not use this tool/, "a name that only starts the same");
});

test("only the listed ones can be called, and a helper that has no list starts nobody", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const { agent } = agentForSession(snapshot, { copies: home.dir, rules: "" });
  const start = (who: string | undefined, helper: string | null, a = agent) => agentRefusal(a, { tool: "Agent", input: { subagent_type: who }, helper });
  assert.equal(start("tester", null), null);
  assert.match(start("general-purpose", null)!, /may only call tester/);
  assert.match(start(undefined, null)!, /may only call/);
  assert.match(start("tester", "tester")!, /can't start another helper/);
  assert.match(start("x", "general-purpose", null)!, /helper can't start another/, "also in a chat without an agent");
  assert.equal(start("x", null, null), null);
  assert.match(start("tester", null, { ...agent!, helpers: [] })!, /may not call other agents/);
});

const helperOf = (name: string, uses: SessionHelper["uses"], more: Partial<SessionHelper> = {}): SessionHelper => ({ name, title: name, description: "", prompt: "", model: null, uses, tools: [], never: [], ask: [], skills: [], ...more });
const team: SessionAgent = {
  name: "lead",
  title: "Lead",
  uses: ["read", "change", "commands", "web", "jira"],
  tools: [],
  never: [],
  ask: [],
  helpers: [
    helperOf("coder", ["read", "change", "commands"], { starts: ["tester", "looker", "gone", "coder"], tools: ["db"], never: ["run psql"] }),
    helperOf("tester", ["read", "change", "commands"], { starts: ["looker"], tools: ["db", "chart"] }),
    helperOf("planner", ["read"], { starts: ["tester", "planner"] }),
    helperOf("looker", ["read", "web"]),
  ],
};

test("a helper starts only who is on its list, one level deep, and only a few", () => {
  const start = (who: string | undefined, helper: string, more: Pick<ToolCall, "above"> & Partial<Pick<ToolCall, "before">> = { above: [] }, tool = "Agent") => agentRefusal(team, { tool, input: { subagent_type: who }, helper, ...more });
  assert.equal(start("tester", "coder"), null);
  assert.equal(start("looker", "tester"), null);
  assert.match(start("planner", "coder")!, /may only start tester/);
  assert.match(start("gone", "coder")!, /may only start/, "on the list, but not in this chat");
  assert.equal(start("coder", "coder"), null, "more of its own kind");
  assert.equal(start("planner", "planner"), null, "a part of its own job");
  assert.match(start("planner", "planner", { above: ["planner"] })!, /goes no deeper/);
  for (const odd of ["general-purpose", "fork", "Tester", "", undefined]) assert.match(start(odd, "coder")!, /may only start/, String(odd));
  assert.match(start("tester", "looker")!, /can't start another/);
  assert.match(start("tester", "stranger")!, /can't start another/);
  assert.match(start("tester", "coder", { above: [] }, "Workflow")!, /can't start another/);
  assert.match(start("looker", "tester", { above: ["coder"] })!, /goes no deeper/);
  assert.match(start("tester", "coder", { above: ["tester"] })!, /goes no deeper/, "no circle");
  assert.match(start("tester", "coder", { above: null })!, /not clear who started/);
  assert.match(start("tester", "coder", {})!, /not clear who started/);
  assert.equal(start("tester", "coder", { above: [], before: { mine: 3, inAnswer: 11 } }), null);
  assert.match(start("tester", "coder", { above: [], before: { mine: 4, inAnswer: 4 } })!, /already started 4/);
  assert.match(start("tester", "coder", { above: [], before: { mine: 0, inAnswer: 12 } })!, /already started 12/);
});

test("one that a helper started may no more than that helper", () => {
  const may = (helper: string, above: readonly string[] | null | undefined) => {
    const now = asStarted(team, { tool: "Read", input: {}, cwd: "/", helper, ...(above === undefined ? {} : { above }) });
    const me = now.agent!.helpers.find((h) => h.name === helper);
    return [me?.uses, me?.tools, now.above.map((h) => h.name)];
  };
  assert.deepEqual(may("tester", []), [["read", "change", "commands"], ["db", "chart"], []]);
  assert.deepEqual(may("tester", ["coder"]), [["read", "change", "commands"], ["db"], ["coder"]]);
  assert.deepEqual(may("tester", ["planner"]), [["read"], [], ["planner"]]);
  assert.deepEqual(may("looker", ["coder"]), [["read"], [], ["coder"]], "no web, because the coder has none");
  assert.deepEqual(may("tester", null), [["read"], [], ["coder", "planner"]], "not known who: the least of all who could");
  assert.deepEqual(may("coder", null)[0], ["read", "change", "commands"], "only the chat's own agent can start it");
  assert.deepEqual(may("tester", ["stranger"]), [undefined, undefined, []], "by one that is not there: not known at all");
});

test("what the rules ask holds for the user's own agents too: the coder says what it followed, the reviewer checks it, the planner names it", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const own = (name: string, uses: HelperSnapshot["uses"]): HelperSnapshot => ({ ...helper, name, uses, instructions: "OWN-WORDS" });
  const { agent } = agentForSession({ ...snapshot, helpers: [own("coder", ["read", "change"]), own("reviewer", ["read"]), own("planner", ["read"]), own("guide", ["read"])] }, { copies: home.dir, rules: "RULES" });
  const [coder, reviewer, planner, guide] = agent!.helpers.map((h) => h.prompt);
  assert.match(coder!, /OWN-WORDS[^]*End your answer with "Rules:"[^]*could not follow, and why/);
  assert.match(reviewer!, /OWN-WORDS[^]*A broken rule is a finding[^]*name its file/);
  assert.match(planner!, /OWN-WORDS[^]*Name for each step the rule file and the skill/);
  assert.doesNotMatch(guide!, /What the rules ask of you/);
});

test("each page an agent is told to open is there, and each that is there is named", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  for (const a of BUILTIN_AGENTS) {
    const named = [...new Set(a.instructions.match(/[\w-]+\.md/g) ?? [])].sort();
    assert.deepEqual(named, a.context.map((c) => c.name), a.name);
    if (named.length === 0) continue;
    const s = agentForSession({ ...a, folder: "", helpers: [] }, { copies: home.dir, rules: "" });
    for (const c of a.context) {
      assert.match(c.text, /^# [A-Z][^\n]+: .{10,}/, `${a.name}/${c.name} says when to open it`);
      assert.ok(s.instructions.includes(`- ${c.name}: `) && !s.instructions.includes(c.text.slice(80, 200)), "only its name and when");
      assert.equal(readFileSync(join(s.readFolders[0]!, "context", c.name), "utf8"), c.text);
    }
  }
});

test("everybody is told whose folder it is and how to get at other code, by what they may do", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const coder: HelperSnapshot = { ...helper, name: "coder", uses: ["read", "change", "commands"] };
  const told = (gives?: { text: string; helpers: boolean }) => agentForSession({ ...snapshot, uses: ["read", "change"], helpers: [helper, coder] }, { copies: home.dir, rules: "", place: "copy", ...(gives ? { gives } : {}) });
  const s = told({ text: "FOLDERS", helpers: false });
  assert.match(s.instructions, /own copy of the repo[^]*connections[^]*add_folder[^]*Blocked/);
  const of = (name: string, from = s) => from.agent!.helpers.find((h) => h.name === name)!.prompt;
  assert.doesNotMatch(of("tester"), /add_folder|To change another/);
  assert.match(of("coder"), /Say in your answer what and where/, "helpers may not add folders here");
  assert.match(of("coder", told({ text: "FOLDERS", helpers: true })), /add_folder/);
  assert.match(told().instructions, /Say in your answer what and where/, "a chat that only looks");
  assert.doesNotMatch(placeText("own", ["read"], false), /own copy|OK/);
});

test("whoever writes files is told that a file somebody asked for goes into the project", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const s = agentForSession({ ...snapshot, helpers: [helper, { ...helper, name: "coder", uses: ["read", "change"] }] }, { copies: home.dir, rules: "" });
  const where = /right into the folder you work in[^]*never give a path in there as the result/;
  const of = (name: string) => s.agent!.helpers.find((h) => h.name === name)!.prompt;
  assert.match(s.instructions, where);
  assert.match(of("coder"), where);
  assert.doesNotMatch(of("tester"), where, "it writes no files");
});
