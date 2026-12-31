import { homedir } from "node:os";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { claudeEnv } from "../providers/claude/env.ts";
import { spawnClaude, type ClaudeProcess } from "../providers/claude/spawn.ts";
import { readUsage, type Reading } from "./reading.ts";

const TIMEOUT_MS = 30_000;

/** Asks Claude Code how much is used. Nothing is said to Claude, so it costs nothing. Rejects when there is no usable answer in time. */
export async function askUsage({ executable, env = process.env, timeoutMs = TIMEOUT_MS }: { executable?: string | undefined; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<Reading> {
  let child: ClaudeProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let ends = () => {};
  const over = new Promise<void>((resolve) => (ends = resolve));
  const nothing = async function* (): AsyncGenerator<never> {
    await over;
  };
  const q = query({
    prompt: nothing(),
    options: {
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      cwd: homedir(),
      env: claudeEnv(env, "usage"),
      spawnClaudeCodeProcess: (o) => (child = spawnClaude(o)).child,
      ...(executable === undefined ? {} : { pathToClaudeCodeExecutable: executable }),
    },
  });
  try {
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("no answer in time")), timeoutMs)));
    const raw = await Promise.race([q.initializationResult().then(() => q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })), late]);
    const reading = readUsage(raw);
    if (reading === null) throw new Error("the answer has another shape");
    return reading;
  } finally {
    clearTimeout(timer);
    ends();
    try {
      q.close();
    } catch {
      // It is gone already.
    }
    child?.killSoon();
  }
}
