import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { exec, type ExecResult } from "../lib/exec.ts";
import { hasFence, isLocked, locked, lockProblem } from "../lib/lock.ts";
import { spawnProgram, windowsBasics } from "../lib/onWindows.ts";
import { realPath } from "../lib/realPath.ts";
import { withInstalled } from "../providers/install.ts";

// The checkers of a repo are the repo's own code: an `eslint.config.js` is a program, and an agent can write one. So they
// never run like the app does. They read the repo and their own tools, write nothing but their own temporary files, and
// reach no other computer. Without that a chat that is held to rules could get around them by asking for a check.

const HERE = import.meta.dirname;
/** Where the packages of the app are. */
const PACKAGES = [join(HERE, "../../node_modules"), join(HERE, "../../../node_modules")];

/** A folder and what in the user's own folder it is made with, such as shared packages. */
export interface Where {
  root: string;
  /** More that may be read. */
  also: readonly string[];
}

function around({ root, also }: Where, command: string, args: readonly string[], cwd: string): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const tmp = join(realPath(tmpdir()), "z7-checks");
  mkdirSync(tmp, { recursive: true });
  // Nothing else of the app's own settings: a key there is none of their business.
  const env: NodeJS.ProcessEnv = { ...windowsBasics(), PATH: [dirname(process.execPath), withInstalled(process.env, homedir())].join(delimiter), HOME: homedir(), TMPDIR: tmp, LANG: "en_US.UTF-8", NO_COLOR: "1", CI: "1" };
  const [c, a] = hasFence() && isLocked() ? locked(command, args, { env, cwd, fence: { writes: [tmp], but: [], reads: [root, ...also, HERE, ...PACKAGES, dirname(process.execPath)], offline: true } }) : locked(command, args, { env, cwd });
  return { command: c, args: a, env };
}

/** Why nothing can be checked here; null = it can. */
export const fenceProblem = (): string | null => lockProblem("The check of the code", hasFence());

export function startFenced(where: Where, command: string, args: readonly string[], cwd = where.root): ChildProcess {
  const run = around(where, command, args, cwd);
  return spawnProgram(run.command, run.args, { cwd, env: run.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
}

export function runFenced(where: Where, command: string, args: readonly string[], { cwd = where.root, input, timeoutMs = 120_000, signal }: { cwd?: string; input?: string; timeoutMs?: number; signal?: AbortSignal | undefined } = {}): Promise<ExecResult> {
  const run = around(where, command, args, cwd);
  return exec(run.command, run.args, { cwd, env: run.env, timeoutMs, apart: true, leavesNothing: true, maxBytes: 64 * 1024 * 1024, ...(input === undefined ? {} : { input }), ...(signal ? { signal } : {}) });
}
