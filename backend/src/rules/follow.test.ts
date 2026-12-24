import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import { ask } from "../test/fakeClaude.ts";
import { type ApiAnswer, type ApiBlock, type ApiRequest, wordsOf } from "../test/fakeClaudeApi.ts";
import { realClaude } from "../test/realClaude.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { BUILTIN_AGENTS, LEAD } from "../skills/builtin.ts";

// The real Claude Code with a stand-in for the service: what stands in front of each agent when it changes a file.

const LEAD_TITLE = BUILTIN_AGENTS.find((a) => a.name === LEAD)!.title;
const who = (r: ApiRequest) => /You are "([^"]+)"/.exec(wordsOf(r.system))?.[1] ?? "?";
const said = (r: ApiRequest) => wordsOf(r.messages);

test("a coder has the rule for a file before its change is made, and the reviewer has it when it opens the file", { timeout: 120_000 }, async (t) => {
  const claude = realClaude(t);
  const s = rulesHome(t);
  const repo = join(s.dir, "demo-rewards");
  const file = join(repo, "tests/test_a.py");
  s.put("demo-rewards/.code/rules/tests.md", "---\nfiles: ['tests/**']\n---\nTEST-RULE: names start with zz_.\n");
  s.put("demo-rewards/CLAUDE.md", "CLAUDE-MD-TEXT\n");
  s.put("demo-rewards/tests/test_a.py", "old = 1\n");
  const thread = s.start("lead");
  const start = (name: string): ApiBlock => ({ tool: "Agent", input: { subagent_type: name, description: "do", prompt: "TASK" } });
  const write: ApiBlock = { tool: "Bash", input: { command: `echo "new = 1" | tee ${file}` } };
  const before: string[] = [];
  const steps: Record<string, ApiBlock[]> = { [LEAD_TITLE]: [start("coder"), start("reviewer")], Coder: [write, { tool: "Bash", input: { command: "sleep 1.1" } }, write], Reviewer: [{ tool: "Read", input: { file_path: file } }] };
  const answer: ApiAnswer = (r) => {
    if (who(r) === "Coder") before.push(readFileSync(file, "utf8"));
    const next = steps[who(r)]?.shift();
    return [next ?? { text: "DONE" }];
  };
  const api = await claude.api(answer);
  const home = join(s.dir, "home");
  const provider = new ClaudeProvider({
    env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    check: (o, c) => s.team.check(o, c),
    tools: createToolbox(s.team.tools, s.team.jira, s.team),
  });
  const session = await claude.open(provider, { threadId: thread.id, nativeSessionId: randomUUID(), resume: false, cwd: repo, title: "T", model: { model: "claude-sonnet-4-5", effort: null }, mode: "full-access", interactionMode: "default", repoSettings: false, skills: s.team.skillsFor(thread) });
  const events = await ask(session, "go");

  const coder = api.requests.filter((r) => who(r) === "Coder");
  for (const words of ["GLOBAL-RULE", "REPO-RULE", "wins over what is for every repo"]) assert.ok(wordsOf(coder[0]!.system).includes(words), words);
  assert.match(wordsOf(coder[0]!.system), /CLAUDE\.md/, "the repo's settings are not loaded, so it is told to read the page itself");
  assert.match(said(coder[0]!), /z7:add-campaign-handler: Add a campaign/, "Claude Code lists the skills to a helper too");
  assert.deepEqual(before, ["old = 1\n", "old = 1\n", "old = 1\n", "new = 1\n"], "nothing was changed before the rule was read");
  assert.doesNotMatch(said(coder[0]!), /TEST-RULE/);
  assert.match(said(coder[1]!), /Not changed yet[\s\S]*TEST-RULE/);
  assert.match(said(api.requests.filter((r) => who(r) === "Reviewer").at(-1)!), /TEST-RULE/);
  const stopped = events.find((e) => e.type === "tool.done" && e.isError);
  assert.ok(stopped?.type === "tool.done" && s.team.rulesGiven(stopped.toolUseId)?.stopped, "the user sees it as reading, not as something that failed");
});
