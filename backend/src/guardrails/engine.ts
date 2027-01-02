import { homedir } from "node:os";
import { DIRECT } from "../tools/direct.ts";
import { basename, isAbsolute, relative, sep } from "node:path";
import type { SessionAgent, ToolCall } from "../providers/types.ts";
import { agentRefusal, ALWAYS_FINE } from "../skills/forClaude.ts";
import { secretLine } from "../skills/files.ts";
import { CODE_MAP } from "../codemap/tool.ts";
import { PROBLEMS } from "../language/tool.ts";
import { MEMORY } from "../memory/tool.ts";
import { CHAT_NOTES } from "../workspace/chatNotes.ts";
import { ASK_USER, questionIn } from "../tools/askUser.ts";
import { guardToolUse } from "../tools/guards.ts";
import { onlyLooks } from "./looks.ts";
import { pathOf, pathsOf, type Action, type Rule } from "./rules.ts";
import { agentCommand } from "./agentCommand.ts";
import { readCommandLine } from "./shell.ts";
import type { Guardrail, GuardVerdict } from "./types.ts";

/** A guardrail with the check behind it. */
export interface Active extends Guardrail {
  matches(action: Action): boolean;
  closes?: Rule["closes"];
}

export interface GuardContext {
  /** From the most general to the most specific. The strictest answer counts, wherever it comes from. */
  guardrails: readonly Active[];
  /** The repo's own file can't be read. */
  broken: boolean;
  agent: SessionAgent | null;
  /** Main folders of the repo, and of the helper's own repo: where the paths of guardrails begin. */
  roots?: readonly string[];
  /** The address of the user's Jira. */
  jiraHost?: string | null;
  /** Branches besides main and master that are never pushed to, like a main branch with another name. */
  mainBranches: readonly string[];
  /** The user lets agents see passwords, or do everything. */
  free?: { secrets: boolean; all: boolean };
  /** The app's own data; `open` = the chat's folders. In `copies` lie those of all chats. */
  own: { folder: string; copies: string; open: readonly string[]; /** Where the scripts of the chat's repo lie: in the app's folder, but the agents' own. */ scripts?: readonly string[] };
}

export const active = (rule: Rule, rest: Pick<Guardrail, "id" | "level" | "scope" | "where">): Active => ({ ...rest, title: rule.title, note: rule.note, rule: rule.text, matches: rule.matches, ...(rule.closes ? { closes: rule.closes } : {}) });

const BUILT_IN = { scope: "builtin", where: "Built in", rule: null } as const;
/** Shown on the page; the checks are in `tools/guards.ts` and below. */
export const BUILT_IN_GUARDRAILS: readonly Guardrail[] = [
  { ...BUILT_IN, id: "secrets", level: "never", title: "Read or change secret files", note: ".env files, keys, passwords" },
  { ...BUILT_IN, id: "main", level: "never", title: "Push to main", note: "Push a branch and open a pull request" },
  { ...BUILT_IN, id: "own", level: "never", title: "Change its own guardrails or permissions", note: "Only you do that, on this page" },
  { ...BUILT_IN, id: "agents", level: "ask", title: "Change what an agent may do", note: "The files behind the Agents page" },
];

const OTHERS_FOLDER = "Blocked: this folder is not on the list of this chat, so nothing is changed in it. If the work needs it, put it there with add_folder first; if you are a helper that can't, say so in your answer.";
const OWN_FILES = "Blocked: only the user changes the guardrails, permissions and data of Z7 Code. Tell them what you would change.";
const GUARD_FILES = /\/\.code\/guardrails\.json$|\/\.claude\/settings[^/]*\.json$|\/\.mcp\.json$/i;
const AGENT_FILES = /\/\.code\/agents(\/|$)|\/\.claude\/agents(\/|$)/i;

const LOOKING_TOOLS = new Set(["Read", "Grep", "Glob", "LSP", "NotebookRead", CHAT_NOTES, MEMORY, CODE_MAP, PROBLEMS]);

/** The one place that decides, for real actions and for "Test an action". */
export function decide(call: ToolCall, ctx: GuardContext): GuardVerdict {
  const { tool, input, cwd } = call;
  const line = typeof input.command === "string" ? readCommandLine(input.command) : null;
  const action: Action = { tool, input, cwd, line, roots: ctx.roots ?? [] };
  const words = wordsFor(tool, input, cwd);
  const hidden = line?.hidden ?? false;
  const verdict = (decision: GuardVerdict["decision"], by: Pick<Guardrail, "title" | "scope"> | null, reason: string): GuardVerdict => ({ decision, title: by?.title ?? null, scope: by?.scope ?? null, reason, words, hidden });
  const builtIn = (id: string) => BUILT_IN_GUARDRAILS.find((g) => g.id === id)!;

  if (tool === ASK_USER || tool === DIRECT) return verdict("ask", null, "An agent has a question for you.");
  if (ctx.free?.all) return verdict("allow", null, "Agents may do everything. You turned that on in Settings.");
  const sees = ctx.free?.secrets === true;
  const refusal = guardToolUse(tool, input, cwd, ctx.mainBranches, sees) ?? (line ? line.commands.map((c) => guardToolUse(tool, { command: c.words.join(" ") }, cwd, ctx.mainBranches, sees)).find((r) => r !== null) : null);
  if (refusal) return verdict("block", builtIn(/passwords or keys/.test(refusal) ? "secrets" : /\.claude settings/.test(refusal) ? "own" : "main"), refusal);
  const paths = pathsOf(action);
  if (paths.some((p) => p.changes && (GUARD_FILES.test(p.path) || isOwnData(p.path, ctx.own)))) return verdict("block", builtIn("own"), OWN_FILES);

  // The lock around a chat is made before its list grows, so it leaves the folders of other chats to this check.
  if (paths.some((p) => p.changes && inside(p.path, ctx.own.copies) && ctx.own.open.length > 0 && !ctx.own.open.some((f) => inside(p.path, f)))) return verdict("block", builtIn("own"), OTHERS_FOLDER);

  const notAllowed = agentRefusal(ctx.agent, call);
  const who = call.helper === null ? ctx.agent : ctx.agent?.helpers.find((h) => h.name === call.helper);
  const may = { title: `What ${who?.title ?? "a helper"} may do`, scope: "agent" } as const;
  if (notAllowed) return verdict("block", may, notAllowed);
  const command = who && line && !tool.startsWith("mcp__") ? agentCommand(who, { text: String(input.command), line, cwd, helper: call.helper !== null, jiraHost: ctx.jiraHost ?? null }) : null;
  if (command?.decision === "block") return verdict("block", may, command.reason);

  const hits = ctx.guardrails.filter((g) => g.matches(action));
  const never = hits.find((g) => g.level === "never");
  if (never) return verdict("block", never, `Blocked: "${never.title}" is off (${place(never)}). Don't look for another way to do the same thing. Go on without it, or tell the user what you would need.`);
  const asks: { title: string; scope: Guardrail["scope"]; where?: string; reason: string }[] = [];
  if (ctx.broken && !(line ? line.commands.every(onlyLooks) && !hidden : LOOKING_TOOLS.has(tool) || ALWAYS_FINE.includes(tool))) {
    asks.push({ title: "The guardrails of this repo can't be read", scope: "repo", reason: "The guardrail file of this repo can't be read. Until it is fixed, everything that changes something needs your OK." });
  }
  if (paths.some((p) => p.changes && AGENT_FILES.test(p.path))) asks.push({ ...builtIn("agents"), reason: "This changes what an agent may do, so it needs your OK." });
  if (command) asks.push({ ...may, reason: command.reason });
  asks.push(...hits.filter((g) => g.level === "ask").map((g) => ({ title: g.title, scope: g.scope, where: g.where, reason: `"${g.title}" needs your OK (${place(g)}).` })));
  const [first, ...more] = asks;
  // All of them by name: "Always in this chat" is only a yes to what stood on the card.
  if (first) return { ...verdict("ask", { title: more.length === 0 ? first.title : asks.map((a) => (a.scope === "agent" && a.where ? `${a.title} (${a.where})` : a.title)).join(", "), scope: first.scope }, asks.map((a) => a.reason).join(" ")), ...(command ? { unsure: command.reason } : {}) };
  return verdict("allow", null, "No guardrail matches this.");
}

const place = (g: Pick<Guardrail, "scope" | "where">) => (g.scope === "global" ? "a guardrail for every repo" : g.scope === "repo" ? `a guardrail of ${g.where}` : `a guardrail of the agent ${g.where}`);

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);
const isOwnData = (path: string, { folder, copies, open, scripts = [] }: GuardContext["own"]): boolean => inside(path, folder) && ![copies, ...open, ...scripts].some((f) => inside(path, f));

/** "Test an action": a command, or words like `open https://…`, `read .env`, `change src/a.ts`. */
export function actionFromText(text: string): { tool: string; input: Record<string, unknown> } {
  const t = text.trim();
  const [, verb, rest] = /^(open|read|change|edit|write|delete|visit|go to)\s+(?:the (?:file|website|page)\s+)?(\S.*)$/i.exec(t) ?? [];
  if (!verb || !rest) return { tool: "Bash", input: { command: t } };
  if (/^(open|visit|go to)$/i.test(verb) && (/^[a-z]+:\/\//i.test(rest) || (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(rest) && !/^\S+\.(env|ts|js|md|json|txt|py|css|html?)$/i.test(rest)))) return { tool: "WebFetch", input: { url: rest.includes("://") ? rest : `https://${rest}` } };
  if (/^(open|read)$/i.test(verb)) return { tool: "Read", input: { file_path: rest } };
  if (/^delete$/i.test(verb)) return { tool: "Bash", input: { command: `rm ${/^(the )?folder /i.test(rest) ? "-r " : ""}${rest.replace(/^(the )?(file|folder) /i, "")}` } };
  return { tool: "Edit", input: { file_path: rest } };
}

/** What it is about to do, for the user. Never shows something that looks like a password. */
export function wordsFor(tool: string, input: Record<string, unknown>, cwd: string): string {
  const text = (v: unknown, max = 200) => {
    const line = String(v ?? "").replace(/\s+/g, " ").trim();
    return secretLine(line) === null ? (line.length > max ? `${line.slice(0, max - 1)}…` : line) : "(hidden: it holds a password or key)";
  };
  const file = () => {
    const given = String(input.file_path ?? input.notebook_path ?? input.path ?? "");
    if (given === "") return "the repo";
    const full = pathOf(given, cwd);
    const from = relative(cwd, full);
    return text(from === "" ? basename(cwd) : from.startsWith("..") || isAbsolute(from) ? (full.startsWith(`${homedir()}${sep}`) ? `~${full.slice(homedir().length)}` : full) : from);
  };
  switch (tool) {
    case "Bash":
    case "PowerShell":
      return `run ${text(input.command)}`;
    case "Read":
    case "NotebookRead":
      return `read ${file()}`;
    case "Edit":
    case "Write":
    case "NotebookEdit":
    case "MultiEdit":
      return `change ${file()}`;
    case "Grep":
    case "Glob":
      return `search in ${file()}`;
    case "WebFetch":
      return `open ${text(input.url)}`;
    case "WebSearch":
      return `search the web for ${text(input.query)}`;
    case "Agent":
    case "Task":
      return `call ${text(input.subagent_type) || "a helper"}`;
    case DIRECT:
      return "do what you asked for right away";
    case ASK_USER:
      return `ask you: ${text(questionIn(input).question, 1000)}`;
    default: {
      const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
      return server ? `use ${server.replace(/[_-]+/g, " ")}: ${name!.replace(/[_-]+/g, " ")}` : `use ${tool}`;
    }
  }
}
