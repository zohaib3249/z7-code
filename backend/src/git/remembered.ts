import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExecResult } from "../lib/exec.ts";

// Pages and agents ask git the same things about the same commits again and again, and each time a program is started. What
// only depends on the commits and on where the branches stand is asked once, until a branch, a tag or HEAD is somewhere else.

const MOST = 3000;
const LONGEST = 256 * 1024;
/** Files that were written this short before may be written again without another mark. */
const FRESH_MS = 50;
const answers = new Map<string, { stamp: string; result: ExecResult }>();
const going = new Map<string, Promise<ExecResult>>();

const HASH = /\b[0-9a-f]{40,64}\b/;
/**
 * Looks at files or the index too, but starts no filter, diff program or other program by itself, whatever the repo's
 * settings say. Hooks and missing commits are left out by how it is run, see `git`. `status`, `add`, `diff` and
 * `write-tree` are not here: they may start a filter the repo names, the last one for a file changed just now.
 */
export function startsNothing([what = "", ...args]: readonly string[]): boolean {
  switch (what) {
    case "for-each-ref":
      return !args.some((a) => a.includes("signature") || a.startsWith("--stdin"));
    case "ls-files":
      return !args.some((a) => a.startsWith("--recurse") || a === "-m" || a === "--modified" || a === "--eol");
    case "worktree":
      return args[0] === "list";
    case "check-ignore":
      return true;
    case "diff-tree":
      return args.includes("--no-ext-diff") && args.includes("--no-textconv");
    default:
      return false;
  }
}
/** The answer is only read, so one is enough for all who ask before it is begun. */
export const isLook = ([what = "", ...args]: readonly string[]): boolean => what === "status" || what === "for-each-ref" || what === "ls-files" || (what === "worktree" && args[0] === "list") || (what === "diff" && args.includes("--name-only"));

/** Only asks about commits and names: reads no file of the folder, no index, and starts no hook, filter or other program. */
export function onlyRefs([what = "", ...args]: readonly string[]): boolean {
  switch (what) {
    case "rev-parse":
      return args.includes("--verify") || (args.length === 1 && args[0] === "HEAD");
    case "rev-list":
      // The app's own marks and what is put aside are branches for it too.
      return !args.includes("--all");
    case "merge-base":
      return true;
    case "symbolic-ref":
      return args.filter((a) => !a.startsWith("-")).length === 1 && args.every((a) => !a.startsWith("-") || a === "--quiet" || a === "-q" || a === "--short");
    case "cat-file":
      return args[0] === "-e" && /\^\{commit\}$/.test(args[1] ?? "");
    case "log":
      return /^--format=(%s|%an|%H)$/.test(args[0] ?? "") && args.slice(1).every((a) => a === "--" || a === "--not" || a.startsWith("--remotes=") || !a.startsWith("-"));
    default:
      return false;
  }
}

/** The same answer as `ask` gives, from before when nothing it depends on is another one since. */
export function remembered(folder: string, args: readonly string[], ask: () => Promise<ExecResult>): Promise<ExecResult> {
  const now = refsStamp(folder);
  if (now === null) return ask();
  const key = `${folder}\n${args.join("\0")}`;
  const known = answers.get(key);
  if (known?.stamp === now.stamp) return Promise.resolve({ ...known.result });
  const same = `${key}\n${now.stamp}`;
  const onWay = going.get(same);
  if (onWay) return onWay.then((r) => ({ ...r }));
  const asked = Date.now();
  const mine = ask()
    .then((result) => {
      // A commit that is not here yet can come without any branch moving.
      const holds = result.code === 0 || (result.code === 1 && (args[0] === "merge-base" || !HASH.test(args.join(" "))));
      if (holds && result.stdout.length < LONGEST && asked - now.newest > FRESH_MS && refsStamp(folder)?.stamp === now.stamp) {
        answers.delete(key);
        answers.set(key, { stamp: now.stamp, result });
        if (answers.size > MOST) answers.delete(answers.keys().next().value!);
      }
      return result;
    })
    .finally(() => going.delete(same));
  going.set(same, mine);
  return mine.then((r) => ({ ...r }));
}

/** Where HEAD, the branches and the tags stand, by the marks of their files: git puts a new file in place for each change. Null = it can't be told. */
function refsStamp(folder: string): { stamp: string; newest: number } | null {
  try {
    const dot = join(folder, ".git");
    const own = statSync(dot).isDirectory() ? dot : resolve(folder, readFileSync(dot, "utf8").replace(/^gitdir:\s*/, "").trim());
    const head = readFileSync(join(own, "HEAD"), "utf8");
    // A newer kind of repo keeps its branches elsewhere.
    if (head.includes(".invalid")) return null;
    const common = statSync(join(own, "commondir"), { throwIfNoEntry: false }) ? resolve(own, readFileSync(join(own, "commondir"), "utf8").trim()) : own;
    const marks: string[] = [head];
    let newest = 0;
    const mark = (path: string) => {
      const s = statSync(path, { throwIfNoEntry: false });
      marks.push(s ? `${s.mtimeMs}:${s.ino}:${s.size}` : "-");
      if (s) newest = Math.max(newest, s.mtimeMs);
      return s !== undefined;
    };
    for (const file of [join(own, "HEAD"), join(common, "packed-refs"), join(common, "config"), join(common, "shallow")]) mark(file);
    const look = (at: string): void => {
      if (!mark(at)) return;
      for (const e of readdirSync(at, { withFileTypes: true })) if (e.isDirectory()) look(join(at, e.name));
    };
    for (const kind of ["heads", "remotes", "tags"]) look(join(common, "refs", kind));
    return { stamp: marks.join(" "), newest };
  } catch {
    return null;
  }
}
