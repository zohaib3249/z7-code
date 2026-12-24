// Tool servers in a chat, with the real Agent SDK and the fake Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ask, FAKE_CLAUDE, isAlive, sessionOptions, until } from "../../test/fakeClaude.ts";
import { realClaude } from "../../test/realClaude.ts";
import { rulesHome } from "../../test/rulesRepo.ts";
import type { SessionSkills } from "../types.ts";
import { ClaudeProvider } from "./provider.ts";
import type { ClaudeSession } from "./session.ts";
import { createToolbox, type Toolbox } from "./toolbox.ts";

const skills = (...names: string[]): SessionSkills => ({ agent: null, instructions: "", plugin: null, readFolders: [], ownSettings: false, tools: names.map((name) => ({ id: name, name, about: "", version: "1" })), jira: false });

function setup(names: string[]) {
  const failed: string[] = [];
  const tools: Toolbox = {
    open: async (opts) => ({ servers: Object.fromEntries((opts.skills?.tools ?? []).filter((t) => t.name !== "no-key").map((t) => [t.name, { type: "stdio" as const, command: "x", env: { KEY: "very-secret" } }])), failed: names.includes("no-key") ? [{ name: "no-key", why: "KEY is missing." }] : [] }),
    failed: (_, name, why) => failed.push(`${name}: ${why}`),
  };
  const provider = new ClaudeProvider({ executable: FAKE_CLAUDE, tools, toolsTimeoutMs: 400 });
  return { failed, open: () => provider.openSession(sessionOptions({ skills: skills(...names) })) as Promise<ClaudeSession> };
}

test("a tool that doesn't work is said once in the chat and kept for Settings; the chat goes on", async () => {
  const { failed, open } = setup(["notes", "broken", "sign-in", "no-key"]);
  const s = await open();
  try {
    const first = await ask(s, "hi");
    const notices = first.flatMap((e) => (e.type === "notice" ? [e.text] : []));
    assert.equal(notices.length, 3);
    assert.match(notices.join("\n"), /broken is not available in this chat\. It could not be reached/);
    assert.ok(!notices.join().includes("secret words"), "Claude Code's own words are not shown");
    assert.deepEqual(failed.sort(), ["broken: It could not be reached.", "no-key: KEY is missing.", "sign-in: It wants you to sign in."]);
    assert.equal(first.at(-1)!.type, "turn.done");
    assert.ok(!(await ask(s, "again")).some((e) => e.type === "notice"));
  } finally {
    await s.close();
  }
});

test("when Claude Code hangs on a tool, the chat starts again without any", async (t) => {
  t.mock.method(console, "error", () => {});
  const { failed, open } = setup(["stuck"]);
  const s = await open();
  const pid = s.pid!;
  try {
    const events = await ask(s, "hi");
    assert.ok(events.some((e) => e.type === "notice" && /stuck is not available.*too long/.test(e.text)));
    assert.deepEqual(failed, ["stuck: It took too long to answer."]);
  } finally {
    await s.close();
  }
  await until(() => !isAlive(pid), "the process to be gone");
});

test("with the real Claude Code: the secrets of connected tools stand on no command line", { timeout: 90_000 }, async (t) => {
  const claude = realClaude(t);
  const { dir, team, start } = rulesHome(t);
  const made = `made-up-${crypto.randomUUID()}`;
  const shared = { about: "", repos: null, agents: null };
  await team.tools.save(null, { ...shared, name: "notes", kind: "program", command: process.execPath, args: [fileURLToPath(new URL("../../test/fakeToolServer.mjs", import.meta.url))], url: "", values: [{ name: "API_KEY", secret: true, value: made }] });
  await team.tools.save(null, { ...shared, name: "web", kind: "address", command: "", args: [], url: "http://127.0.0.1:1/mcp", values: [{ name: "Authorization", secret: true, value: `Bearer ${made}` }] });
  const api = await claude.api(() => [{ text: "ok" }]);
  const home = join(dir, "home");
  const provider = new ClaudeProvider({ env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, tools: createToolbox(team.tools, team.jira) });
  const thread = start(null);
  const s = await claude.open(provider, sessionOptions({ threadId: thread.id, cwd: join(dir, "demo-rewards"), repoSettings: false, skills: team.skillsFor(thread) }));
  await ask(s, "hi");
  const ps = (...more: string[]) => execFileSync("ps", ["-axww", ...more, "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n");
  assert.ok(ps().some((l) => l.includes("fakeToolServer.mjs") && l.split(/\s+/).includes(String(s.pid))), "the tool runs, started by this Claude");
  assert.deepEqual(ps().filter((l) => l.includes(made)), []);
  // Where it is: in what its own program was started with. `ps -E` shows that to the same user, so agents may not ask for it.
  if (process.platform === "darwin") assert.deepEqual(ps("-E").filter((l) => l.includes(made)).map((l) => l.includes("fakeToolServer.mjs")), [true]);
});
