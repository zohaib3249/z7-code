import { dirname, resolve } from "node:path";
import { pathOf } from "../guardrails/rules.ts";
import { readCommandLine } from "../guardrails/shell.ts";

/** Commands whose first words say what kind of thing they do. All others only count as the same when they are the same. */
const SAME_BY: Record<string, readonly string[]> = {
  npm: ["install", "i", "ci", "add", "remove", "uninstall", "update", "test", "run *"],
  pnpm: ["install", "i", "add", "remove", "update", "test", "run *"],
  yarn: ["install", "add", "remove", "upgrade", "test", "run *"],
  bun: ["install", "add", "remove", "update", "test", "run *"],
  git: ["add", "commit", "fetch", "pull", "merge", "rebase", "switch", "stash", "restore", "tag", "push"],
  cargo: ["build", "check", "test", "add", "clippy", "fmt"],
  go: ["build", "test", "get", "vet", "fmt"],
  pip: ["install", "uninstall"],
  pip3: ["install", "uninstall"],
  uv: ["add", "remove", "sync"],
  brew: ["install", "upgrade"],
  gh: ["pr view", "pr list", "pr checks", "issue view", "issue list", "run view"],
};

export interface Kind {
  key: string;
  /** For the user: "commands that start with `pnpm add`". */
  words: string;
}

/** The kind of action "Always in this chat" is about: as narrow as it can be and still be of use. */
export function kindOf(tool: string, input: Record<string, unknown>, cwd: string): Kind {
  const exact = (words: string): Kind => ({ key: `${tool} ${JSON.stringify(input, Object.keys(input).sort())}`, words });
  if (typeof input.command === "string") {
    const start = commonStart(input.command);
    const { description: _, ...rest } = input;
    if (start && Object.keys(rest).every((k) => k === "command" || k === "timeout")) return { key: `${tool} ${start} …`, words: `commands that start with \`${start}\`` };
    return { key: `${tool} ${JSON.stringify(rest, Object.keys(rest).sort())}`, words: "exactly this command" };
  }
  const file = [input.file_path, input.notebook_path, input.path].find((p): p is string => typeof p === "string" && p !== "");
  switch (tool) {
    case "Edit":
    case "Write":
    case "MultiEdit":
    case "NotebookEdit":
      return file === undefined ? exact("exactly this change") : { key: `change ${pathOf(file, cwd)}`, words: "changes to this file" };
    case "Read":
      return file === undefined ? exact("exactly this") : { key: `read ${dirname(pathOf(file, cwd))}`, words: "reading files in this folder" };
    case "Grep":
    case "Glob":
      return { key: `search ${file === undefined ? resolve(cwd) : pathOf(file, cwd)}`, words: "searching in this folder" };
    case "WebSearch":
      return { key: tool, words: "searching the web" };
    case "WebFetch": {
      const url = URL.parse(String(input.url));
      return url && /^https?:$/.test(url.protocol) ? { key: `${tool} ${url.host}`, words: `opening pages of ${url.host}` } : exact("exactly this page");
    }
    // What it does stands in what it is given, so a yes is never for more than this one.
    case "mcp__user__servers":
      return exact("exactly this");
    case "mcp__user__get_repo":
      return { key: `${tool} ${String(input.repo).trim().toLowerCase()}`, words: `reading ${String(input.repo).trim()} from GitHub` };
    case "mcp__user__add_folder":
      return { key: `${tool} ${[input.folder, input.branch ?? ""].map((v) => String(v).trim().toLowerCase()).join(" ")}`, words: `working in ${String(input.folder).trim()}${input.branch ? ` on the branch ${String(input.branch).trim()}` : ""}` };
    case "Agent":
    case "Task":
      return { key: "Agent beside others", words: "agents that start while others still work" };
    default:
      return tool.startsWith("mcp__") ? { key: tool, words: "using this tool" } : exact("exactly this");
  }
}

/** Null = it could do something else besides, or its first words say too little. */
function commonStart(command: string): string | null {
  if (/[\n$`<>]/.test(command)) return null;
  const { commands } = readCommandLine(command);
  const [only, ...more] = commands;
  if (!only || more.length > 0 || only.writes.length + only.reads.length > 0) return null;
  const [program, ...args] = only.words;
  if (!program || !command.trimStart().startsWith(`${program} `)) return null;
  for (const start of SAME_BY[program] ?? []) {
    const wanted = start.split(" ");
    if (args.length < wanted.length) continue;
    if (wanted.every((w, i) => (w === "*" ? /^[\w:.-]+$/.test(args[i]!) && !args[i]!.startsWith("-") : args[i] === w))) return [program, ...args.slice(0, wanted.length)].join(" ");
  }
  return null;
}
