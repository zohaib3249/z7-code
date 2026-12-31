import { readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { execAway } from "../lib/away.ts";
import { exec, type ExecOptions, type ExecResult } from "../lib/exec.ts";
import { lockedGit, lockedLook } from "../lib/lock.ts";
import { InLine } from "../lib/inLine.ts";
import { gitDataOf } from "./inner.ts";
import { isLook, onlyRefs, remembered, startsNothing } from "./remembered.ts";

/** More at once are not faster: they only hold up the whole computer. */
const line = new InLine(6);
/** They change nothing but an index of ours, so they may be begun again. */
const ONLY_READS = new Set(["status", "diff", "diff-tree", "diff-index", "log", "show", "merge-tree", "for-each-ref", "ls-files", "ls-tree", "cat-file", "check-ignore", "write-tree", "blame", "rev-list", "rev-parse", "merge-base", "symbolic-ref", "worktree list"]);
function onlyReads(args: readonly string[], env: NodeJS.ProcessEnv | undefined): boolean {
  let at = 0;
  while (args[at] === "-c") at += 2;
  const what = args[at] ?? "";
  if (what === "add") return env?.GIT_INDEX_FILE !== undefined;
  if (what === "symbolic-ref") return onlyRefs(args.slice(at));
  return ONLY_READS.has(what === "worktree" ? `worktree ${args[at + 1]}` : what);
}
/** Beside everything else where that is possible: with many agents there are a hundred of these in a second. */
const start = (command: string, all: string[], args: readonly string[], options: ExecOptions): Promise<ExecResult> =>
  options.signal === undefined && options.onStderr === undefined && onlyReads(args, options.env) ? execAway(command, all, options) : exec(command, all, options);
const waiting = new Map<string, Promise<ExecResult>>();
/** One that stands in line is shared: nobody gets an answer that was begun before they asked. */
function shared(key: string, run: () => Promise<ExecResult>): Promise<ExecResult> {
  const known = waiting.get(key);
  if (known) return known;
  let begun = false;
  const mine = line.run(() => {
    begun = true;
    waiting.delete(key);
    return run();
  });
  // With nobody in line it has begun already, and there is nothing to share.
  if (!begun) waiting.set(key, mine);
  return mine;
}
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
    return remembered(cwd, args, () => line.run(() => start(program(), ["-c", "core.fsmonitor=false", "-c", "log.showSignature=false", ...args], args, { ...options, cwd, env: alone })));
  }
  const run = async () => {
    if (startsNothing(args)) {
      // The lock takes ten times as long as such a question, so it is only around what could start something.
      const r = await start(program(), ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], args, { ...options, cwd, env: { ...env, GIT_NO_LAZY_FETCH: "1" } });
      // A repo without all of its files here: git has to get some, and may start what the repo names for that.
      if (r.code === 0 || r.code === null || args[0] !== "diff-tree" || options.signal?.aborted) return r;
    }
    const look = onlyReads(args, options.env) ? lockedLook(["-c", "core.fsmonitor=false", ...args], program(), gitDataOf(cwd)) : null;
    if (look !== null) {
      const r = await start(look[0], look[1], args, { ...options, cwd, env });
      // A filter that writes elsewhere, or files that are not here: again behind the lock for everything else.
      if (r.code === null || !(r.code !== 0 && r.stderr !== "") && !/filter|not permitted|denied/i.test(r.stderr) || options.signal?.aborted) return r;
    }
    const [command, all] = lockedGit(["-c", "core.fsmonitor=false", ...args], env, program());
    return start(command, all, args, { ...options, cwd, env });
  };
  if (args.some((a) => LONG.has(a)) || options.timeoutMs === null) return run();
  if (!isLook(args) || options.input !== undefined || options.signal !== undefined || options.onStderr !== undefined) return line.run(run);
  return shared(JSON.stringify([cwd, args, options]), run);
}

/** On a Mac `git` is a small program that first looks for the real one, each time. */
let real: string | null = null;
export function program(): string {
  if (real !== null) return real;
  real = "git";
  const first = (process.env.PATH ?? "").split(":").find((d) => d !== "" && statSync(join(d, "git"), { throwIfNoEntry: false })?.isFile());
  if (process.platform === "darwin" && first !== undefined) real = join(first, "git");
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
