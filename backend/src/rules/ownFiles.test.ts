import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import { ask } from "../test/fakeClaude.ts";
import { type ApiAnswer, type ApiBlock, type ApiRequest, wordsOf } from "../test/fakeClaudeApi.ts";
import { realClaude } from "../test/realClaude.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { readRepoSettings } from "../tools/repoSettings.ts";
import { BUILTIN_AGENTS, LEAD } from "../skills/builtin.ts";

// The real Claude Code with a stand-in for the service: what a repo has for Claude Code itself, and which agent gets it.

const LEAD_TITLE = BUILTIN_AGENTS.find((a) => a.name === LEAD)!.title;
const who = (r: ApiRequest) => /You are "([^"]+)"/.exec(wordsOf(r.system))?.[1] ?? "?";
const all = (rs: ApiRequest[]) => rs.map((r) => wordsOf(r.system) + wordsOf(r.messages) + JSON.stringify(r.tools?.map((x) => [x.name, x.description]))).join("\n");

type Said = "on" | "off" | null;
async function look(t: TestContext, use: Said, copy = false) {
  const claude = realClaude(t);
  const s = rulesHome(t);
  s.put("demo-rewards/CLAUDE.md", "MAIN-CLAUDE\n");
  s.put("demo-rewards/api/CLAUDE.md", "SUB-CLAUDE\n");
  s.put("demo-rewards/api/a.py", "a = 1\n");
  s.put("demo-rewards/api/b.py", "b = 1\n");
  s.put("demo-rewards/.claude/rules/always.md", "ALWAYS-RULE\n");
  s.put("demo-rewards/.claude/rules/deep/py.md", "---\npaths:\n  - \"api/**/*.py\"\n---\nPATH-RULE\n");
  s.put("demo-rewards/.claude/skills/ship-it/SKILL.md", "---\nname: ship-it\ndescription: SHIP-SKILL when shipping.\n---\nSHIP-STEPS\n");
  s.put("demo-rewards/.claude/skills/add-campaign-handler/SKILL.md", "---\nname: add-campaign-handler\ndescription: OWN-HANDLER of the repo.\n---\nOWN-STEPS\n");
  s.put("demo-rewards/.claude/agents/money-checker.md", "---\nname: money-checker\ndescription: MONEY-AGENT checks sums.\ntools: Read, Grep\nmodel: haiku\ncolor: red\n---\nMONEY-TEXT\n");
  if (use !== null) s.store.setRepoSettings(s.project.id, use, readRepoSettings(join(s.dir, "demo-rewards"))!.hash);
  let cwd = join(s.dir, "demo-rewards");
  if (copy) cpSync(cwd, (cwd = join(s.dir, "copy")), { recursive: true });
  const thread = s.start("lead");
  if (copy) s.db.prepare("UPDATE threads SET worktree_path = ? WHERE id = ?").run(cwd, thread.id);
  const start = (name: string): ApiBlock => ({ tool: "Agent", input: { subagent_type: name, description: "do", prompt: "TASK" } });
  const steps: Record<string, ApiBlock[]> = {
    [LEAD_TITLE]: [start("coder"), start("reviewer"), start("money-checker")],
    Coder: [{ tool: "Bash", input: { command: `echo "b = 2" | tee ${join(cwd, "api/b.py")}` } }],
    Reviewer: [{ tool: "Read", input: { file_path: join(cwd, "api/a.py") } }],
  };
  const answer: ApiAnswer = (r) => [steps[who(r)]?.shift() ?? { text: "DONE" }];
  const api = await claude.api(answer);
  const home = join(s.dir, "home");
  const provider = new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, check: (o, c) => s.team.check(o, c), tools: createToolbox(s.team.tools, s.team.jira, s.team) });
  const now = s.store.getThread(thread.id)!;
  const session = await claude.open(provider, { threadId: thread.id, nativeSessionId: randomUUID(), resume: false, cwd, title: "T", model: { model: "claude-sonnet-4-5", effort: null }, mode: "full-access", interactionMode: "default", repoSettings: use === "on", skills: s.team.skillsFor(now) });
  await ask(session, "go");
  const of = (name: string) => api.requests.filter((r) => who(r) === name);
  /** How often it stands in the last thing the agent was sent. */
  const seen = (name: string) => {
    const text = all(of(name).slice(-1));
    return Object.fromEntries(["MAIN-CLAUDE", "SUB-CLAUDE", "ALWAYS-RULE", "PATH-RULE", "SHIP-SKILL", "OWN-HANDLER", "Add a campaign with", "MONEY-AGENT"].map((w) => [w, text.split(w).length - 1]));
  };
  return { s, thread: now, seen, ran: api.requests.some((r) => all([r]).includes("MONEY-TEXT")) };
}

const START = { "MAIN-CLAUDE": 1, "ALWAYS-RULE": 1, "SHIP-SKILL": 1, "OWN-HANDLER": 1, "Add a campaign with": 0 };
for (const [use, copy, name] of [["on", false, "the user lets Claude Code use them"], [null, false, "not decided yet"], [null, true, "in a copy of the chat"], ["on", true, "in a copy, with the user's yes"]] as const)
  test(`a repo's own CLAUDE.md, rules, skills and agents reach everybody once: ${name}`, { timeout: 170_000 }, async (t) => {
    const h = await look(t, use, copy);
    assert.deepEqual(h.seen(LEAD_TITLE), { ...START, "SUB-CLAUDE": 0, "PATH-RULE": 0, "MONEY-AGENT": 1 });
    // The coder changes a file without reading it, the reviewer only reads.
    for (const agent of ["Coder", "Reviewer"]) assert.deepEqual(h.seen(agent), { ...START, "SUB-CLAUDE": 1, "PATH-RULE": 1, "MONEY-AGENT": 1 }, agent);
    assert.equal(h.ran, true, "the lead can start the repo's own agent");
    const { items } = h.s.team.given(h.thread.id);
    assert.match(items.find((i) => i.kind === "skill" && i.title === "Add campaign handler")!.when!, /This repo’s own, in place of the shared one/);
  });

test("the user said no to them: only CLAUDE.md is told, and the shared skill counts again", { timeout: 170_000 }, async (t) => {
  const h = await look(t, "off");
  assert.deepEqual(h.seen("Coder"), { "MAIN-CLAUDE": 1, "SUB-CLAUDE": 1, "ALWAYS-RULE": 0, "PATH-RULE": 0, "SHIP-SKILL": 0, "OWN-HANDLER": 0, "Add a campaign with": 1, "MONEY-AGENT": 0 });
  assert.equal(h.ran, false);
});
