import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionAgent, SessionHelper, SessionSkills, ToolCall } from "../providers/types.ts";
import { NOTE, NOTES_LINE } from "../automations/tool.ts";
import { ASK_MAIN, ASK_USER } from "../tools/askUser.ts";
import { GET_REPO, CONNECTIONS, dutyText } from "../rules/mapTool.ts";
import { rulesDuty } from "../rules/duty.ts";
import { PAGES } from "../rules/rules.ts";
import { ARTIFACTS_LINE, IS_ARTIFACT_TOOL } from "../artifacts/tool.ts";
import { LOOK } from "../preview/look.ts";
import { CHAT_NOTES, HELPER_NOTES_TEXT } from "../workspace/chatNotes.ts";
import { ADD_FOLDER } from "../workspace/folders.ts";
import { WORKFLOWS } from "../workflows/tool.ts";
import { CHAT_TOOLS } from "../tools/chatTools.ts";
import { HELPER, LEAD } from "./builtin.ts";
import { versionOf, writeText } from "./files.ts";
import { pageLine } from "./know.ts";
import { calledAs, type Skill } from "./skillFiles.ts";
import type { AgentSnapshot, AgentUse, HelperSnapshot } from "./types.ts";

/** A context file that is always in view and longer than this is only named, or it would crowd out the work. */
const MAX_ALWAYS = 40_000;

/** Its context files, copied to a folder it may read. Null = it has none. */
export function copyPages(agent: Pick<HelperSnapshot, "name" | "context">, copies: string): string | null {
  if (agent.context.length === 0) return null;
  const folder = join(copies, `${agent.name}-${versionOf(...agent.context.flatMap((c) => [c.name, c.text]))}`);
  if (!existsSync(join(folder, "context"))) {
    mkdirSync(join(folder, "context"), { recursive: true });
    for (const c of agent.context) writeText(join(folder, "context", c.name), c.text);
  }
  return folder;
}

/**
 * What an agent is told, and the folder with its context files. The files are copied, so a chat keeps the ones it
 * started with.
 */
function promptOf(agent: Omit<HelperSnapshot, "helpers">, copies: string, uses: readonly AgentUse[], isHelper: boolean): { prompt: string; folder: string | null } {
  const parts = [`You are "${agent.title}": ${agent.description}`, agent.instructions];
  const home = /^[~/]/.test(agent.folder) ? agent.folder.replace(/^~/, homedir()) : null;
  if (home !== null && /\.\.\//.test(agent.instructions + agent.context.map((c) => c.text).join())) parts.push(`Paths above that start with ../ begin at ${home}; in its context files they begin at ${join(home, "context")}.`);
  const folder = copyPages(agent, copies);
  if (folder !== null) {
    const shown = agent.context.filter((c) => c.always && c.text.length <= MAX_ALWAYS);
    for (const c of shown) parts.push(`<context name="context/${c.name}">\n${c.text.trimEnd()}\n</context>`);
    const others = agent.context.filter((c) => !shown.includes(c));
    if (others.length > 0) parts.push(`Pages about your work. Open each when you get to it, not all at the start. Where one differs from what stands above, from a rule or from how this repo does it, those go first. They are in ${join(folder, "context")}:\n${others.map((c) => `- ${pageLine(c)}${c.always ? " (read it before you start)" : ""}`).join("\n")}`);
  }
  // `?? null`: chats from before agents had this.
  const stop = agent.stopForOk ?? null;
  if (stop !== null) parts.push(`Stop and get the user's OK: ${stop}. Ask with the tool ${isHelper ? ASK_USER : "AskUserQuestion"} and wait for the answer. No answer is not an OK.`);
  if (isHelper) parts.push(`You work for the agent that started you, and your answer goes to it, not to the user. Put in it what you found, what you propose, and what only the user can decide, each with the choices and the one you would take. The main agent asks the user and writes the plan. Ask the user yourself with ${ASK_USER} only when you need an OK or can't go on without the answer. What the main agent may know, ask with ${ASK_MAIN}; it can answer while you work. It can also write to you beside your steps: follow that, it is your task.`);
  if (!uses.includes("change")) parts.push(`You may not change files in this chat, also not with a command. If something has to change, say what and where.${uses.includes("commands") ? " A command that doesn't show what it does (a script, a test run, a database client) waits for the user's OK, so look with Read, Grep and plain commands like cat, git log and grep first." : ""}`);
  return { prompt: parts.join("\n\n"), folder };
}

export interface SessionParts {
  /** Where copies of context files go. */
  copies: string;
  /** The rules in full and the pages by name, the same for the agent and its helpers. */
  rules: string;
  /** The connected repos. Empty = there are none, so nobody has to think of them. */
  connected?: string;
  /** Everybody in the chat gets it, also the agents of other repos. */
  ticket?: string;
  /** Where the chat works. Null = in no repo. */
  place?: Place | null;
  /** Only for those who change files. */
  changing?: string;
  /** How work goes to other repos. Only the chat's own agent hears it, unless its `helpers` may do that too. */
  gives?: { text: string; helpers: boolean };
  /** Only for the chat's own agent. */
  lead?: string;
  /** Tools that only the chat's own agent has and looks up first: a line each. */
  leadTools?: readonly string[];
  /** The same for everybody who may read. */
  readTools?: readonly string[];
  /** It may write down what the next agent should know. */
  notes?: boolean;
  /** The user's own tools, a line each, by the agent that may use them. */
  toolLines?: (agent: string) => string[];
  /** Names of the user's own tools an agent may use. */
  toolsOf?: (agent: string) => string[];
  /** Skills that Claude can open here. */
  skills?: readonly Skill[];
  /** Claude Code loads `.claude` of the repo. */
  byItself?: boolean;
}

/** The one place that says what is there beside the rules, and when to open it. What Claude Code lists itself, skills and helpers with what they are for, is not said again. */
function beforeYouStart(who: Pick<HelperSnapshot, "name" | "skills">, { skills, helpers: all, pages, byItself }: { byItself: boolean; skills: readonly Skill[]; helpers: readonly HelperSnapshot[]; pages: boolean }): string {
  const own = (who.skills ?? []).flatMap((n) => skills.find((s) => s.name === n) ?? []).map((s) => calledAs(s, byItself));
  const made = all.filter((h) => !h.of && h.ofRepo);
  const others = all.filter((h) => h.of);
  const general = all.some((h) => h.name === HELPER && h.folder === "");
  const names = (some: readonly HelperSnapshot[]) => some.map((h) => h.name).join(", ");
  const steps = [
    ...(skills.length > 0 ? [`Skills are listed by the Skill tool, each with when to use it. Is one about what is asked, also when only a plan is asked? Open it before you look at code, and follow it: it says what the code alone doesn't.${own.length > 0 ? ` For your kind of work there are ${own.join(", ")}: open the one that fits, not all.` : ""}`] : []),
    ...(pages ? ["Open the pages above that belong to the task before you plan or change anything. Where a page and the code differ, the code is right: say so."] : []),
    ...(all.length > 0
      ? [
          `Helpers are listed by the Agent tool, each with what it is for.${made.length > 0 ? ` Made for this repo: ${names(made)}. When the job is what one of them is for, start it before you open code yourself; when a page links to its file (agents/<name>/…), start it too, the file is written for it.` : ""}${others.length > 0 ? ` For other repos, only to look there: ${names(others)}.` : ""}${general ? ` ${HELPER} looks up facts; several things that don't depend on each other go to one ${HELPER} each, all in one message.` : ""} What you see yourself in a few steps needs no helper.`,
          "A helper knows only what you write to it. Its task says, short: the goal, what was found (names, files, lines), what the user decided, the rules and the skill that fit, by name, what stays as it is, and what you want back.",
          "A helper works beside you: the call returns at once, and you are told when it is done. Until then do what doesn't depend on it, answer the user, or end your turn with one short sentence; waiting costs nothing. Don't look again and again, don't sleep, and don't do its work yourself.",
          "What needs the result of another waits for it: code for the plan, tests and review for the code.",
          "Write to a helper with SendMessage (`to` = its agentId) when something changes for it or it goes the wrong way: one that works gets it at its next step. One that is done still knows all it read, so what was found in its work goes to that same one, not to a new one; it goes on and answers again. A few times at most. That is no OK of the user.",
          "When a helper asks you something, answer it first, with SendMessage: often it waits.",
        ]
      : []),
    "When the task goes against a rule, don't do it and don't work around it: say which rule, and ask.",
  ];
  return `# Before you start\n${steps.map((s) => `- ${s}`).join("\n")}`;
}

/** `copy` = a worktree the app made for this chat; `own` = the folder the user works in. */
export type Place = "copy" | "own";
/** For every agent of a chat in a repo: which folders are whose, how it gets at other code, and what a guardrail means. */
export function placeText(place: Place, uses: readonly AgentUse[], /** It has add_folder. */ adds: boolean): string {
  const [reads, changes, commands] = (["read", "change", "commands"] as const).map((u) => uses.includes(u));
  const lines = [
    place === "copy" ? "Your folder is this chat's own copy of the repo (a git worktree) on a branch of its own; the app made both. What you change here does not show in the user's folder or in other chats." : "",
    reads ? `To look at another branch, repo or copy: ${CONNECTIONS} with its name says where its folders are and what is not committed there. Its code is not here? ${GET_REPO}. You may read every repo of the user without asking. Only read there: those folders are somebody's open work.` : "",
    changes ? (adds ? `To change another repo or branch: ${ADD_FOLDER} first; it makes the copy and the branch, and the user sees them beside this chat. Never \`git worktree add\` or \`git clone\` by hand, that work would be hidden from them.` : "Something has to change in another repo or branch? Say in your answer what and where; you don't do it yourself.") : "",
    reads ? "Outside of repos don't look around on this computer. A file the user names you may open. Throwaway files go in a temporary folder, never in a repo." : "",
    "Guardrails check each step before it happens. \"Blocked\" is an answer: don't try the same with another command, a script, another folder or through a helper. Go on with what doesn't need it, and say what was not done and why. Files with passwords and keys stay closed; take the name of a setting, never ask for its value.",
    commands ? "Some steps wait for the user's OK. Make such a command one step that can be read at a glance: no long chains, nothing risky behind something harmless. A no counts: don't come back with the same in other words." : "",
  ].filter(Boolean);
  return `# Where you work and what is open to you\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

/** Tools that Claude sees only by name until it looks them up. Only those the agent may call: it would look for the others in vain. */
const toLookUp = (lines: readonly string[]) => (lines.length === 0 ? "" : `# Tools to look up\nBefore the first call get one with ToolSearch ("select:" and its name). It then says how it is used.\n${lines.map((l) => `- ${l}`).join("\n")}`);

/** How many helpers one helper may start, and all of them together in one answer. */
export const MOST_STARTS = 4;
export const MOST_IN_ANSWER = 12;
const startsText = (starts: readonly string[] = []) => (starts.length === 0 ? "" : `You may start ${starts.join(", ")} with the Agent tool, at most ${MOST_STARTS}. Only for a separate part that can run beside another, or for a check of your finished work; otherwise do it yourself. They know only what you write: goal, what is known, where to look, the rules that fit, what you want back. They change no files and start nobody. Say in your answer what they checked.`);

/** The chat's agent as the provider needs it, and what it may read outside the repo. The parts that change most often stand last, so what is before them stays in the provider's memory. */
export function agentForSession(snapshot: AgentSnapshot, { copies, rules, connected = "", ticket = "", place = null, changing = "", gives, lead = "", leadTools = [], readTools = [], notes = false, toolLines = () => [], toolsOf = () => [], skills = [], byItself = false }: SessionParts): Pick<SessionSkills, "agent" | "instructions" | "readFolders"> {
  const told = (who: HelperSnapshot | AgentSnapshot, helpers: readonly HelperSnapshot[], isHelper: boolean) => {
    const changes = who.uses.includes("change");
    const lines = [...(isHelper ? [] : leadTools), ...(who.uses.includes("read") ? readTools : []), ...(notes && changes && who.uses.includes("commands") ? [NOTES_LINE] : []), ARTIFACTS_LINE, ...toolLines(who.name)];
    const plain = rules === "" && skills.length + helpers.length === 0;
    return [rules, plain ? "" : beforeYouStart(who, { byItself, skills, helpers, pages: rules.includes(PAGES) }), rules === "" ? "" : rulesDuty(who), connected, connected === "" || who.name === LEAD ? "" : dutyText(who), toLookUp(lines), place === null ? "" : placeText(place, who.uses, gives !== undefined && (!isHelper || gives.helpers)), changes ? changing : "", gives && (!isHelper || gives.helpers) ? gives.text : "", isHelper ? "" : lead, ticket].filter(Boolean).join("\n\n");
  };
  const own = promptOf(snapshot, copies, snapshot.uses, false);
  const folders = [own.folder];
  const agent: SessionAgent = {
    name: snapshot.name,
    title: snapshot.title,
    uses: snapshot.uses,
    tools: toolsOf(snapshot.name),
    // `?? []`: chats from before agents had their own guardrails.
    never: snapshot.never ?? [],
    ask: snapshot.ask ?? [],
    ...(gives?.helpers ? { addsFolders: true } : {}),
    helpers: snapshot.helpers.map((h) => {
      const { prompt, folder } = promptOf(h, copies, h.uses, true);
      folders.push(folder, ...(h.of?.folders ?? []));
      return { name: h.name, title: h.title, description: h.description, prompt: [prompt, HELPER_NOTES_TEXT, startsText(h.starts), ...(h.of ? [h.of.text, ticket] : [told(h, [], true)])].filter(Boolean).join("\n\n"), model: h.model, uses: h.uses, tools: toolsOf(h.name), never: h.never ?? [], ask: h.ask ?? [], skills: (h.skills ?? []).filter((n) => skills.some((s) => s.name === n)), ...(h.starts?.length ? { starts: h.starts } : {}), ...(h.of === undefined ? {} : { repo: h.of.repo }), ...(h.of?.root === undefined ? {} : { root: h.of.root }) };
    }),
  };
  const others = [...new Set(snapshot.helpers.flatMap((h) => h.uses))].filter((u) => !snapshot.uses.includes(u));
  const notYours = others.length === 0 ? "" : `You may not ${others.map((u) => WORDS[u]).join(", ")} yourself. You see tools for that because helpers of yours may: give such work to them.`;
  return { agent, instructions: [own.prompt, notYours, told(snapshot, snapshot.helpers, false)].filter(Boolean).join("\n\n"), readFolders: folders.filter((f) => f !== null) };
}

/**
 * What a helper may that another helper started: no more than everyone above it, and it changes no file, so the two never
 * write over each other. `above` = whose guardrails count too. Not known who started it: as if all who can had done it.
 */
export function asStarted(agent: SessionAgent | null, { helper, above: names = [] }: ToolCall): { agent: SessionAgent | null; above: SessionHelper[] } {
  const me = agent?.helpers.find((h) => h.name === helper);
  if (!agent || !me) return { agent, above: [] };
  const above = agent.helpers.filter((h) => (names === null ? h !== me && h.starts?.includes(me.name) : names.includes(h.name)));
  if (names !== null && names.some((n) => !above.some((h) => h.name === n))) return { agent: { ...agent, helpers: agent.helpers.filter((h) => h !== me) }, above }; // by one that is not in the chat
  if (above.length === 0) return { agent, above };
  const all = (test: (h: SessionHelper) => boolean) => above.every(test);
  const now: SessionHelper = { ...me, uses: me.uses.filter((u) => u !== "change" && all((h) => h.uses.includes(u))), tools: me.tools.filter((t) => all((h) => h.tools.includes(t))), tests: all((h) => h.uses.includes("change") && h.uses.includes("commands")) };
  return { agent: { ...agent, helpers: agent.helpers.map((h) => (h === me ? now : h)) }, above };
}

/** Always fine: they ask the user or keep a list, and touch nothing. */
export const ALWAYS_FINE = ["AskUserQuestion", "ExitPlanMode", "EnterPlanMode", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "ToolSearch", "Skill", "SubagentHandback"];
const HELP = ["Agent", "Task"];
/** Starts helpers of its own making. */
const HELP_IN_BULK = "Workflow";
const TOOLS: Record<AgentUse, readonly string[]> = {
  read: ["Read", "Grep", "Glob", "LSP", "NotebookRead"],
  change: ["Edit", "Write", "NotebookEdit", "MultiEdit"],
  commands: ["Bash", "BashOutput", "KillShell", "TaskOutput", "TaskStop", "Monitor"],
  web: ["WebFetch", "WebSearch"],
  jira: ["mcp__jira__ticket", "mcp__jira__my_tickets"],
};
const TOOL_USE = new Map((Object.entries(TOOLS) as [AgentUse, readonly string[]][]).flatMap(([use, tools]) => tools.map((t) => [t, use] as const)));
const WORDS: Record<AgentUse, string> = { read: "read files", change: "change files", commands: "run commands", web: "use the web", jira: "look in Jira" };

/** The tools of Claude Code this agent gets; everything else is not even offered. */
export function toolsFor(uses: readonly AgentUse[], helpers: boolean, /** Only the chat's own agent wakes one. */ wakes = false): string[] {
  return [...ALWAYS_FINE, ...(helpers ? HELP : []), ...(wakes ? ["SendMessage"] : []), ...uses.flatMap((u) => TOOLS[u]).filter((t) => !t.startsWith("mcp__"))];
}

/**
 * Checked again at every call, so it holds whatever Claude Code offers. `helper` = the call comes from a helper of
 * that type. Returns why not, for Claude and for the step in the chat.
 */
export function agentRefusal(agent: SessionAgent | null, call: Pick<ToolCall, "tool" | "input" | "helper" | "above" | "before">): string | null {
  if (HELP.includes(call.tool) || call.tool === HELP_IN_BULK) {
    if (call.helper !== null) return helperStarts(agent, call);
    if (!agent) return null;
    if (call.tool === HELP_IN_BULK) return `Blocked: ${agent.title} may not use this tool (${HELP_IN_BULK}).`;
    const wanted = typeof call.input.subagent_type === "string" ? call.input.subagent_type : "";
    if (agent.helpers.some((h) => h.name === wanted)) return null;
    return agent.helpers.length === 0 ? `Blocked: ${agent.title} may not call other agents.` : `Blocked: ${agent.title} may only call ${agent.helpers.map((h) => h.name).join(", ")}.`;
  }
  if (!agent || ALWAYS_FINE.includes(call.tool)) return null;
  const who = call.helper === null ? agent : agent.helpers.find((h) => h.name === call.helper);
  if (!who) return "Blocked: this helper is not one the user set up.";
  if (call.tool === ASK_USER || call.tool === ASK_MAIN || (call.tool === "SendMessage" && call.helper === null) || call.tool === NOTE || call.tool === LOOK || call.tool === CONNECTIONS || call.tool === CHAT_NOTES || IS_ARTIFACT_TOOL.test(call.tool)) return null;
  if (call.tool === WORKFLOWS) return who.uses.includes("commands") ? null : `Blocked: ${who.title} may not ${WORDS.commands}. Say in your answer which workflow should be run.`;
  if (call.tool === GET_REPO) return who.uses.includes("read") ? null : `Blocked: ${who.title} may not ${WORDS.read}. Say in your answer which code is needed.`;
  if (call.tool === ADD_FOLDER && call.helper !== null && agent.addsFolders) return (who as SessionHelper).tests === undefined ? null : `Blocked: ${who.title} was started by a helper. Say in your answer what has to change and where.`;
  if (CHAT_TOOLS.includes(call.tool) || call.tool === ADD_FOLDER) return call.helper === null ? null : "Blocked: only the main agent of the chat does this. Say it in your answer.";
  const server = /^mcp__(.+?)__/.exec(call.tool)?.[1];
  if (server !== undefined && who.tools.includes(server)) return null;
  const use = TOOL_USE.get(call.tool);
  if (use === undefined) return `Blocked: ${who.title} may not use this tool (${call.tool}).`;
  if (use === "change" && call.helper !== null && (who as SessionHelper).tests !== undefined) return `Blocked: ${who.title} changes no files when another helper started it. Say in your answer what has to change and where.`;
  return who.uses.includes(use) ? null : `Blocked: ${who.title} may not ${WORDS[use]}. The user decides that on the Agents page. Go on without it, or say what you would need it for.`;
}

/** One level, and only those of its list. */
function helperStarts(agent: SessionAgent | null, { tool, input, helper, above, before }: Pick<ToolCall, "tool" | "input" | "helper" | "above" | "before">): string | null {
  const who = agent?.helpers.find((h) => h.name === helper);
  const instead = "Do it yourself, or say in your answer what is missing.";
  if (!who?.starts?.length || tool === HELP_IN_BULK) return `Blocked: ${who?.title ?? "this helper"} can't start another helper. ${instead}`;
  if (above == null) return `Blocked: it is not clear who started ${who.title}, so it can't start another helper. ${instead}`;
  if (above.length > 0) return `Blocked: ${who.title} was started by a helper, and goes no deeper. ${instead}`;
  const wanted = typeof input.subagent_type === "string" ? input.subagent_type : "";
  if (wanted === who.name || !who.starts.includes(wanted) || !agent!.helpers.some((h) => h.name === wanted)) return `Blocked: ${who.title} may only start ${who.starts.join(", ")}. ${instead}`;
  if ((before?.mine ?? 0) >= MOST_STARTS) return `Blocked: ${who.title} already started ${MOST_STARTS} helpers, and more are not allowed. ${instead}`;
  if ((before?.inAnswer ?? 0) >= MOST_IN_ANSWER) return `Blocked: the helpers in this answer already started ${MOST_IN_ANSWER} more, and that is the most. ${instead}`;
  return null;
}
