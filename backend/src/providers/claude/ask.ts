import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { query, type SDKAssistantMessageError, type SDKRateLimitInfo, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { AppError } from "../../lib/errors.ts";
import { lockProblem } from "../../lib/lock.ts";
import { guardToolUse, SECRET_READ_RULES } from "../../tools/guards.ts";
import { claudeEnv } from "./env.ts";
import { resultFailure } from "./errors.ts";
import { wasReached } from "./session.ts";
import { spawnClaude, type ClaudeProcess } from "./spawn.ts";

export interface AskInput {
  /** What to do. */
  system: string;
  /** What to do it with. */
  prompt: string;
  /** The answer's shape, a JSON schema. */
  schema: Record<string, unknown>;
  model?: string;
  /** Let it read the files in this folder, secret ones excepted. Without it, it sees only the prompt. */
  readIn?: string;
  /** The same for these, like the team's pages about the repo. */
  alsoRead?: readonly string[];
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** It stops when it cost this much. */
  maxDollars?: number;
  /** Told what it cost, also when there is no answer. */
  spent: (dollars: number) => void;
  /** Told each look into a file, a search or a list, before it happens. */
  saw?: ((tool: string, input: Record<string, unknown>) => void) | undefined;
  /** Told how much of Claude's own limits is used. */
  usage?: ((info: SDKRateLimitInfo) => void) | undefined;
  /** Told whether Claude was reached. */
  reached?: ((yes: boolean) => void) | undefined;
  /** Another Claude Code than the one bundled with the SDK. */
  executable?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

const NO_ANSWER = "Claude did not give a usable answer. Try again.";

/**
 * One question to Claude, outside of any chat. It can change nothing, loads no settings and leaves no conversation behind.
 * Rejects with an AppError in plain words. Whether the answer has the right shape is for the caller to check.
 */
export async function askClaude<T>({ system, prompt, schema, model = "haiku", readIn, alsoRead = [], signal, timeoutMs = 60_000, maxDollars, spent, saw, usage, reached, executable, env = process.env }: AskInput): Promise<T> {
  // Also where they really are: Claude Code follows links before it looks if it may read something.
  const folders = [...new Set([...(readIn === undefined ? [] : [readIn]), ...alsoRead.filter((f) => existsSync(f)).flatMap((f) => [f, realpathSync(f)])])];
  const problem = lockProblem("Claude");
  if (problem !== null) throw new AppError("conflict", problem);
  const stop = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let process: ClaudeProcess | undefined;
  let result: SDKResultMessage | undefined;
  let assistantError: SDKAssistantMessageError | undefined;
  let limitResetsAt: number | undefined;
  const end = () => process?.kill();
  try {
    stop.throwIfAborted();
    const answer = query({
      prompt,
      options: {
        model,
        systemPrompt: system,
        tools: folders.length === 0 ? [] : ["Read", "Grep", "Glob"],
        settingSources: [],
        strictMcpConfig: true,
        permissionMode: "dontAsk",
        settings: { permissions: { deny: [...SECRET_READ_RULES] } },
        hooks: {
          PreToolUse: [
            {
              hooks: [
                async (input) => {
                  if (input.hook_event_name !== "PreToolUse") return {};
                  const reason = guardToolUse(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, input.cwd);
                  if (reason === null) saw?.(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>);
                  return reason === null ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
                },
              ],
              onFailure: "block",
            },
          ],
        },
        persistSession: false,
        ...(maxDollars === undefined ? {} : { maxBudgetUsd: maxDollars }),
        // Without files to read it has no tools, so the folder doesn't matter.
        cwd: folders[0] ?? homedir(),
        additionalDirectories: folders.slice(1),
        env: claudeEnv(env, "ask"),
        outputFormat: { type: "json_schema", schema },
        spawnClaudeCodeProcess: (o) => {
          process = spawnClaude(o);
          return process.child;
        },
        ...(executable === undefined ? {} : { pathToClaudeCodeExecutable: executable }),
      },
    });
    stop.addEventListener("abort", end, { once: true });
    for await (const m of answer) {
      const yes = wasReached(m);
      if (yes !== null) reached?.(yes);
      if (m.type === "assistant" && m.error) assistantError = m.error;
      if (m.type === "rate_limit_event") usage?.(m.rate_limit_info);
      if (m.type === "rate_limit_event" && m.rate_limit_info.resetsAt !== undefined) limitResetsAt = m.rate_limit_info.resetsAt;
      if (m.type === "result") result = m;
    }
  } catch (err) {
    if (!stop.aborted && !result) console.error(`claude did not answer a question: ${String(err)}\n${process?.stderrTail() ?? ""}`);
  } finally {
    stop.removeEventListener("abort", end);
    if (result) spent(result.total_cost_usd);
  }
  if (signal?.aborted) throw new AppError("conflict", "Stopped.");
  if (result?.subtype === "success" && !result.is_error && result.structured_output !== undefined) return result.structured_output as T;
  if (result && (result.subtype !== "success" || result.is_error)) {
    const failure = resultFailure(result, { ...(assistantError === undefined ? {} : { assistantError }), ...(limitResetsAt === undefined ? {} : { limitResetsAt }) });
    if (failure.kind === "money_limit") throw new AppError("busy", "Claude used far more than usual for this, so it was stopped before it was done. Nothing was changed. Try again.");
    if (failure.kind !== "provider_error") throw new AppError("busy", failure.message);
    throw new AppError("internal", NO_ANSWER);
  }
  if (stop.aborted) throw new AppError("busy", "Claude took too long to answer. Try again.");
  throw new AppError("internal", result ? NO_ANSWER : "Claude couldn't start. Check that Claude Code works on this computer (run `claude` in a terminal), then try again.");
}
