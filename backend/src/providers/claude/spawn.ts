import type { ChildProcess } from "node:child_process";
import { AppError } from "../../lib/errors.ts";
import { locked, lockProblem, type Closed, type Fence } from "../../lib/lock.ts";
import { isWindows, spawnProgram } from "../../lib/onWindows.ts";
import { killRemembered, killTrees, killTreesSoon, processesNow, signalGroup, withDescendants, type ProcessRow } from "../../lib/processTree.ts";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

const STDERR_TAIL = 2048;
/** Claude processes alive right now, so none outlives this server. */
const live = new Set<number>();
/** This one was started by us. */
export const isOurs = (pid: number): boolean => live.has(pid);
const chatOf = new Map<number, string>();
/** This process works for this chat. */
export function worksFor(pid: number | undefined, threadId: string | undefined): void {
  if (pid !== undefined && threadId !== undefined && live.has(pid)) chatOf.set(pid, threadId);
}
/** All agents that run now. Without a chat: a question of the app itself, like for a title. */
export const agentsNow = (): { pid: number; threadId: string | null }[] => [...live].map((pid) => ({ pid, threadId: chatOf.get(pid) ?? null }));

function killGroup(pid: number): void {
  // On Windows the pid is free again once it exited; what it left is ended from what was remembered.
  if (!isWindows()) signalGroup(pid, "SIGKILL");
}

// Claude runs in its own process group, so Ctrl-C and a crash of this server don't reach it. The commands it runs are in
// groups of their own again, so its group alone is not enough.
process.on("exit", () => {
  if (live.size > 0) killTrees([...live]);
});

export interface AgentProcess {
  readonly child: ChildProcess;
  readonly pid: number | undefined;
  /** Resolves when the process is gone (or never started). */
  readonly exited: Promise<void>;
  /** Last lines the process wrote to stderr; for the log and for telling failures apart, never for the user. */
  stderrTail(): string;
  /** Call before asking it to stop: once it is gone, nothing tells which commands were its own. */
  rememberChildren(): Promise<void>;
  /** Kill it and everything it started. `exited` says when it is gone. */
  kill(): void;
}

export interface ClaudeProcess extends Omit<AgentProcess, "child"> {
  readonly child: SpawnedProcess;
}

/**
 * Start Claude Code as the leader of its own group; when it exits, its group and the children remembered are killed too.
 * It and all it starts are closed off from the app, always. In the app's folder it may write only in the chat's copy and in
 * `open`.
 */
export function spawnClaude(o: SpawnOptions, closed?: Closed, open: readonly string[] = []): ClaudeProcess {
  const problem = lockProblem("Claude");
  if (problem !== null) throw new AppError("conflict", problem);
  const { child, ...rest } = start(locked(o.command, o.args, { env: o.env, cwd: o.cwd, open: [...(o.cwd === undefined ? [] : [o.cwd]), ...open], closed }), o);
  return { child: child as unknown as SpawnedProcess, ...rest };
}

/** The same for another agent program. It is held to `fence` on top. */
export function spawnFenced(name: string, o: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }, fence: Fence, closed?: Closed): AgentProcess {
  const problem = lockProblem(name, true);
  if (problem !== null) throw new AppError("conflict", problem);
  return start(locked(o.command, o.args, { env: o.env, cwd: o.cwd, closed, fence }), o);
}

function start([command, args]: [string, string[]], o: Pick<SpawnOptions, "cwd" | "env"> & { signal?: AbortSignal }): AgentProcess {
  // A codex or gemini from npm is a .cmd on Windows: it is found and run through cmd.exe there.
  const child: ChildProcess = spawnProgram(command, args, { cwd: o.cwd, env: o.env, signal: o.signal, stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true });
  const pid = child.pid;
  let tail = "";
  let children: ProcessRow[] = [];
  // Always read, so a chatty process never blocks on a full pipe.
  child.stderr!.setEncoding("utf8").on("data", (text: string) => (tail = (tail + text).slice(-STDERR_TAIL)));
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => {
      if (pid !== undefined) {
        killGroup(pid);
        live.delete(pid);
        chatOf.delete(pid);
        return void killRemembered(children).finally(resolve);
      }
      resolve();
    });
    // Without a pid it never started, so there is no "exit". With one, "error" is only a failed signal.
    child.on("error", () => {
      if (pid === undefined) resolve();
    });
  });
  if (pid !== undefined) live.add(pid);
  return {
    child,
    pid,
    exited,
    stderrTail: () => tail,
    rememberChildren: async () => {
      if (pid === undefined || !live.has(pid)) return;
      // A busy computer may not list them at once. Then what was known before still counts.
      let found = await processesNow();
      if (found.length === 0) found = await processesNow();
      if (found.length > 0) children = withDescendants(found, [pid]).filter((p) => p.pid !== pid);
    },
    kill: () => {
      if (pid !== undefined && live.has(pid)) void killTreesSoon([pid]);
    },
  };
}
