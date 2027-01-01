import { existsSync, mkdirSync } from "node:fs";
import { DIRECT } from "../tools/direct.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionAgent, SessionHelper, SessionSkills, ToolCall } from "../providers/types.ts";
import { NOTE, NOTES_LINE } from "../automations/tool.ts";
import { ASK_MAIN, ASK_USER } from "../tools/askUser.ts";
import { GET_REPO, CONNECTIONS, dutyText } from "../rules/mapTool.ts";
import { rulesDuty } from "../rules/duty.ts";
import { PAGES } from "../rules/rules.ts";
import { ARTIFACTS_LINE, IS_ARTIFACT_TOOL } from "../artifacts/tool.ts";
import { APP_LOOK } from "../doing/names.ts";
import { LOOK, USE_PAGE } from "../preview/look.ts";
import { CODE_MAP, CODE_MAP_TEXT, codeMapElsewhere } from "../codemap/tool.ts";
import { PROBLEMS } from "../language/tool.ts";
import { MEMORY } from "../memory/tool.ts";
import { CHAT_NOTES, HELPER_NOTES_TEXT } from "../workspace/chatNotes.ts";
import { ADD_FOLDER } from "../workspace/folders.ts";
import { WORKFLOWS } from "../workflows/tool.ts";
import { SERVERS } from "../servers/agents.ts";
import { CHAT_TOOLS } from "../tools/chatTools.ts";
import { START_AGENTS } from "../providers/agents/tool.ts";
import { HELPER, LEAD } from "./builtin.ts";
import { DOES_WHOLE_JOBS, WHOLE_JOB } from "./wholeJob.ts";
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

/** Claude Code names its scratch folder for everything that "doesn't belong in the project", and a page the user asked for landed there. */
const WHERE_FILES_GO = "Write a file somebody asked for, also a list, a note or a report, right into the folder you work in: where they say, else where such files are here. Name its path in your answer. A scratch or temp folder is only for what you throw away yourself; never build such a file there first, and never give a path in there as the result.";

/** For every agent, also the user's own: how it goes about its work. Here once, so no agent's own words have to say it. */
const HOW_YOU_WORK = `# How you work
- Answer first, in short plain words, then only what the reader needs to trust or use it. Match the length to the work: a small question or change gets two or three sentences. Leave out how you searched, and caveats that wouldn't change what the user does next.
- Do all of what was asked, completely, and nothing unrelated. Prefer changing what is there to adding something new. Mention anything else you noticed in one line.
- Look before you ask. Ask only when the answer changes the result and nothing here can tell you; decide the rest and say so in a line.
- ${WHERE_FILES_GO}
- Check your work before you call it done, and say what you checked and what came out.`;

/**
 * What an agent is told, and the folder with its context files. The files are copied, so a chat keeps the ones it
 * started with.
 */
function promptOf(agent: Omit<HelperSnapshot, "helpers">, copies: string, uses: readonly AgentUse[], isHelper: boolean): { prompt: string; folder: string | null } {
  const parts = [`${isHelper ? "" : `# Agent: ${agent.title}\n`}You are "${agent.title}": ${agent.description}`, agent.instructions];
  const home = /^[~/]/.test(agent.folder) ? agent.folder.replace(/^~/, homedir()) : null;
  if (home !== null && /\.\.\//.test(agent.instructions + agent.context.map((c) => c.text).join())) parts.push(`Paths above that start with ../ begin at ${home}; in its context files they begin at ${join(home, "context")}.`);
  const folder = copyPages(agent, copies);
  if (folder !== null) {
    const shown = agent.context.filter((c) => c.always && c.text.length <= MAX_ALWAYS);
    for (const c of shown) parts.push(`<context name="context/${c.name}">\n${c.text.trimEnd()}\n</context>`);
    const others = agent.context.filter((c) => !shown.includes(c));
    if (others.length > 0) parts.push(`Pages about your work. Open each when you get to that step. A rule or the way of this repo goes before them. They are in ${join(folder, "context")}:\n${others.map((c) => `- ${pageLine(c)}${c.always ? " (read it before you start)" : ""}`).join("\n")}`);
  }
  // `?? null`: chats from before agents had this.
  const stop = agent.stopForOk ?? null;
  if (stop !== null) parts.push(`Stop and get the user's OK: ${stop}. Ask with the tool ${ASK_USER} and wait for the answer. No answer is not an OK.`);
  if (isHelper && DOES_WHOLE_JOBS.includes(agent.name)) parts.push(WHOLE_JOB);
  if (isHelper) parts.push(`# How you work
You are a helper, also called sub-agent. Another agent started you. Your answer goes to it, not to the user, and is all it sees of your work.
- Answer first, in short plain words, then what it needs to trust or use it. Leave out how you searched.
- Do all of your task, completely, and nothing unrelated. Prefer changing what is there to adding something new. Mention anything else you noticed in one line.
- Say what you checked, what came out, and what you did not check.
- Put what only the user can decide in your answer, with the choices and your pick. Ask them with ${ASK_USER} only when you need an OK or can't go on otherwise. Ask what the main agent may know with ${ASK_MAIN} (get it with ToolSearch).
- What the main agent writes to you while you work is part of your task.`);
  if (isHelper && uses.includes("change")) parts.push(WHERE_FILES_GO);
  if (!uses.includes("change")) parts.push(`You may not change files in this chat, also not with a command. If something has to change, say what and where.${uses.includes("commands") ? " A script, a test run or a database client waits for the user's OK, so look with Read, Grep and plain commands like git log first." : ""}`);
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
  /** What everybody is told when it is in none. */
  nowhere?: string;
  /** The mode the user picked, for the chat's own agent: right behind who it is. */
  mode?: string;
  /** Only for those who change files. */
  changing?: string;
  /** How work goes to other repos. Only the chat's own agent hears it, unless its `helpers` may do that too. */
  gives?: { text: string; helpers: boolean };
  /** Only for the chat's own agent. */
  lead?: string;
  /** Tools that only the chat's own agent has and looks up first: a line each. */
  leadTools?: readonly string[];
  /** The same for a helper, by what it may do. */
  helperTools?: (uses: readonly AgentUse[]) => readonly string[];
  /** What stands where in the code, for everybody who may read. Null = the code map is off. */
  codeMap?: string | null;
  /** Tools for everybody who may read. */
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

/** What each skill is for lists Claude Code itself; here only when to open one. */
function skillsText(who: Pick<HelperSnapshot, "skills">, skills: readonly Skill[], byItself: boolean): string {
  if (skills.length === 0) return "";
  const own = (who.skills ?? []).flatMap((n) => skills.find((s) => s.name === n) ?? []).map((s) => calledAs(s, byItself));
  return `# Skills
The Skill tool lists them with what each is for. They hold what the code alone doesn't tell you, so check that list before you look at code, also for a plan. Open the one that fits and follow it to its end.${own.length > 0 ? ` For your kind of work there ${own.length === 1 ? `is ${own[0]}: open it when it fits.` : `are ${own.join(", ")}: open the one that fits, not all.`}` : ""} When the app names one for the task or a file, read it before your first change.`;
}

/** The same for the agents it may start. */
function agentsText(all: readonly HelperSnapshot[]): string {
  if (all.length === 0) return "";
  const made = all.filter((h) => !h.of && h.ofRepo);
  const others = all.filter((h) => h.of);
  const general = all.some((h) => h.name === HELPER && h.folder === "");
  const names = (some: readonly HelperSnapshot[]) => some.map((h) => h.name).join(", ");
  return `# Helpers (sub-agents) you can start
A helper and a sub-agent are the same: another agent that you start with the Agent tool and that works for you. The tool lists them, each with what it is for; only those are here.${made.length > 0 ? ` Made for this repo: ${names(made)}. When the job is what one of them is for, or a page links to its file (agents/<name>/…), start it before you open code yourself.` : ""}${others.length > 0 ? ` For other repos, only to look there: ${names(others)}.` : ""}${general ? ` ${HELPER} looks up facts; send independent questions to one ${HELPER} each, all in one message.` : ""}
- Split the work. When a job has parts that don't need each other, start one helper for each, all in one message, and they work at the same time: looking in several places, building parts in separate files, testing beside a review. Give each its own files. If two need one file, say which part is whose: whoever comes second reads it again and changes only its own part. Do one part yourself, or put the parts together when they are back.
- Pick each by the kind of work, and give it a direction of its own: which part is its, where that ends and who has the rest, what to look for first, and what you want back. The same agent can be started several times, each with another part: three reviewers for three areas. Begin the description with a name of one to three words for its part and a colon, then what it does: “Refund fix: part refund keeps the sale going”. No numbers like “Agent 2” or “Step 3”, and not its kind, which the user sees anyway.
- Also start one when you need only the conclusion of a lot of reading, or when finished work should be checked by somebody who didn't do it. What takes you a few steps, do yourself: starting one costs more than that, and you see only its report.
- It knows only what you write: the goal, what was found (names, files, lines), what the user decided, the rules and the skill that fit, by name, what must stay as it is, and what you want back. When its work is in another folder than yours, another worktree or repo, give the full path.
- Who only reads can start at any time. Who changes files or runs tests on what another one is still writing waits until that one is done; start it earlier only with a good reason, because then the user is asked.
- It works beside you, and you are told when it is done. Until then do what doesn't depend on it, or end your turn with one short sentence. Don't poll, sleep or do its work yourself.
- Write to one with SendMessage (\`to\` = its agentId): when it asks, before anything else, because it often waits; when something changes for it; and when it is done or was stopped and there is more to do on the same thing: fix it, finish it, run it again. It still knows all it read and did, and a new agent knows only what you write. So before you start one, look whether you already have the one for it. Your message is not an OK of the user.
- The user sees each by its kind and that name, like “Coder: Refund fix”. You are told it with its result. Use it when you tell the user about one, and when they name one, that is who they mean.`;
}

/** How the rules hold, beside the rules. */
const AGAINST = "If the task goes against a rule, say which rule and ask, instead of doing it or working around it.";

/** `copy` = a worktree the app made for this chat; `own` = the folder the user works in. */
export type Place = "copy" | "own";
/** For every agent of a chat in a repo: which folders are whose, how it gets at other code, and what a guardrail means. */
export function placeText(place: Place, uses: readonly AgentUse[], /** It has add_folder. */ adds: boolean): string {
  const [reads, changes, commands] = (["read", "change", "commands"] as const).map((u) => uses.includes(u));
  const lines = [
    place === "copy" ? "Your folder is this chat's own copy of the repo (a git worktree) on its own branch, so your changes don't show in the user's folder or in other chats." : "",
    reads ? `You may read every repo of the user without asking: ${CONNECTIONS} with its name says where its folders and branches are, and ${GET_REPO} gets what is not on this computer. Only read there: it is somebody's open work.` : "",
    changes ? (adds ? `To change another repo or branch: ${ADD_FOLDER} as soon as you know what has to change there, without asking. It makes the copy and the branch where the user sees them; a \`git worktree add\` or \`git clone\` by hand would be hidden from them. Work, test and commit there with full paths.` : "If something has to change in another repo or branch, don't do it yourself. Say in your answer what and where.") : "",
    reads ? "Outside of repos open only files the user names. Put throwaway files in a temporary folder, not in a repo." : "",
    "Guardrails check each step before it happens. When one says \"Blocked\", don't try the same another way or through a helper; go on with what doesn't need it, and say what was not done and why. Files with passwords and keys stay closed: use the name of a setting, and never ask for its value.",
    commands ? "Some steps wait for the user's OK. Make such a command easy to read at a glance, with nothing risky behind something harmless. A no also covers the same step in another form." : "",
  ].filter(Boolean);
  return `# Where you work and what is open to you\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

/** Tools that Claude sees only by name until it looks them up. Only those the agent may call: it would look for the others in vain. */
const toLookUp = (lines: readonly string[]) => (lines.length === 0 ? "" : `# Tools (MCP)\nGet one with ToolSearch ("select:" and its name) before its first call; it then says how it is used.\n${lines.map((l) => `- ${l}`).join("\n")}`);

/** How many helpers one helper may start, and all of them together in one answer. */
export const MOST_STARTS = 4;
export const MOST_IN_ANSWER = 12;
const startsText = (starts: readonly string[] = [], /** Every agent of the chat. */ all = false, /** Its own name: it may start more of its kind. */ own = "") => (starts.length === 0 ? "" : `# Your own helpers (sub-agents)
You may start ${all ? "any agent the Agent tool lists" : starts.join(", ")} with the Agent tool, at most ${MOST_STARTS}, all in one message so that they work at the same time: for a separate part, for what another knows better, or to check your finished work. When your own job is too big for one, split it and start another ${own} for each part, not an agent that is made for other work. Give each one part, with its borders, so that no two do the same. They know only what you write: the goal, what is known, where to look, the rules that fit, what you want back. They may do no more than you, and start nobody. When they change files, give each its own files and name them. If two need one file, say which part is whose: whoever comes second reads it again and changes only its own part. When they are back, look at all of it together: read the whole diff, see that the parts fit, run the checks once, and send back what is wrong. Say in your answer what they found and changed.`);

/** The chat's agent as the provider needs it, and what it may read outside the repo. First who it is and the mode, as the user picked them; then what it can call on, each only by what it is for; then the rules and the place. */
export function agentForSession(snapshot: AgentSnapshot, { copies, rules, connected = "", ticket = "", place = null, nowhere = "", mode = "", changing = "", gives, lead = "", leadTools = [], helperTools, codeMap = null, readTools = [], notes = false, toolLines = () => [], toolsOf = () => [], skills = [], byItself = false }: SessionParts): Pick<SessionSkills, "agent" | "instructions" | "readFolders"> {
  const told = (who: HelperSnapshot | AgentSnapshot, helpers: readonly HelperSnapshot[], isHelper: boolean) => {
    const changes = who.uses.includes("change");
    const lines = [...(isHelper ? (helperTools?.(who.uses) ?? []) : leadTools), ...(who.uses.includes("read") ? readTools : []), ...(notes && changes && who.uses.includes("commands") ? [NOTES_LINE] : []), ...(isHelper ? [] : [ARTIFACTS_LINE]), ...toolLines(who.name)];
    const pages = rules.includes(PAGES) ? " Where a page and the code differ, the code is right: say so." : "";
    return [codeMap !== null && who.uses.includes("read") ? [CODE_MAP_TEXT, codeMap].filter(Boolean).join("\n\n") : "", toLookUp(lines), skillsText(who, skills, byItself), agentsText(helpers), rules, rules === "" ? "" : [rulesDuty(who), `${AGAINST}${pages}`].filter(Boolean).join("\n"), place === null ? nowhere : placeText(place, who.uses, gives !== undefined && (!isHelper || gives.helpers)), connected, connected === "" || who.name === LEAD ? "" : dutyText(who), changes ? changing : "", gives && (!isHelper || gives.helpers) ? gives.text : "", isHelper ? "" : lead, ticket].filter(Boolean).join("\n\n");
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
      const starts = startsText(h.starts, h.starts?.length === snapshot.helpers.filter((o) => o !== h && !o.of).length, h.name);
      return { name: h.name, title: h.title, description: h.description, prompt: [prompt, HELPER_NOTES_TEXT, starts, ...(h.of ? [h.of.text, codeMap !== null && h.of.root !== undefined && h.uses.includes("read") ? codeMapElsewhere(h.of.root) : "", ticket] : [told(h, [], true)])].filter(Boolean).join("\n\n"), model: h.model, uses: h.uses, tools: toolsOf(h.name), never: h.never ?? [], ask: h.ask ?? [], skills: (h.skills ?? []).filter((n) => skills.some((s) => s.name === n)), ...(starts === "" ? {} : { startsText: starts }), ...(h.starts?.length ? { starts: [...new Set([...h.starts, h.name])] } : {}), ...(h.of === undefined ? {} : { repo: h.of.repo }), ...(h.of?.root === undefined ? {} : { root: h.of.root }) };
    }),
  };
  const others = [...new Set(snapshot.helpers.flatMap((h) => h.uses))].filter((u) => !snapshot.uses.includes(u));
  const notYours = others.length === 0 ? "" : `You may not ${others.map((u) => WORDS[u]).join(", ")} yourself. You see tools for that because helpers of yours may: give such work to them.`;
  return { agent, instructions: [own.prompt, mode, HOW_YOU_WORK, notYours, told(snapshot, snapshot.helpers, false)].filter(Boolean).join("\n\n"), readFolders: folders.filter((f) => f !== null) };
}

/**
 * What a helper may that another helper started: no more than everyone above it. That two don't write over each other is
 * seen to file by file (`HelperDesk.check`). `above` = whose guardrails count too. Not known who started it: as if all who can had done it.
 */
export function asStarted(agent: SessionAgent | null, { helper, above: names = [] }: ToolCall): { agent: SessionAgent | null; above: SessionHelper[] } {
  const me = agent?.helpers.find((h) => h.name === helper);
  if (!agent || !me) return { agent, above: [] };
  const above = agent.helpers.filter((h) => (names === null ? h.starts?.includes(me.name) : names.includes(h.name)));
  if (names !== null && names.some((n) => !above.some((h) => h.name === n))) return { agent: { ...agent, helpers: agent.helpers.filter((h) => h !== me) }, above }; // by one that is not in the chat
  if (above.length === 0) return { agent, above };
  const all = (test: (h: SessionHelper) => boolean) => above.every(test);
  const now: SessionHelper = { ...me, uses: me.uses.filter((u) => all((h) => h.uses.includes(u))), tools: me.tools.filter((t) => all((h) => h.tools.includes(t))), tests: all((h) => h.uses.includes("change") && h.uses.includes("commands")) };
  return { agent: { ...agent, helpers: agent.helpers.map((h) => (h === me ? now : h)) }, above };
}

/** Always fine: they ask the user or keep a list, and touch nothing. */
/** Of Claude Code, and not given: its question tool and plan mode, for which the app has its own. */
const NOT_GIVEN = ["AskUserQuestion", "ExitPlanMode", "EnterPlanMode"];
export const ALWAYS_FINE = [...NOT_GIVEN, "TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "ToolSearch", "Skill", "SubagentHandback"];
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
  return [...ALWAYS_FINE.filter((t) => !NOT_GIVEN.includes(t)), ...(helpers ? HELP : []), ...(wakes ? ["SendMessage"] : []), ...uses.flatMap((u) => TOOLS[u]).filter((t) => !t.startsWith("mcp__"))];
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
  if (call.tool === DIRECT) return call.helper === null ? null : "Blocked: only the main agent of the chat asks the user for this. Say in your answer what should be done directly.";
  if (call.tool === ASK_USER || call.tool === ASK_MAIN || (call.tool === "SendMessage" && call.helper === null) || call.tool === NOTE || call.tool === LOOK || call.tool === CONNECTIONS || call.tool === CHAT_NOTES || call.tool === MEMORY || IS_ARTIFACT_TOOL.test(call.tool)) return null;
  if (call.tool === START_AGENTS) return call.helper === null ? null : "Blocked: only the main agent of the chat starts agents with this. Do it yourself, or say in your answer what is missing.";
  if (call.tool === USE_PAGE) return who.uses.includes("commands") ? null : `Blocked: ${who.title} may not ${WORDS.commands}. Look at the page with ${LOOK}, and say in your answer what has to be tried there.`;
  if (call.tool === WORKFLOWS) return who.uses.includes("commands") ? null : `Blocked: ${who.title} may not ${WORDS.commands}. Say in your answer which workflow should be run.`;
  if (call.tool === SERVERS) return who.uses.includes("commands") || (call.helper === null && agent.servers) ? null : `Blocked: ${who.title} may not ${WORDS.commands}. Say in your answer what has to be looked up on which server.`;
  if (call.tool === APP_LOOK) return who.uses.includes("read") ? null : `Blocked: ${who.title} may not ${WORDS.read}. Say in your answer what you need to know about the app.`;
  if (call.tool === CODE_MAP || call.tool === PROBLEMS) return who.uses.includes("read") ? null : `Blocked: ${who.title} may not ${WORDS.read}. Say in your answer what you need to know about the code.`;
  if (call.tool === GET_REPO) return who.uses.includes("read") ? null : `Blocked: ${who.title} may not ${WORDS.read}. Say in your answer which code is needed.`;
  if (call.tool === ADD_FOLDER && call.helper !== null && agent.addsFolders) return (who as SessionHelper).tests === undefined ? null : `Blocked: ${who.title} was started by a helper. Say in your answer what has to change and where.`;
  if (CHAT_TOOLS.includes(call.tool) || call.tool === ADD_FOLDER) return call.helper === null ? null : "Blocked: only the main agent of the chat does this. Say it in your answer.";
  if (agent.changing?.includes(call.tool.slice(5)) && call.helper !== null && (who as SessionHelper).tests !== undefined && !who.uses.includes("change")) return `Blocked: ${who.title} changes no files here, because the agent that started it may not either. Say in your answer what has to change and where.`;
  const server = /^mcp__(.+?)__/.exec(call.tool)?.[1];
  // A whole server of the user, or one script of a plugin.
  if (server !== undefined && (who.tools.includes(server) || who.tools.includes(call.tool.slice(5)))) return null;
  const use = TOOL_USE.get(call.tool);
  if (use === undefined) return `Blocked: ${who.title} may not use this tool (${call.tool}).`;
  if (use === "change" && call.helper !== null && (who as SessionHelper).tests !== undefined && !who.uses.includes("change")) return `Blocked: ${who.title} changes no files here, because the agent that started it may not either. Say in your answer what has to change and where.`;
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
  if (!who.starts.includes(wanted) || !agent!.helpers.some((h) => h.name === wanted)) return `Blocked: ${who.title} may only start ${who.starts.join(", ")}. ${instead}`;
  if ((before?.mine ?? 0) >= MOST_STARTS) return `Blocked: ${who.title} already started ${MOST_STARTS} helpers, and more are not allowed. ${instead}`;
  if ((before?.inAnswer ?? 0) >= MOST_IN_ANSWER) return `Blocked: the helpers in this answer already started ${MOST_IN_ANSWER} more, and that is the most. ${instead}`;
  return null;
}
