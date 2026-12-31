import { tmpdir } from "node:os";
import { sep } from "node:path";
import { FED, fedByXargs, has, looks, withoutPattern } from "../guardrails/looks.ts";
import { pathOf } from "../guardrails/rules.ts";
import { readCommandLine, unquoted, type Command } from "../guardrails/shell.ts";
import { realPath } from "../lib/realPath.ts";

// Brainstorm, Detail and Investigate only look. This is a list of what may run, not of what may not: whatever isn't known to only
// read is refused, for Claude and for its helpers. The texts are read by Claude and shown under the refused step.

const SWITCH = "If it is needed and you have suggest_switch, suggest Auto with it: the user then only presses a button. Else say what you would do.";
const NO_CHANGES = `Blocked: this chat only looks and changes nothing. ${SWITCH}`;
const NO_COMMAND = (what: string) => `Blocked: this chat changes nothing, and \`${what}\` could. Use commands that only read (ls, cat, grep, find, git log, git diff, …) without scripts, or the Read and Grep tools. ${SWITCH}`;

const TOOLS = new Set([
  ...["Read", "Grep", "Glob", "LSP", "NotebookRead", "WebFetch", "WebSearch", "ListMcpResourcesTool", "ReadMcpResourceTool", "ReadMcpResourceDirTool"],
  // Helpers are checked at each of their own calls.
  ...["Agent", "Task", "SendMessage", "Skill", "ToolSearch", "AskUserQuestion", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskOutput", "SubagentHandback"],
]);
/** Tool servers of the app itself: they only read, ask the user, or make something that is kept in the app and not in the repo. */
const OWN_SERVERS = /^mcp__(user|jira|Artifacts)__/;

/** Like WebFetch: a page or an answer of an address, only shown. */
const ASKS: Fine = { command: (c) => onlyGets(c, "/"), file: () => false };

/** Null = it only reads. `ask` = nobody but the user can know. */
export function readOnly(tool: string, input: Record<string, unknown>): { decision: "block" | "ask"; reason: string } | null {
  if (tool === "Bash") {
    const refused = typeof input.command === "string" ? refusedCommand(input.command, ASKS) : "this";
    return refused === null ? null : { decision: "block", reason: NO_COMMAND(refused) };
  }
  if (TOOLS.has(tool) || OWN_SERVERS.test(tool)) return null;
  if (tool.startsWith("mcp__")) return { decision: "ask", reason: "This chat changes nothing, and this tool of yours might. It needs your OK." };
  return { decision: "block", reason: NO_CHANGES };
}

/** What a command line does to files, for an agent that may not change them. `unsure` = nobody can tell from the line. */
export function fileChange(text: string, cwd: string): { does: "looks" | "unsure" } | { does: "changes"; what: string } {
  const { commands } = readCommandLine(text);
  const fine: Fine = { command: (c) => onlyTemp(c, cwd, text) || onlyGets(c, cwd), file: (path) => isTemp(path, cwd) };
  const change = commands.find((c) => c.writes.some((w) => !isDevice(w) && !fine.file(w)) || (!looks(c) && !fine.command(c) && changes(c)));
  if (change) return { does: "changes", what: change.writes.length > 0 && looks({ ...change, writes: [] }) ? `> ${change.writes[0]}` : change.words.slice(0, 2).join(" ") };
  return { does: refusedCommand(text, fine) === null ? "looks" : "unsure" };
}

/** What else is let through, besides what only reads. */
interface Fine {
  command(c: Command): boolean;
  file(path: string): boolean;
}
const isDevice = (path: string) => /^\/dev\/(null|stdout|stderr)$/.test(path);

/** The part of a command line that might change something. Null = all of it only reads. */
export function refusedCommand(text: string, fine?: Fine): string | null {
  const { commands, hidden, nested } = readCommandLine(text);
  // `PATH=. ls` starts another `ls`.
  const bare = nested ? text : unquoted(text);
  const set = (nested ? /(?:^|[\n;|&({`'"])\s*([A-Za-z_]\w*\+?=)/ : /(?:^|[\n;|&({`])\s*([A-Za-z_]\w*\+?=)/).exec(bare);
  if (set) return `${set[1]}…`;
  if (/\benv\b[^|;&\n]*?[A-Za-z_]\w*=/.test(text)) return "env";
  // Not `./ls`: only programs of the computer, by their name.
  const own = /(?:^|[\s;|&({`"'])((?!\/(?:usr\/|opt\/homebrew\/)?(?:local\/)?s?bin\/)[^\s;|&"'`]*\/[^\s;|&"'`]+)\s+(?:--version|-v)\b/.exec(text);
  if (own) return own[1]!;
  if (hidden) return commands.find((c) => !looks(c))?.words[0] ?? "a script";
  const fed = fedByXargs(text);
  if (fed !== null) return `xargs ${fed}`;
  if (/\b(parallel|watch)\b/.test(bare)) return /\b(parallel|watch)\b/.exec(bare)![1]!;
  // `for f in a b`: the names could also be options, so then only programs that read whatever they are given.
  const loops = commands.filter(isLoop);
  const plain = loops.every((c) => c.words.slice(3).every((w) => /^[^-$*?[{~\s][^$\s]*$/.test(w)));
  for (const c of commands) {
    const to = c.writes.find((w) => !isDevice(w) && !fine?.file(w));
    if (to !== undefined) return `> ${to}`;
    if (isLoop(c)) continue;
    // A name of the loop could be a whole program for these.
    if (loops.length > 0 && /^(g?awk|sed)$/.test(c.words[0]!)) {
      const files = withoutPattern(c).words;
      const program = files.length < c.words.length ? c.words.filter((w, i) => w !== files[i]).slice(0, 1) : c.words;
      if (loops.some((l) => program.some((w) => w.includes(`$${l.words[1]}`) || w.includes(`\${${l.words[1]}`)))) return c.words[0]!;
    }
    if (loops.length > 0 && !plain && c.words.some((w) => w.includes("$")) && !FED.has(c.words[0]!)) return c.words.slice(0, 2).join(" ");
    if (!looks(c) && !fine?.command(c)) return c.words.slice(0, 2).join(" ");
  }
  return null;
}

const isLoop = (c: Command) => c.words[0] === "for" && c.words[2] === "in";

// ---------- what clearly changes files ----------

const CHANGERS = new Set("rm rmdir mv cp ln touch mkdir tee truncate dd install rsync chmod chown chgrp patch trash shred unlink mktemp ditto".split(" "));
const GIT_CHANGES = new Set("add commit rm mv checkout switch restore reset revert merge rebase cherry-pick stash tag branch push pull clean apply am init clone worktree remote config notes submodule format-patch update-index update-ref filter-branch sparse-checkout".split(" "));
const INSTALLERS = new Set("npm pnpm yarn bun pip pip3 brew uv poetry cargo gem".split(" "));
const INSTALLS = new Set("install i ci add remove uninstall rm update upgrade up link sync init".split(" "));
/** Options of curl that stand alone, and ones with a value, that only read. */
const CURL_ALONE = /^(-[sSfLkgiINvn46]+|--(silent|show-error|fail|fail-with-body|location|insecure|globoff|include|head|no-buffer|verbose|compressed|ipv4|ipv6))$/;
const CURL_WITH = /^(-[sSfLkgiv]*[HmAeu]|--(header|max-time|connect-timeout|user-agent|referer|user|retry|retry-delay))$/;

/** Everybody can see from the line that it changes files. */
function changes({ words: [name = "", ...args] }: Command): boolean {
  if (CHANGERS.has(name)) return true;
  if (name === "git") {
    let i = 0;
    while (args[i]?.startsWith("-")) i += args[i] === "-C" || args[i] === "-c" ? 2 : 1;
    return GIT_CHANGES.has(args[i] ?? "");
  }
  if (INSTALLERS.has(name)) return INSTALLS.has(args.find((a) => !a.startsWith("-")) ?? "");
  if (name === "sed" || name === "perl" || name === "ruby") return has(args, /^-[a-z]*i/, /^--in-place/);
  if (name === "find") return has(args, /^-delete$/, /^-fprint/, /^-fls$/);
  if (name === "sort") return has(args, /^-[a-zA-Z]*o/, /^--o/);
  if (name === "curl") return has(args, /^-[sSfLkgiv]*[oO]/, /^--(output|remote-name)/);
  if (name === "wget") return !has(args, /^-[a-zA-Z]*O-?$/, /^--(spider|output-document=-|version|help)$/);
  return has(args, /^--(write|fix|in-place)$/);
}

/** It asks an address for something and shows it. */
function onlyGets({ words: [name, ...args] }: Command, cwd: string): boolean {
  if (name !== "curl") return false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("-") || CURL_ALONE.test(a)) continue;
    const value = args[++i] ?? "";
    if (CURL_WITH.test(a) || (/^(-X|--request)$/.test(a) && /^(GET|HEAD)$/.test(value)) || (/^(-[sSfLkgiv]*w|--write-out)$/.test(a) && !/%output|^@/.test(value)) || (/^(-[sSfLkgiv]*o|--output)$/.test(a) && (isDevice(value) || isTemp(value, cwd)))) continue;
    return false;
  }
  return true;
}

/** `mkdir /tmp/x`: notes for itself, nothing of the user's. */
function onlyTemp({ words: [name = "", ...args] }: Command, cwd: string, text: string): boolean {
  if (!CHANGERS.has(name) || /\b(xargs|parallel)\b/.test(text)) return false;
  const files = args.filter((a) => !a.startsWith("-"));
  return (files.length > 0 || name === "mktemp") && !args.some((a) => a.startsWith("-") && /[/=]/.test(a)) && files.every((f) => isTemp(f, cwd));
}

function isTemp(given: string, cwd: string): boolean {
  if (/[$`{]/.test(given)) return false;
  const inside = (path: string, folder: string) => path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
  const path = realPath(pathOf(given, cwd));
  return [tmpdir(), "/tmp"].some((f) => inside(path, realPath(f))) && !inside(path, realPath(cwd)) && path !== realPath(cwd);
}
