import { exec, type ExecOptions, type ExecResult } from "../lib/exec.ts";
import { lockedGit } from "../lib/lock.ts";

/**
 * Git without questions: it must never wait for a password nobody can type. A repo's own settings can name
 * programs for git to start (a file watcher); looking at a repo must not start them.
 * What can't be ruled out (its hooks, its filters) runs closed off like everything of an agent.
 */
export function git(cwd: string, args: readonly string[], options: Omit<ExecOptions, "cwd"> = {}): Promise<ExecResult> {
  const env = { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  return exec(...lockedGit(["-c", "core.fsmonitor=false", ...args], env), { ...options, cwd, env });
}
