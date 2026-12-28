import type { ChatKind, GivenChat } from "./givenInChats.ts";

// What must be true of every chat, read from what a made-up Claude was given.

/** One of each kind that is given something of its own. */
export const KINDS: readonly ChatKind[] = [
  { mode: "auto", agent: null, where: "copy" },
  { mode: "auto", agent: null, where: "none" },
  { mode: "auto", agent: null, where: "alone" },
  { mode: "brainstorm", agent: null, where: "own" },
  { mode: "plan", agent: null, where: "copy" },
  { mode: "investigate", agent: null, where: "none" },
  { mode: "debug", agent: null, where: "copy" },
  { mode: "auto", agent: "coder", where: "copy" },
  { mode: "auto", agent: "release-writer", where: "copy" },
];

/** Tools of Claude Code an agent's text may name. */
const OF_CLAUDE = ["AskUserQuestion", "ToolSearch", "SendMessage", "WebFetch", "WebSearch", "TodoWrite", "NotebookEdit"];
/** Only looked up when the user speaks of it, and then by its name. Notes are also hinted at with the first commit, the plan with its way. */
const SAYS_IT_ITSELF = ["mcp__user__plan", "mcp__Notes__add", "mcp__jira__ticket", "mcp__jira__my_tickets", "mcp__user__agents"];
/** Both ways a tool is named: in full, or by a last part that is no plain word. */
export function named(text: string, all: readonly string[]): string[] {
  const full = [...text.matchAll(/\bmcp__[\w-]+?__[\w-]+/g)].map((m) => m[0].replace(/_+$/, ""));
  const short = all.filter((t) => /_/.test(t.split("__")[2] ?? "") && new RegExp(`(?<![\\w/])${t.split("__")[2]}(?!\\w)`).test(text.replace(/\bmcp__[\w-]+/g, "")));
  return [...new Set([...full, ...short])];
}
export const toolsOf = (g: GivenChat) => Object.entries(g.tools).flatMap(([server, all]) => all.map((t) => ({ ...t, name: `mcp__${server}__${t.name}` })));

/** Everything each agent reads, by agent ("" = the main one). */
export function texts(g: GivenChat): Record<string, string> {
  return { "": `${[g.start.systemPrompt ?? ""].flat().join("\n")}\n${g.message}`, ...Object.fromEntries(Object.entries(g.start.agents ?? {}).map(([name, a]) => [name, a.prompt])) };
}

/** What does not fit in one chat. `everywhere` = every tool any chat has. */
export function problemsOf(g: GivenChat, everywhere: readonly string[]): string[] {
  const here = toolsOf(g);
  const names = here.map((t) => t.name);
  const offered = (g.words.find((w) => w.startsWith("--tools=")) ?? "").slice(8).split(",");
  const out: string[] = [];
  for (const [agent, text] of Object.entries(texts(g))) {
    const who = agent || "the main agent";
    for (const t of named(text, everywhere)) {
      if (g.others.some((s) => t.startsWith(`mcp__${s}__`))) continue;
      if (!names.includes(t)) out.push(`${who} is told of ${t}, which this chat does not have`);
      else if (g.may[agent]?.[t]) out.push(`${who} is told of ${t} and may not use it: ${g.may[agent][t]}`);
    }
    if (agent === "") for (const t of OF_CLAUDE) if (new RegExp(`\\b${t}\\b`).test(text) && !offered.includes(t)) out.push(`${who} is told of ${t}, which this chat does not have`);
  }
  for (const t of names) if (Object.values(g.may).every((may) => may[t])) out.push(`${t} is offered and nobody may use it`);
  const all = Object.values(texts(g)).join("\n");
  // One tool of a server stands for the rest: they are listed beside it.
  for (const t of here) if (!t.always && !SAYS_IT_ITSELF.includes(t.name) && !named(all, everywhere).includes(t.name) && !(!t.name.startsWith("mcp__user__") && all.includes(t.name.replace(/[^_]+$/, "")))) out.push(`${t.name} has to be looked up, and nobody is told of it`);
  return out;
}
