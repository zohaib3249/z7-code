import { readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { exec, type ExecOptions, type ExecResult } from "../lib/exec.ts";
import { lockedGit } from "../lib/lock.ts";
import { InLine } from "../lib/inLine.ts";
import { onlyRefs, remembered } from "./remembered.ts";

/** More at once are not faster: they only hold up the whole computer. */
const line = new InLine(6);
/** These wait for the network or for a lot of files, so nobody stands behind them. */
const LONG = new Set(["fetch", "push", "clone", "ls-remote", "pull", "submodule"]);

/**
 * Git without questions: it must never wait for a password nobody can type. A repo's own settings can name
 * programs for git to start (a file watcher); looking at a repo must not start them.
 * What can't be ruled out (its hooks, its filters) runs closed off like everything of an agent.
 */
export function git(cwd: string, args: readonly string[], options: Omit<ExecOptions, "cwd"> = {}): Promise<ExecResult> {
  const env = { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
  if (options.env === undefined && options.input === undefined && options.signal === undefined && options.encoding === undefined && onlyRefs(args)) {
    // It starts nothing else, also not to get a commit that is missing, so it needs no lock around it.
    const alone = { ...env, GIT_NO_LAZY_FETCH: "1" };
    return remembered(cwd, args, () => line.run(() => exec(program(), ["-c", "core.fsmonitor=false", "-c", "log.showSignature=false", ...args], { ...options, cwd, env: alone })));
  }
  const run = () => {
    const [command, all] = lockedGit(["-c", "core.fsmonitor=false", ...args], env, program());
    return exec(command, all, { ...options, cwd, env });
  };
  return args.some((a) => LONG.has(a)) || options.timeoutMs === null ? run() : line.run(run);
}

/** On a Mac `git` is a small program that first looks for the real one, each time. */
let real: string | null = null;
export function program(): string {
  if (real !== null) return real;
  real = "git";
  const first = (process.env.PATH ?? "").split(":").find((d) => d !== "" && statSync(join(d, "git"), { throwIfNoEntry: false })?.isFile());
  if (process.platform === "darwin" && first === "/usr/bin" && process.env.DEVELOPER_DIR === undefined) {
    let tools = "/Library/Developer/CommandLineTools";
    try {
      tools = readlinkSync("/var/db/xcode_select_link");
    } catch {
      // Nobody picked another one.
    }
    const at = join(tools, "usr/bin/git");
    if (statSync(at, { throwIfNoEntry: false })?.isFile()) real = at;
  }
  return real;
}
