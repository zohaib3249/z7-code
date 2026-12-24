import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeEnv } from "./env.ts";

test("claude env: passes the server env through, including an API key, HOME and CLAUDE_CONFIG_DIR", () => {
  const env = claudeEnv({ HOME: "/Users/x", PATH: "/bin", ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: "http://proxy", CLAUDE_CONFIG_DIR: "/c" }, "t1");
  assert.equal(env.HOME, "/Users/x");
  assert.equal(env.PATH, "/bin");
  assert.equal(env.ANTHROPIC_API_KEY, "k");
  assert.equal(env.ANTHROPIC_BASE_URL, "http://proxy");
  assert.equal(env.CLAUDE_CONFIG_DIR, "/c");
});

test("claude env: drops what a parent Claude Code session exports and sets our own values", () => {
  const parent = {
    CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_HOST_SESSION_ID: "h", CLAUDE_CODE_CHILD_SESSION: "1",
    CLAUDE_CODE_SESSION_ATTENDED: "1", CLAUDE_CODE_MESSAGING_SOCKET: "/s", CLAUDE_CODE_MESSAGING_TOKEN: "t",
    CLAUDE_CODE_EXECPATH: "/e", CLAUDE_CODE_DESKTOP_APP_VERSION: "1", CLAUDE_EFFORT: "max", CLAUDE_PID: "1",
    CLAUDE_AGENT_SDK_VERSION: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", ELECTRON_RUN_AS_NODE: "1",
  };
  const source = { ...parent, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_TASK_LIST_ID: "parent-list" };
  const env = claudeEnv(source, "t1");
  for (const name of Object.keys(parent)) assert.equal(name in env, false, name);
  assert.equal(env.CLAUDE_CODE_ENTRYPOINT, "z7-code");
  assert.equal(env.CLAUDE_CODE_TASK_LIST_ID, "z7-t1");
  assert.equal(env.ENABLE_TOOL_SEARCH, "true");
  assert.equal(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1", "the user's personal notes are not read or written");
  assert.equal(env.CLAUDE_CODE_DISABLE_CRON, "1", "Claude can't set timers that start turns nobody asked for");
  assert.equal(env.Z7_AGENT_CHAT, "1", "hooks and tools for the terminal stay quiet in a chat of the app");
  assert.equal(env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, "1", "or nobody knows when the main agent and all it started are done");
  assert.deepEqual([env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS, env.CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND], ["0", "1"], "a question to the user stays a call");
  assert.equal(source.CLAUDECODE, "1", "the server's own env is not changed");
});
