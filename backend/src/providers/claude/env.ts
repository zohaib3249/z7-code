/** Where a company puts its managed MCP list. */
export const MANAGED_MCP_FILE = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode/managed-mcp.json" : "/etc/claude-code/managed-mcp.json";

/** Exported by a Claude Code session that started this server; a CLI that sees them acts as part of it. */
const PARENT_SESSION_VARIABLES = [
  "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_AGENT_SDK_VERSION",
  // Commands Claude runs would otherwise start Electron apps as plain Node.
  "ELECTRON_RUN_AS_NODE",
];

/**
 * Environment for one chat's Claude process: the server's own env as is (an API key there is used,
 * HOME is never changed or the Keychain login disappears), minus the parent-session variables.
 */
export function claudeEnv(source: NodeJS.ProcessEnv, threadId: string, helpersAtOnce?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  for (const name of PARENT_SESSION_VARIABLES) delete env[name];
  env.CLAUDE_CODE_ENTRYPOINT = "z7-code";
  // Task lists are kept per chat, not shared with whatever list id the server inherited.
  env.CLAUDE_CODE_TASK_LIST_ID = `z7-${threadId}`;
  // Claude Code leaves its list tools out for newer models, unless they are named (as in a chat with one of our agents).
  env.CLAUDE_CODE_ENABLE_TODO_TOOLS = "1";
  // MCP tool details load when Claude looks for them (tools-mcp-plan 5.9).
  env.ENABLE_TOOL_SEARCH = "true";
  // Helpers work in the background, so the main agent can talk to them. It says "idle" when it and all of them are done.
  env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = "1";
  // Only helpers: a call of the app's own tools, like a question to the user, stays where it is.
  env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS = "0";
  env.CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND = "1";
  // One that waits for the user, or for the main agent, is not stuck.
  env.CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS = String(24 * 60 * 60_000);
  // The user's personal notes in ~/.claude: Claude would read them, and write them without asking.
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  // Claude → helper → its helper. Our own check at every start holds without it (`agentRefusal`).
  env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH = "2";
  // How many helpers are allowed to work at the same time. From Settings → Limits → Helpers at the same time; the user's own shell value wins.
  if (env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS === undefined) env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = String(helpersAtOnce ?? 20);
  // The hooks and tools that Settings put into Claude Code in the terminal: a chat of the app has its own way for them.
  env.Z7_AGENT_CHAT = "1";
  // It would tell Claude to read and change files with shell commands instead of its tools, against what we say.
  env.CLAUDE_CODE_THRIFTY_SONIC = "0";
  // Timers would start turns nobody asked for.
  env.CLAUDE_CODE_DISABLE_CRON = "1";
  return env;
}
