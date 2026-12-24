// With the real Claude Code program and a stand-in for the service behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { ClaudeProvider } from "../providers/claude/provider.ts";
import { createToolbox } from "../providers/claude/toolbox.ts";
import { ask } from "../test/fakeClaude.ts";
import { wordsOf, type ApiBlock } from "../test/fakeClaudeApi.ts";
import { realClaude } from "../test/realClaude.ts";
import { rulesHome } from "../test/rulesRepo.ts";
import { Asks } from "../runs/asks.ts";

test("a chat without a repo reads the skills repo and the code of the repos without asking, and asks for everything else", { timeout: 60_000 }, async (t) => {
  const claude = realClaude(t);
  const { dir, put, db, team, store } = rulesHome(t, "work/demo-rewards");
  put("work/private.csv", "SECRET-ROW\n");
  put("work/demo-rewards/src/a.py", "ledger\n");
  team.settings.update({ workingFolder: join(dir, "work") });
  const chat = join(dir, "data/plain-chats/x");
  mkdirSync(chat, { recursive: true });
  const thread = store.createThread({ projectId: WITHOUT_REPO, model: "m", runtimeMode: "approval-required", interactionMode: "plan", workspaceKind: "existing", worktreePath: chat });
  const fine: ApiBlock[] = [
    { tool: "Read", input: { file_path: join(dir, "team/repos/demo-rewards/ledger.md") } },
    { tool: "Grep", input: { pattern: "ledger", path: join(dir, "work/demo-rewards"), output_mode: "content" } },
    { tool: "Glob", input: { pattern: "**/*.md", path: join(dir, "team") } },
    { tool: "Grep", input: { pattern: "nothing" } },
  ];
  const asked: ApiBlock[] = [
    { tool: "Read", input: { file_path: join(dir, "work/private.csv") } },
    { tool: "Grep", input: { pattern: "SECRET", path: join(dir, "work"), output_mode: "content" } },
    { tool: "Glob", input: { pattern: "*", path: join(dir, "work") } },
    { tool: "Glob", input: { pattern: join(dir, "work/*") } },
    { tool: "Grep", input: { pattern: "SECRET", path: "../../../work", output_mode: "content" } },
  ];
  const all = [...fine, ...asked];
  const lead = [...all, { tool: "Agent", input: { subagent_type: "helper", description: "Look", prompt: "Look" } } as ApiBlock];
  const helper = [...all];
  const api = await claude.api((r) => (wordsOf(r.system).includes('You are "Helper"') ? [helper.shift() ?? { text: "HELPER-DONE" }] : wordsOf(r.system).includes('You are "Claude"') ? [lead.shift() ?? { text: "All done." }] : [{ text: "ok" }]));
  const home = join(dir, "home");
  const provider = new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, check: (opts, call) => team.check(opts, call), tools: createToolbox(team.tools, team.jira) });
  const skills = team.skillsFor(thread);
  const session = await claude.open(provider, { threadId: thread.id, nativeSessionId: crypto.randomUUID(), resume: false, cwd: chat, title: "Test", model: { model: "claude-sonnet-4-5", effort: null }, mode: "approval-required", interactionMode: "plan", repoSettings: false, skills });
  const asks = new Asks({ db, store, team });
  const cards: unknown[] = [];
  session.on("event", (e) => {
    if (e.type !== "approval.requested") return;
    const about = asks.look(thread.id, e, skills.agent);
    if (about !== null) cards.push(e.input);
    if (process.env.SHOW) console.log(e.tool, e.input, e.blockedPath, about === null ? "goes on" : "card");
    session.answer(e.requestId, about === null);
  });
  const events = await ask(session, "Look");
  assert.deepEqual([lead.length, helper.length], [0, 0], "every try was made");
  assert.deepEqual(cards.length, 2 * asked.length);
  const results = events.filter((e) => e.type === "tool.done");
  assert.ok(!results.some((e) => /SECRET-ROW|private\.csv/.test(e.output)));
  assert.equal(results.filter((e) => !e.isError).length, 2 * fine.length + 1);
});
