// The checklist of a chat needs Claude Code's own list tools. It leaves them out for newer models, unless they are named
// (as for one of our agents) or asked for (`env.ts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { ask, sessionOptions } from "../../test/fakeClaude.ts";
import { realClaude } from "../../test/realClaude.ts";
import { rulesHome } from "../../test/rulesRepo.ts";
import { ClaudeProvider } from "./provider.ts";
import { createToolbox } from "./toolbox.ts";

for (const [who, model, withAgent] of [["one of our agents", "opus", true], ["one of our agents", "sonnet", true], ["no agent of ours", "opus", false]] as const) {
  test(`with the real Claude Code: ${who} on ${model} can keep a checklist`, { timeout: 90_000 }, async (t) => {
    const claude = realClaude(t);
    const { dir, team, start } = rulesHome(t);
    let step = 0;
    const api = await claude.api(() => (step++ === 0 ? [{ tool: "TaskCreate", input: { subject: "Add the column", description: "Add the column" } }] : [{ text: "ok" }]));
    const home = join(dir, "home");
    const provider = new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, tools: createToolbox(team.tools, team.jira) });
    const thread = start(null);
    const s = await claude.open(provider, sessionOptions({ threadId: thread.id, model: { model, effort: null }, cwd: join(dir, "demo-rewards"), repoSettings: false, ...(withAgent ? { skills: team.skillsFor(thread) } : {}) }));
    const events = await ask(s, "hi");
    // Listed by name; Claude loads them when it needs them.
    const names = /available via ToolSearch.*?Available agent types/.exec(JSON.stringify(api.requests[0]!.messages))?.[0].split("\\n") ?? [];
    for (const name of ["TaskCreate", "TaskUpdate"]) assert.ok(names.includes(name), name);
    assert.ok(events.some((e) => e.type === "tool.done" && !e.isError), "and it works");
  });
}
