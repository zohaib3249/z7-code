import { ARTIFACTS_LINE, ARTIFACTS_SERVER } from "../../artifacts/tool.ts";
import { NOTES_SERVER } from "../../automations/tool.ts";
import { JIRA_SERVER } from "../../jira/tools.ts";
import { CODE_MAP, CODE_MAP_LINE } from "../../codemap/tool.ts";
import { PROBLEMS, PROBLEMS_LINE } from "../../language/tool.ts";
import { LATER, LATER_LINE } from "../../later/tool.ts";
import { LOOK } from "../../preview/look.ts";
import { CONNECTIONS, MAP_TEXT } from "../../rules/mapTool.ts";
import { ASK_USER, USER_SERVER } from "../../tools/askUser.ts";
import { type OwnTool, OwnToolError, type Said } from "../../tools/ownServer.ts";
import { MEMORY } from "../../memory/tool.ts";
import { CHAT_NOTES } from "../../workspace/chatNotes.ts";
import { START_AGENTS } from "../agents/tool.ts";
import { REPORT, STEPS } from "../../auto/words.ts";
import { APP_DO, APP_LINE, APP_LOOK, APP_LOOK_LINE } from "../../doing/names.ts";
import { PROGRAMS_LINE, PROGRAM } from "../../later/programTools.ts";
import { START_PROGRAM } from "../../later/running.ts";
import { USE_PAGE, USE_PAGE_LINE } from "../../preview/look.ts";
import { GET_REPO, GET_REPO_LINE, OFFER_REPO, OFFER_REPO_LINE } from "../../rules/mapTool.ts";
import { SERVERS } from "../../servers/agents.ts";
import { SERVERS_LINE } from "../../servers/tool.ts";
import { DIRECT } from "../../tools/direct.ts";
import { AGREE, LEAVE_OUT, PLAN } from "../../tools/ways.ts";
import { WORKFLOWS, WORKFLOWS_LINE } from "../../workflows/tool.ts";
import { ADD_FOLDER } from "../../workspace/folders.ts";
import type { AcpCall } from "./steps.ts";

/** What the app's tools are called together, for these programs. Short and without signs: they put it into the name of each tool. */
export const OWN_SERVER = "z7";

/** A tool of the app for a program that is not Claude. `name` = as everywhere in the app: `mcp__user__ask`. */
export interface Given {
  name: string;
  tool: OwnTool;
}
export const givenFrom = (server: string, tools: readonly OwnTool[]): Given[] => tools.map((tool) => ({ name: `mcp__${server}__${tool.name}`, tool }));

/** All of them are behind one server there, so "create" has to say what. */
const NAME = new RegExp(`mcp__(${USER_SERVER}|${ARTIFACTS_SERVER}|${JIRA_SERVER}|${NOTES_SERVER})__([a-z][a-z_]*[a-z])`, "g");
const short = (server: string, tool: string) => (server === ARTIFACTS_SERVER ? `artifact_${tool}` : server === JIRA_SERVER ? `jira_${tool}` : server === NOTES_SERVER ? `note_${tool}` : tool);
export const shortName = (name: string): string => name.replace(NAME, (_, server: string, tool: string) => short(server, tool));

/** The program's own names in place of ours, wherever a text names a tool. */
export const inItsWords = (text: string, shows: (tool: string) => string): string => text.replace(NAME, (_, server: string, tool: string) => shows(short(server, tool)));

/** An artifact comes back as it is, or a change of it would not find its place. */
const AS_IT_IS = `mcp__${ARTIFACTS_SERVER}__read`;

/** As the program is told of them. `run` = in the place of the tool's own. */
export const toolsFor = (given: readonly Given[], shows: (tool: string) => string, run: (given: Given, input: Record<string, unknown>, signal: AbortSignal | undefined) => Promise<Said>): OwnTool[] =>
  given.map((g) => ({
    ...g.tool,
    name: shortName(g.name),
    about: inItsWords(g.tool.about, shows),
    run: async (input, _callId, signal) => {
      const said = await run(g, input, signal).catch((err: unknown) => {
        throw err instanceof OwnToolError ? new OwnToolError(inItsWords(err.message, shows)) : err;
      });
      if (g.name === AS_IT_IS) return said;
      return typeof said === "string" ? inItsWords(said, shows) : { ...said, text: inItsWords(said.text, shows) };
    },
  }));

const WAY = `mcp__${USER_SERVER}__way`;
const SWITCH = `mcp__${USER_SERVER}__suggest_switch`;

/** When to use each. Those that go with another one, or say it all themselves, are left out. */
const LINES: Record<string, string> = {
  [ASK_USER]: `${ASK_USER}: ask the user one question and wait for the answer. Where you are told to ask at the end of your answer, ask with this instead when you can't go on without it.`,
  [`mcp__${ARTIFACTS_SERVER}__create`]: ARTIFACTS_LINE,
  [CONNECTIONS]: `${CONNECTIONS}: which repos share something. ${MAP_TEXT}`,
  [LOOK]: `${LOOK}: a picture of a page of this repo as it is now. After you changed something that is seen, look at it, once wide and once with phone width. If you could not look, say so.`,
  [CHAT_NOTES]: `${CHAT_NOTES}: what was decided in this chat, its plan and its files. Check it before you ask something that may be decided already.`,
  [MEMORY]: `${MEMORY}: short facts kept from earlier chats. Look something up before you ask or search for long; save what the user corrects and what the next chat would run into again.`,
  [CODE_MAP]: CODE_MAP_LINE,
  [PROBLEMS]: PROBLEMS_LINE,
  [LATER]: LATER_LINE,
  [START_AGENTS]: `${START_AGENTS}: start other agents, each with the model that fits, and get their answers. For parts that don't need each other, or when finished work should be checked by somebody who didn't do it; and whenever the user asks for one. Small things do yourself.`,
  [WAY]: `${WAY}: when a message starts something new, call it first with the way that fits; it returns how that way goes. Skip it while the conversation stays on its way.`,
  [PLAN]: `${PLAN}: show the user a plan beside the chat, never as text. It says what is missing; the user starts it.`,
  [AGREE]: `${AGREE} and ${LEAVE_OUT}: record what was decided, and what is not part of the work, when it is settled. Check ${CHAT_NOTES} before you decide something again.`,
  [STEPS]: `${STEPS} and ${REPORT}: while the work goes on by itself, keep the list of steps with the first and report the end of each step with the second. The app checks each report and says what comes next.`,
  [DIRECT]: `${DIRECT}: the user asks to push, merge, deploy or leave out steps: this asks for their yes, then do it.`,
  [SWITCH]: `${SWITCH}: suggest that another agent or another way of working takes over, when what comes next is their whole job. Without the user's yes go on as you are.`,
  [APP_DO]: APP_LINE,
  [APP_LOOK]: APP_LOOK_LINE,
  [START_PROGRAM]: PROGRAMS_LINE,
  [USE_PAGE]: USE_PAGE_LINE,
  [WORKFLOWS]: WORKFLOWS_LINE,
  [SERVERS]: SERVERS_LINE,
  [ADD_FOLDER]: `${ADD_FOLDER}: put another repo, branch or folder on this chat's list when the work needs it there. You can change files there from your next message on: say what you will do there and end your answer.`,
  [GET_REPO]: GET_REPO_LINE,
  [OFFER_REPO]: OFFER_REPO_LINE,
  [`mcp__${JIRA_SERVER}__ticket`]: `mcp__${JIRA_SERVER}__ticket and mcp__${JIRA_SERVER}__my_tickets: read a Jira ticket, or the user's open ones.`,
  [`mcp__${NOTES_SERVER}__add`]: `mcp__${NOTES_SERVER}__add: keep one fact for the next agent on this branch, with file and line: what it would run into again.`,
};
/** Said by another line already. */
const WITH: Record<string, string> = { [APP_LOOK]: APP_DO, [PROGRAM]: START_PROGRAM };

export function toolsText(given: readonly Given[], shows: (tool: string) => string): string {
  const names = new Set(given.map((g) => g.name));
  const lines = given.flatMap((g) => (LINES[g.name] === undefined || (WITH[g.name] !== undefined && names.has(WITH[g.name]!)) ? [] : [`- ${LINES[g.name]}`]));
  return lines.length === 0 ? "" : inItsWords(`# Tools of Z7 Code\nYou have these besides your own. Each says itself how it is used.\n${lines.join("\n")}`, shows);
}

const CHANGES = new Set(["execute", "edit", "delete", "move"]);

/**
 * Which tool of the app a call is about, by its short name; null = none. A command or a change of a file is never one,
 * whatever it is called.
 */
export function ownCall(call: AcpCall, names: readonly string[]): string | null {
  const raw = (typeof call.rawInput === "object" && call.rawInput !== null ? call.rawInput : {}) as Record<string, unknown>;
  if (names.length === 0 || CHANGES.has(call.kind ?? "") || raw.command !== undefined || (call.content ?? []).some((c) => c.type === "diff")) return null;
  // Longest first: `ask` is no part of another one, but may become one.
  const one = names.toSorted((a, b) => b.length - a.length).join("|");
  const whole = new RegExp(`^(?:mcp_+)?${OWN_SERVER}(?:_+|: ?|[-./])(${one})$`);
  const at = (text: unknown, form = whole) => (typeof text === "string" ? (form.exec(text.trim())?.[1] ?? null) : null);
  const server = raw.providerIdentifier ?? raw.server ?? raw.serverName;
  const tool = raw.toolName ?? raw.tool;
  return at(call.name) ?? at(call.title) ?? at(raw.tool_name) ?? (typeof server === "string" ? at(`${server}: ${String(tool)}`) : null) ?? at(call.toolCallId, new RegExp(`^mcp_${OWN_SERVER}_(${one})(?:__|-)`));
}
