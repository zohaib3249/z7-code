import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS } from "../../../shared/providers.ts";
import { BUILTIN_AGENTS, PLAIN_CHAT, TEAM_CHAT, withHelper } from "./builtin.ts";
import { SOLO_MODES, soloAgent, soloMode } from "./solo.ts";
import { copyPages } from "./forClaude.ts";
import { tempHome } from "../test/tempHome.ts";
import type { AgentSnapshot } from "./types.ts";

const all: AgentSnapshot[] = [withHelper(PLAIN_CHAT), withHelper(TEAM_CHAT), ...BUILTIN_AGENTS.map((a) => ({ ...PLAIN_CHAT, ...a, helpers: [] }) as AgentSnapshot)];

test("no other program is told that it is Claude", () => {
  for (const snapshot of all) {
    const { agent, instructions } = soloAgent(snapshot, PROVIDERS.opencode, ["The rules"]);
    assert.doesNotMatch(instructions, /Claude/, snapshot.name);
    assert.doesNotMatch(agent.title, /Claude/, snapshot.name);
    assert.match(instructions, /The rules$/);
  }
  for (const mode of SOLO_MODES) assert.doesNotMatch(soloMode(mode), /Claude/);
});

test("a chat without a repo goes by the program's name, an agent of the user by its own", () => {
  assert.equal(soloAgent(PLAIN_CHAT, PROVIDERS.opencode, []).agent.title, "OpenCode");
  assert.match(soloAgent(PLAIN_CHAT, PROVIDERS.opencode, []).instructions, /^This chat has no repo/);
  const own = soloAgent({ ...PLAIN_CHAT, name: "shop", title: "Shop expert", description: "knows the shop" }, PROVIDERS.opencode, []);
  assert.equal(own.agent.title, "Shop expert");
  assert.match(own.instructions, /^You are "Shop expert": knows the shop/);
});

test("an agent with pages about its work gets them, with when to open each", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const snapshot = all.find((a) => a.name === "debugger")!;
  const { instructions } = soloAgent(snapshot, PROVIDERS.opencode, [], copyPages(snapshot, home.dir));
  assert.match(instructions, /flow\.md: Flow: to walk from the source/);
  assert.ok(instructions.includes(home.dir));
  assert.doesNotMatch(snapshot.context.map((c) => c.text).join(), /Claude/);
});
