// LIVE: one real Claude call on this computer's login. Run by hand: pnpm -C backend live:smoke
// Proves the SDK starts its bundled Claude Code, uses the login (no API key), and answers.
import { randomUUID } from "node:crypto";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeEnv } from "../src/providers/claude/env.ts";
import { liveRepo } from "../src/test/liveRepo.ts";

const repo = liveRepo();
let release = () => {};
const finished = new Promise<void>((resolve) => (release = resolve));
async function* prompt(): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content: "Say hi." }, parent_tool_use_id: null, uuid: randomUUID() };
  await finished; // keep the input open, as a chat session does
}

const q = query({
  prompt: prompt(),
  options: {
    model: process.env.Z7_LIVE_MODEL ?? "haiku",
    cwd: repo.dir,
    env: claudeEnv(process.env, randomUUID()),
    settingSources: ["project"],
    strictMcpConfig: true,
    permissionMode: "default",
    permissionPrompts: "none",
    persistSession: false,
  },
});
const watchdog = setTimeout(() => {
  console.error("No answer in 2 minutes. Check that `claude` works in a terminal.");
  q.close();
  process.exitCode = 1;
}, 120_000);

try {
  const init = await q.initializationResult();
  // Account email and organisation are left out on purpose.
  console.log("login:", { apiProvider: init.account.apiProvider, apiKeySource: init.account.apiKeySource ?? "none", subscription: init.account.subscriptionType !== undefined });
  console.log("models:", init.models.map((m) => `${m.value} → ${m.resolvedModel ?? "?"} [${(m.supportedEffortLevels ?? []).join(",")}]`));
  for await (const msg of q) {
    if (msg.type === "system" && msg.subtype === "init") {
      console.log("init:", { apiKeySource: msg.apiKeySource, model: msg.model, version: msg.claude_code_version, mcp: msg.mcp_servers.length, permissionMode: msg.permissionMode });
    } else if (msg.type === "result") {
      console.log("result:", { subtype: msg.subtype, isError: msg.is_error, text: msg.subtype === "success" ? msg.result : msg.errors });
      if (msg.is_error) process.exitCode = 1;
      break;
    } else console.log("message:", msg.type);
  }
} finally {
  clearTimeout(watchdog);
  release();
  q.close();
  repo.cleanup();
}
