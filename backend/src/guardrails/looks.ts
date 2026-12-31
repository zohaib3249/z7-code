import type { Command } from "./shell.ts";

// The one list of commands that only read, for guardrails about files and for chats and agents that change nothing. It
// says what is known to read; whatever isn't on it may write to each file it names.

export const has = (args: readonly string[], ...options: RegExp[]) => args.some((a) => options.some((o) => o.test(a)));

/** The same, and it writes nowhere with `>` either. */
export const onlyLooks = (c: Command): boolean => c.writes.every((w) => w === "/dev/null") && looks(c);

const PLAIN = new Set(
  "ls cat head tail wc grep egrep fgrep pwd cd echo printf true false test [ [[ : which type whereis stat du df diff cmp comm cut tr nl basename dirname realpath readlink column fold rev tac od hexdump strings md5 md5sum shasum sha1sum sha256sum jq uname whoami id sleep seq expr sw_vers nproc mdfind".split(" "),
);
/** What gets names from a pipe that we can't see: only programs that read whatever they are given. */
export const FED = new Set("cat head tail wc grep egrep fgrep ls echo printf basename dirname stat du realpath readlink md5 md5sum shasum sha256sum true".split(" "));
/** What `xargs` starts with names from a pipe, unless that reads whatever it is given. Null = nothing. */
export const fedByXargs = (text: string): string | null => {
  for (const [, fed = ""] of text.matchAll(/\bxargs\b(?:\s+-\S+(?:\s+(?:\d+|\{\}))?)*\s+([^\s;|&)]+)/g)) if (!FED.has(fed)) return fed;
  return null;
};
/** `node --version` */
const TOOLING = new Set("node npm pnpm yarn bun deno python python3 pip pip3 ruby go rustc cargo java javac mvn gradle docker git gh tsc make cmake gcc clang swift php composer terraform kubectl aws".split(" "));

/** This command changes no file and starts nothing else. Where it writes with `>` is not looked at. */
export function looks({ words: [name = "", ...args] }: Command): boolean {
  if (/^(command|env)$/.test(name)) return name === "command" && /^-[vV]$/.test(args[0] ?? "");
  if (PLAIN.has(name)) return true;
  if (args.length === 1 && /^(--version|-v|-V|version)$/.test(args[0]!) && TOOLING.has(name)) return true;
  switch (name) {
    case "rg":
    case "ag":
      return !has(args, /^--pre/, /^--hostname-bin/, /^--pager/);
    case "tree":
      return !has(args, /^-[a-zA-Z]*o/, /^--output/, /^-R$/);
    case "file":
      return !has(args, /^-[a-zA-Z]*C/, /^--compile/);
    case "sort":
      return !has(args, /^-[a-zA-Z]*o/, /^--o/, /^--compress/, /^-T/, /^--temp/);
    case "uniq":
      // The second name is written to.
      return args.filter((a) => !a.startsWith("-")).length <= 1;
    case "date":
      return args.every((a) => /^(\+.*|-u|-R|-I\w*|--(utc|iso-8601.*|rfc.*))$/.test(a));
    case "hostname":
      return args.length === 0;
    case "lsof":
    case "pgrep":
      return true;
    case "ps":
      // `ps auxe` and `ps -E` also show what each program was started with, passwords too.
      return !args.some((a, i) => (a.startsWith("-") ? /^-[a-zA-Z]*E/.test(a) : /^[a-zA-Z]*e[a-zA-Z]*$/.test(a) && !/^-[a-zA-Z]*[oOpuUtCgG]$/.test(args[i - 1] ?? "")));
    case "xxd":
      // The second name is written to.
      return !has(args, /^-[a-z]*r/) && args.filter((a, i) => !a.startsWith("-") && !/^-(l|c|g|s|o|len|cols|seek)$/.test(args[i - 1] ?? "")).length <= 1;
    case "bat":
      return args[0] !== "cache" && !has(args, /^--pag/, /^--gen/, /^--diag/);
    case "yq":
      return !has(args, /^-[a-zA-Z]*[is]/, /^--(in|split)/);
    case "unzip":
      return /^-(l|v|t|p|Z1?)$/.test(args[0] ?? "") && !has(args.slice(1), /^-/);
    case "tar":
      return /^-?[zjJv]*t[zjJvf]*$/.test(args[0] ?? "") && !has(args.slice(1), /^-(?!f$)/);
    case "docker":
      return /^(ps|images|logs|port|top|stats|version|info)$/.test(args[0] ?? "") || (args[0] === "container" && args[1] === "ls") || (args[0] === "compose" && /^(ps|logs|ls|images|top)$/.test(args[1] ?? ""));
    case "npm":
    case "pnpm":
      return /^(ls|list|ll|why|explain|outdated|view|info)$/.test(args[0] ?? "");
    case "pip":
    case "pip3":
      return /^(list|show|freeze)$/.test(args[0] ?? "") && !has(args, /^--log/);
    case "sed":
      return seds(args);
    case "awk":
    case "gawk":
      return awks(args);
    case "less":
    case "more":
      return args.every((a) => /^[^-+]|^-[NSRFXeEinrs]+$/.test(a));
    case "find":
      return !has(args, /^-delete$/, /^-fprint/, /^-fls$/) && args.every((a, i) => !/^-(exec|execdir|ok|okdir)$/.test(a) || looks({ words: args.slice(i + 1, [...args.keys()].find((n) => n > i && /^(;|\\;|\+)$/.test(args[n]!))), writes: [], reads: [] }));
    case "fd":
      return !has(args, /^-[a-zA-Z]*[xX]/, /^--exec/);
    case "git":
      return gits(args);
    case "gh":
      return ghs(args);
    default:
      return false;
  }
}

/** `sed -n '10,40p' file`, and s/a/b/ that only prints. */
function seds(args: readonly string[]): boolean {
  const scripts: string[] = [];
  let given = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (/^-[nEru]+$/.test(a) || a === "--quiet" || a === "--silent" || a === "--regexp-extended") continue;
    if (a === "-e") {
      scripts.push(args[++i] ?? "?");
      given = true;
    } else if (a.startsWith("-") && a !== "-") return false;
    else if (!given) {
      scripts.push(a);
      given = true;
    }
  }
  const place = String.raw`(?:\d+|\$|/(?:[^/\\]|\\.)*/)`;
  const step = String.raw`(?:${place}(?:,\+?${place})?)?\s*!?\s*(?:[pdq=]|s(?<by>[/|#,])(?:(?!\k<by>)[^\\\n]|\\.)*\k<by>(?:(?!\k<by>)[^\\\n]|\\.)*\k<by>[gpiI\d]*)`;
  return scripts.length > 0 && scripts.every((s) => s.split(/[;\n]/).every((part) => part.trim() === "" || new RegExp(`^${step}$`).test(part.trim())));
}

function awks(args: readonly string[]): boolean {
  const at = awkProgram(args);
  return at !== null && args[at] !== undefined && awkReads(args[at]!);
}
/** Where the program stands. Null = there is an option that could be anything, like `-f` or `-i`. */
function awkProgram(args: readonly string[]): number | null {
  let i = 0;
  while (args[i]?.startsWith("-")) {
    if (args[i] === "-F" || args[i] === "-v") i += 2;
    else if (/^-F./.test(args[i]!)) i += 1;
    else return null;
  }
  return i;
}

/**
 * The program writes to no file and starts nothing. `>` is only fine as "greater than": behind it a `=`, or in a place
 * where awk can't take it for a file. Whatever isn't sure (a `/` that may begin a pattern or divide) counts as no.
 */
function awkReads(program: string): boolean {
  if (/[@`]|\b(system|getline|ARGV|ARGC|ENVIRON|PROCINFO|SYMTAB|FUNCTAB)\b/.test(program)) return false;
  let [round, curly] = [0, 0];
  /** What stood before: `start` = a pattern may begin here, `value` = a `/` divides, null = can't be said. */
  let before: "start" | "value" | null = "start";
  for (let i = 0; i < program.length; i++) {
    const ch = program[i]!;
    if (ch === "\n") before = "start";
    else if (/\s/.test(ch)) continue;
    else if (ch === "#") {
      while (i + 1 < program.length && program[i + 1] !== "\n") i += 1;
    } else if (ch === '"') {
      for (i += 1; program[i] !== '"'; i += program[i] === "\\" ? 2 : 1) if (i >= program.length || program[i] === "\n") return false;
      before = "value";
    } else if (ch === "/") {
      if (before === null) return false;
      if (before === "value") {
        before = null;
        continue;
      }
      const from = i + 1;
      for (i = from; program[i] !== "/"; i += program[i] === "\\" ? 2 : 1) if (i >= program.length || program[i] === "\n") return false;
      const body = program.slice(from, i);
      // `[/]`: not every awk ends the pattern at the same place.
      if (body.lastIndexOf("[") > body.lastIndexOf("]")) return false;
      before = "value";
    } else if (ch === "|" || ch === "&") {
      if (program[i + 1] !== ch) return false;
      i += 1;
      before = "start";
    } else if (ch === ">") {
      if (program[i + 1] === "=") i += 1;
      else if (program[i + 1] === ">" || (curly > 0 && round === 0)) return false;
      before = null;
    } else if ("({,;!~".includes(ch)) {
      if (ch === "(") round += 1;
      if (ch === "{") {
        curly += 1;
        round = 0;
      }
      before = "start";
    } else if (ch === ")" || ch === "]") {
      if (ch === ")") round = Math.max(0, round - 1);
      before = ch === ")" ? null : "value";
    } else if (ch === "}") {
      curly = Math.max(0, curly - 1);
      before = "start";
    } else if (/[A-Za-z_]/.test(ch)) {
      const word = /^\w+/.exec(program.slice(i))![0];
      i += word.length - 1;
      before = /^(print|printf|return|in|case|do|else|length|exit|next|BEGIN|END)$/.test(word) ? null : "value";
    } else if (/[\d.]/.test(ch)) before = "value";
    else if (/[$+*%^=<?:[-]/.test(ch)) before = null;
    else return false;
  }
  return round === 0 && curly === 0;
}

/** What it is asked to look for is no file, also when it begins with a `/`. */
export function withoutPattern(c: Command): Command {
  const [name = "", ...args] = c.words;
  const without = (at: number) => (at < 0 || at >= args.length ? c : { ...c, words: [name, ...args.filter((_, i) => i !== at)] });
  if (name === "awk" || name === "gawk") return without(awkProgram(args) ?? -1);
  if (!/^(sed|e?grep|fgrep|rg)$/.test(name) || args.some((a) => /^-[a-zA-Z]*[ef]|^--[refp]/.test(a))) return c;
  return without(args.findIndex((a) => !a.startsWith("-")));
}

const GIT_READS = new Set("status log diff show blame grep ls-files ls-tree rev-parse rev-list describe shortlog cat-file merge-base name-rev for-each-ref diff-tree show-ref count-objects check-ignore whatchanged show-branch cherry range-diff".split(" "));
/** Options of git that write a file or start a program. Git also takes the start of a name: `--outp=x` is `--output=x`. */
const GIT_OPENS = ["--output", "--ext-diff", "--textconv", "--filters", "--open-files-in-pager", "--upload-pack", "--exec"];
const writesOrRuns = (word: string): boolean => {
  const name = word.replace(/=.*$/s, "");
  return name.length > 3 && GIT_OPENS.some((o) => o.startsWith(name) || name.startsWith(o));
};
function gits(args: readonly string[]): boolean {
  let i = 0;
  while (args[i]?.startsWith("-")) {
    if (args[i] === "-C") i += 2;
    else if (args[i] === "--no-pager" || args[i] === "-P") i += 1;
    else return false; // `-c` can start any program
  }
  const [what = "", ...rest] = args.slice(i);
  if (has(rest, /^-O/) || rest.some(writesOrRuns)) return false;
  const only = (...allowed: RegExp[]) => rest.every((a) => allowed.some((r) => r.test(a)));
  if (GIT_READS.has(what)) return true;
  // Only the branches as they are on GitHub get newer: no `a:b`, no other address, nothing taken away.
  if (what === "fetch") {
    const names = rest.filter((a) => !a.startsWith("-"));
    return only(/^(-q|--quiet|-v|--verbose|--no-tags|--progress|--no-progress)$/, /^[A-Za-z0-9_][\w./-]*$/) && (names.length === 0 || /^(origin|upstream)$/.test(names[0]!)) && !names.includes("tag");
  }
  if (what === "ls-remote") return only(/^(-q|--quiet|-h|--heads|--branches|-t|--tags|--refs|--symref)$/, /^[A-Za-z0-9_][\w./*-]*$/) && /^(origin|upstream)$/.test(rest.find((a) => !a.startsWith("-")) ?? "origin");
  switch (what) {
    case "submodule":
      return rest.length === 0 || (rest[0] === "status" && !has(rest.slice(1), /^-/));
    case "branch":
      return only(/^-(a|r|v|vv|av|avv|rv|ra|ar)$/, /^--(list|all|remotes|show-current|verbose|no-color|sort=.*|format=.*)$/) || (/^--(list|contains|no-contains|merged|no-merged|points-at)(=|$)/.test(rest.find((a) => !/^-(a|r)$/.test(a)) ?? "") && only(/^[^-]/, /^-(a|r)$/, /^--(list|contains|no-contains|merged|no-merged|points-at|sort|format)(=.*)?$/));
    case "tag":
      return rest.length === 0 || (/^(-l|--list|-n\d*|--contains|--points-at|--merged)$/.test(rest[0]!) && only(/^[^-]/, /^(-l|-n\d*)$/, /^--(list|contains|points-at|merged|sort|format)(=.*)?$/));
    case "remote":
      return rest.length === 0 || only(/^(-v|--verbose)$/) || (rest[0] === "get-url" && rest.length <= 3);
    case "config":
      return /^(--get|--get-all|--list|-l|get|list)$/.test(rest[0] ?? "") && !has(rest, /^--(edit|unset|add|replace)/, /^-e$/);
    case "stash":
      return rest[0] === "list" || rest[0] === "show";
    case "worktree":
      return rest[0] === "list";
    case "reflog":
      return rest.length === 0 || rest[0] === "show" || rest[0]!.startsWith("-");
    default:
      return false;
  }
}

const GH_READS: Record<string, RegExp> = { pr: /^(view|list|diff|checks|status)$/, issue: /^(view|list|status)$/, repo: /^(view|list)$/, run: /^(view|list)$/, release: /^(view|list)$/, workflow: /^(view|list)$/, label: /^list$/, search: /^(repos|issues|prs|commits|code)$/ };
/** `gh api` only asks as long as nothing is given to it: a field alone makes it a change. */
const ghAsks = (args: readonly string[]) => /^[\w/]/.test(args[0] ?? "") && args[0] !== "graphql" && args.every((a, i) => i === 0 || /^(--paginate|--slurp|-i|--include)$/.test(a) || /^(-q|--jq|-t|--template)$/.test(a) || /^(-q|--jq|-t|--template)$/.test(args[i - 1]!) || /^--(jq|template)=/.test(a));
const ghs = ([what = "", how = "", ...rest]: readonly string[]) => what === "api" ? ghAsks([how, ...rest]) : Object.hasOwn(GH_READS, what) && GH_READS[what]!.test(how) && !has(rest, /^-w$/, /^--web/);
