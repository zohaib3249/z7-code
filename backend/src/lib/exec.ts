import { system } from "../system/index.ts";
import { spawnProgram } from "./onWindows.ts";
import { signalGroup } from "./processTree.ts";

export interface ExecResult {
  /** Null when it was ended by a signal: too slow, called off, or too much output. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The program is not on this computer. */
  missing: boolean;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** 60 s when left out. Null = as long as it takes. */
  timeoutMs?: number | null;
  maxBytes?: number;
  signal?: AbortSignal;
  /** Given on its standard input, so it is on no command line. */
  input?: string | Buffer;
  /** Gets what it writes to stderr as it comes: progress. */
  onStderr?: (text: string) => void;
  /** Runs apart from our terminal, so nothing it starts can ask there, and all of it is ended together. */
  apart?: boolean;
  /** With `apart`: what it left running is ended with it. */
  leavesNothing?: boolean;
  /** "latin1" keeps every byte of its output, for what may be no UTF-8. */
  encoding?: "utf8" | "latin1";
}

/** Those that run right now, and how to end them. */
const running = new Map<() => void, () => void>();

/** The app closes: whatever still runs, or waits for an answer of macOS, is not left behind. Asked nicely first, so git tidies up. */
export async function endAll(waitMs = 1000): Promise<void> {
  for (const ask of running.values()) ask();
  for (const until = Date.now() + waitMs; running.size > 0 && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20));
  for (const kill of running.keys()) kill();
}

/**
 * Run a program with a list of arguments, never through a shell. A failing program is a result, not an exception.
 * Its output may hold private things: whoever shows or logs it decides what of it.
 */
export function exec(command: string, args: readonly string[], { cwd, env, timeoutMs = 60_000, maxBytes = 32 * 1024 * 1024, signal, input, onStderr, apart = false, leavesNothing = false, encoding = "utf8" }: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ code: null, stdout: "", stderr: "", missing: false, timedOut: false });
    const child = spawnProgram(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: apart, windowsHide: true });
    // It may end without reading all of it; its answer says why.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    const kill = () => {
      if (!apart || child.pid === undefined) return void child.kill("SIGKILL");
      signalGroup(child.pid, "SIGKILL");
    };
    running.set(kill, () => void child.kill("SIGTERM"));
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            kill();
          }, timeoutMs);
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) return kill();
      into.push(chunk);
    };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    if (onStderr) child.stderr.on("data", (chunk: Buffer) => onStderr(chunk.toString("utf8")));
    signal?.addEventListener("abort", kill, { once: true });
    const done = (code: number | null, missing: boolean) => {
      clearTimeout(timer);
      running.delete(kill);
      signal?.removeEventListener("abort", kill);
      resolve({ code, stdout: Buffer.concat(out).toString(encoding), stderr: Buffer.concat(err).toString("utf8"), missing, timedOut });
    };
    child.on("error", (e: NodeJS.ErrnoException) => {
      // Also raised when `cwd` is gone, which says nothing about the program.
      if (child.pid === undefined) done(null, e.code === "ENOENT" && e.syscall === `spawn ${command}` && cwd === undefined);
    });
    // On Windows its pid is free again once it is gone, and another program may get it: that one is not ended.
    if (apart && leavesNothing && system.places.hasProcessGroups) child.on("exit", kill);
    child.on("close", (code) => done(code, false));
  });
}
