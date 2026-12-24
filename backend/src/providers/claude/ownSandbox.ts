import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SessionOptions } from "../types.ts";
import { MANAGED_MCP_FILE } from "./env.ts";

/**
 * Claude Code can put a lock of its own around commands (its `sandbox` setting). macOS allows no lock inside another
 * one: every command would fail. So it is turned off here, and who wanted it is told.
 */
export function ownSandboxNotice(opts: Pick<SessionOptions, "cwd" | "repoSettings" | "skills">, env: NodeJS.ProcessEnv, managedFile = join(dirname(MANAGED_MCP_FILE), "managed-settings.json")): string | null {
  // These stand above what we say.
  if (wants(managedFile)) return "Your company's settings for Claude Code put a sandbox around commands. Two of them don't work inside each other, so commands will fail in this chat. Ask whoever looks after those settings to leave Z7 Code out.";
  const files = [...(opts.skills?.ownSettings ? [join(env.CLAUDE_CONFIG_DIR ?? join(env.HOME ?? homedir(), ".claude"), "settings.json")] : []), ...(opts.repoSettings ? [join(opts.cwd, ".claude/settings.json")] : [])];
  return files.some(wants) ? "Claude Code's own sandbox is turned on in your settings or in this repo's. It doesn't work inside the protection of Z7 Code, so it is off in this chat: what it forbids, such as some websites or folders, is not forbidden here. Add a guardrail for what matters to you." : null;
}

function wants(file: string): boolean {
  try {
    return (JSON.parse(readFileSync(file, "utf8")) as { sandbox?: { enabled?: unknown } } | null)?.sandbox?.enabled === true;
  } catch {
    return false; // not there
  }
}
