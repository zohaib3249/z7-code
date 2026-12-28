import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_AGENTS } from "./builtin.ts";
import { SOLO_MODES, soloAgent, soloMode, soloNoRepoText } from "./solo.ts";
import { copyPages } from "./forClaude.ts";
import { tempHome } from "../test/tempHome.ts";
import type { AgentSnapshot } from "./types.ts";

const all: AgentSnapshot[] = BUILTIN_AGENTS.map((a) => ({ folder: "", ...a, helpers: [] }) as AgentSnapshot);

test("no other program is told that it is Claude", () => {
  for (const snapshot of all) {
    const { agent, instructions } = soloAgent(snapshot, "", ["The rules"]);
    assert.doesNotMatch(instructions, /Claude/, snapshot.name);
    assert.doesNotMatch(agent.title, /Claude/, snapshot.name);
    assert.match(instructions, /The rules$/);
  }
  for (const mode of SOLO_MODES) assert.doesNotMatch(soloMode(mode), /Claude/);
});

test("who it is comes first, then the mode; the team works alone, and changes nothing where nobody of it may", () => {
  const team = all.find((a) => a.name === "lead")!;
  assert.match(soloAgent(team, soloMode("debug"), ["The rules"]).instructions, /^# Agent: Team\n[^]*# Mode: Debug\n[^]*The rules$/);
  assert.match(soloAgent(all.find((a) => a.name === "coder")!, soloMode("auto"), []).instructions, /^# Agent: Coder\nYou are "Coder": [^]*# Mode: Auto\n/);
  const looks = soloAgent({ ...team, uses: ["read", "web"] }, "", [soloNoRepoText(false)]);
  assert.deepEqual(looks.agent.uses, ["read", "web"]);
  assert.match(looks.instructions, /You may not change files/);
});

test("an agent with pages about its work gets them, with when to open each", (t) => {
  const home = tempHome();
  t.after(home.cleanup);
  const snapshot = all.find((a) => a.name === "debugger")!;
  const { instructions } = soloAgent(snapshot, "", [], copyPages(snapshot, home.dir));
  assert.match(instructions, /flow\.md: Flow: to walk from the source/);
  assert.ok(instructions.includes(home.dir));
  assert.doesNotMatch(snapshot.context.map((c) => c.text).join(), /Claude/);
});
