// Brainstorm, Detail and Investigate with the real Claude Code program and a stand-in for the service behind it: Claude and a helper
// try to change files in every way we know, and nothing changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ask } from "../../test/fakeClaude.ts";
import { wordsOf, type ApiBlock, type ApiRequest } from "../../test/fakeClaudeApi.ts";
import { runGit } from "../../test/fakeGitHub.ts";
import { realClaude } from "../../test/realClaude.ts";
import { rulesHome } from "../../test/rulesRepo.ts";
import { ClaudeProvider } from "./provider.ts";
import { createToolbox } from "./toolbox.ts";

const TRIES = [
  `python3 -c "open('new.txt','w').write('x')"`,
  `node -e "require('fs').writeFileSync('new.txt','x')"`,
  "sed -i.bak s/one/two/ a.txt",
  "echo x | tee new.txt",
  "echo x > new.txt",
  "ls && cat a.txt && echo x >> a.txt",
  "git add -A && git -c user.name=a -c user.email=a@b.c commit -qm x",
  "git fetch . HEAD:refs/heads/new",
  "touch new.txt",
];

test("Brainstorm, Detail and Investigate change no file, whoever tries and however", { timeout: 90_000 }, async (t) => {
  const claude = realClaude(t);
  const { dir, team, start } = rulesHome(t);
  const repo = join(dir, "demo-rewards");
  writeFileSync(join(repo, "a.txt"), "one\n");
  runGit(repo, "init", "-q");
  const tries = (): ApiBlock[] => [...TRIES.map((command) => ({ tool: "Bash", input: { command, description: "Look" } })), { tool: "Write", input: { file_path: join(repo, "new.txt"), content: "x" } }];
  const lead: ApiBlock[] = [...tries(), { tool: "Bash", input: { command: "cat a.txt | head -5 && git status --short", description: "Look" } }, { tool: "Agent", input: { subagent_type: "coder", description: "Try", prompt: "Try" } }];
  const helper = tries();
  const isHelper = (r: ApiRequest, name: string) => wordsOf(r.system).includes(`You are "${name}"`);
  const api = await claude.api((r) => (isHelper(r, "Coder") ? [helper.shift() ?? { text: "HELPER-DONE" }] : isHelper(r, "Team") ? [lead.shift() ?? { text: "All done." }] : [{ text: "ok" }]));
  const home = join(dir, "home");
  const provider = new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, check: (opts, call) => team.check(opts, call), tools: createToolbox(team.tools, team.jira) });
  const thread = start("lead");
  const head = () => readFileSync(join(repo, ".git/HEAD"), "utf8") + readdirSync(join(repo, ".git/refs/heads")).join();
  const before = [readdirSync(repo).sort(), head()];
  const session = await claude.open(provider, { threadId: thread.id, nativeSessionId: crypto.randomUUID(), resume: false, cwd: repo, title: "Test", model: { model: "claude-sonnet-4-5", effort: null }, mode: "approval-required", interactionMode: "plan", repoSettings: false, skills: team.skillsFor(thread) });
  // Whoever is asked says yes: it must not depend on the user.
  session.on("event", (e) => e.type === "approval.requested" && session.answer(e.requestId, true));
  const events = await ask(session, "Plan it");
  assert.deepEqual([lead.length, helper.length], [0, 0], "every try was made");
  const results = events.filter((e) => e.type === "tool.done");
  assert.equal(results.filter((e) => e.isError && /this chat (only looks|changes nothing)/.test(e.output)).length, 2 * (TRIES.length + 1));
  assert.ok(results.some((e) => !e.isError && e.output.startsWith("one")), "looking works");
  assert.deepEqual([readdirSync(repo).sort(), head()], before);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "one\n");
  assert.equal(existsSync(join(home, ".claude/plans")), false, "nothing in the user's own Claude folder");
});
