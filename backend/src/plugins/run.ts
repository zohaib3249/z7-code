import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { type Closed, locked, lockProblem } from "../lib/lock.ts";
import { windowsBasics } from "../lib/onWindows.ts";
import { reachOf } from "../providers/others/provider.ts";
import { find, searchPath } from "../workflows/versions.ts";

export interface RunOf {
  command: string;
  args: readonly string[];
  /** The plugin's own folder: it may read it, and never write there. */
  plugin: string;
  /** Null = no folder of the user: it runs in an empty one. */
  cwd: string | null;
  changes: boolean;
  internet: boolean;
  /** What the user gave this plugin. Nothing else of the app or the computer goes along. */
  values: Record<string, string>;
  /** On its standard input. */
  input: string;
  seconds: number;
  /** What nobody in this chat may touch. */
  closed?: Closed | undefined;
  signal?: AbortSignal | undefined;
}
export interface Ran {
  how: "done" | "failed" | "stopped" | "late";
  code: number | null;
  out: string;
  err: string;
}
const MOST_BYTES = 4_000_000;

/** A program of a plugin, behind the fence: it reads the chat's folder, and writes there only when it said that it changes things. */
export async function runProgram({ command, args, plugin, cwd, changes, internet, values, input, seconds, closed, signal }: RunOf): Promise<Ran> {
  const problem = lockProblem("The program of this plugin", true);
  if (problem !== null) throw new AppError("conflict", problem);
  if (!/[\\/]/.test(command) && find(command) === null) throw new AppError("conflict", `The program “${command}” is not on this computer, and this plugin needs it. Install it, then try again.`);
  const tmp = mkdtempSync(join(realpathSync(tmpdir()), "z7-plugin-"));
  try {
    const at = cwd ?? tmp;
    // Windows: what it needs to start at all, and PATH split on ";". Its programs find their home in USERPROFILE.
    const env = { ...windowsBasics(), ...(process.platform === "win32" ? { USERPROFILE: tmp, TEMP: tmp, TMP: tmp } : {}), ...values, LANG: "en_US.UTF-8", USER: process.env.USER ?? "user", HOME: tmp, TMPDIR: tmp, PLUGIN: plugin, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PROJECT_DIR: at, PATH: searchPath().join(delimiter) };
    const fence = { ...reachOf(at, { mayChange: changes, tmp, reads: [plugin] }), offline: !internet };
    const [program, words] = locked(command, args, { env, cwd: at, fence, ...(closed ? { closed: { ...closed, roots: [...new Set([at, ...closed.roots])] } } : {}) });
    const r = await exec(program, words, { cwd: at, env, input, timeoutMs: seconds * 1000, maxBytes: MOST_BYTES, apart: true, leavesNothing: true, ...(signal ? { signal } : {}) });
    return { how: signal?.aborted ? "stopped" : r.timedOut ? "late" : r.code === 0 ? "done" : "failed", code: r.code, out: r.stdout, err: r.stderr };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
