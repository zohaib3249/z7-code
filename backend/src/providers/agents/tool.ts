import { bareModel, type ModelOption, providerOf, PROVIDER_IDS, PROVIDERS, whoAnswers } from "../../../../shared/providers.ts";
import { fitOf } from "../../limits/room.ts";
import { USER_SERVER } from "../../tools/askUser.ts";
import { type OwnTool, OwnToolError } from "../../tools/ownServer.ts";
import type { SessionHelper, SessionSkills } from "../types.ts";

export const START_AGENTS = `mcp__${USER_SERVER}__start_agents`;
/** Our own name for one that this tool started. Claude Code's names look different. */
export const isOurs = (agentId: string): boolean => agentId.startsWith("own-");
/** At the same time. Each is a program of its own on the user's computer. */
export const MOST_AT_ONCE = 6;
/** Of one program: some name hundreds. */
const MOST_NAMED = 12;

export interface Asked {
  agent: string;
  /** Null = its own, else the one of the chat. */
  model: string | null;
  description: string;
  prompt: string;
  /** Goes on with one from before. */
  agentId: string | null;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** What was asked for, or a plain word about what is missing. */
export function askedIn(given: unknown): Asked[] {
  let all = given;
  // Some models write a list as text.
  if (typeof all === "string") {
    try {
      all = JSON.parse(all);
    } catch {
      all = null;
    }
  }
  if (typeof all === "object" && all !== null && !Array.isArray(all)) all = [all];
  if (!Array.isArray(all) || all.length === 0) throw new OwnToolError('Give "agents": a list with one entry for each agent.');
  if (all.length > MOST_AT_ONCE) throw new OwnToolError(`At most ${MOST_AT_ONCE} agents at the same time. Start the others when these are done.`);
  const asked = all.map((one, i): Asked => {
    const a = (typeof one === "object" && one !== null ? one : {}) as Record<string, unknown>;
    const agentId = text(a.agentId) || null;
    if (text(a.prompt) === "") throw new OwnToolError(`Agent ${i + 1} has no "prompt": say what it should do.`);
    if (agentId === null && text(a.agent) === "") throw new OwnToolError(`Agent ${i + 1} has no "agent": say which one.`);
    if (agentId !== null && !isOurs(agentId)) throw new OwnToolError(`This tool did not start ${agentId}. Write to that one with SendMessage if you have it, or start a new one here.`);
    return { agent: text(a.agent), model: text(a.model) || null, description: text(a.description) || text(a.prompt).split("\n")[0]!.slice(0, 80), prompt: text(a.prompt), agentId };
  });
  const twice = asked.find((a, i) => a.agentId !== null && asked.findIndex((b) => b.agentId === a.agentId) !== i);
  if (twice) throw new OwnToolError(`${twice.agentId} is in the list twice. Put both parts into one prompt.`);
  return asked;
}

/** The one that is meant: by its id, or by a name that only one has. */
export function modelMeant(given: string, models: readonly ModelOption[]): string | null {
  const plain = (s: string) => s.toLowerCase().replace(/ \(latest\)$/, "").replace(/[^a-z0-9.]+/g, "");
  const exact = models.find((m) => m.id.toLowerCase() === given.toLowerCase());
  if (exact) return exact.id;
  const want = plain(given);
  const found = models.filter((m) => [bareModel(m.id), m.label, `${PROVIDERS[m.provider]}${m.label}`, `${PROVIDERS[m.provider]}${bareModel(m.id)}`].some((n) => plain(n) === want));
  return found.length === 1 ? found[0]!.id : null;
}

export function modelsText(models: readonly ModelOption[]): string {
  const shown = models.filter((m) => !m.hidden);
  const fit = (m: ModelOption) => (fitOf(m) === "" ? "" : ` — good for ${fitOf(m)}`);
  return PROVIDER_IDS.map((id) => [id, shown.filter((m) => m.provider === id)] as const).flatMap(([provider, all]) => [...all.slice(0, MOST_NAMED).map((m) => `- ${m.id}: ${provider === "api" ? whoAnswers(m.id) : `${PROVIDERS[provider]}, ${m.label}`}${fit(m)}`), ...(all.length > MOST_NAMED ? [`- and ${all.length - MOST_NAMED} more of ${PROVIDERS[provider]}, by the name the user says`] : [])]).join("\n");
}

const field = (description: string) => ({ type: "string", description });

/** `claude` = Claude runs the chat, and has the Agent tool for its own models. */
export function startAgentsTool({ claude, helpers, models, rooms = "", start }: { claude: boolean; helpers: readonly Pick<SessionHelper, "name" | "description" | "model">[]; models: readonly ModelOption[]; /** How much of each plan is used, for the agent. */ rooms?: string; start(callId: string | undefined, asked: Asked[], signal: AbortSignal | undefined): Promise<string> }): OwnTool {
  const shown = claude ? models.filter((m) => m.provider !== "claude") : models;
  const own = (h: Pick<SessionHelper, "model">) => (h.model === null || (claude && providerOf(h.model) === "claude") ? "" : ` (works with ${h.model})`);
  return {
    name: "start_agents",
    // Claude Code keeps tools out of view until they are looked up; this one must be seen, or it is never used when the user asks for a helper of another program.
    always: true,
    about: [
      claude ? "Start agents that work with a model of another program than Claude, all at the same time, and get their answers. You wait until all are done. For Claude's own models use the Agent tool: then you are free meanwhile." : "Start other agents that work for you, all at the same time, and get their answers. You wait until all are done. Each can have another model, also one of another program.",
      "They know only what you write: the goal, what was found, what the user decided, what must stay as it is, and what you want back. Give each its own part and its own files. One that changes files and one that tests or reviews them don't go into the same call.",
      `Agents:\n${helpers.map((h) => `- ${h.name}${own(h)}: ${h.description}`).join("\n")}`,
      shown.length === 0 ? "" : `Models:\n${modelsText(shown)}`,
      rooms,
    ].filter(Boolean).join("\n\n"),
    takes: {},
    shape: {
      type: "object",
      properties: {
        agents: {
          type: "array",
          minItems: 1,
          maxItems: MOST_AT_ONCE,
          items: {
            type: "object",
            properties: {
              agent: field("Which agent, by its name in the list. Leave it out with agentId"),
              model: field(claude ? "Its model, as in the list. Needed: without it nobody is started" : "Its model, as in the list. Leave it out for the usual one"),
              description: field("A name of one to three words for its part, a colon, and what it does: “Refund check: reviews the refund code”"),
              prompt: field("What it should do, with all it needs to know"),
              agentId: field("Only to go on with one that this tool started before: it still knows all it read and did"),
            },
            required: ["description", "prompt"],
          },
        },
      },
      required: ["agents"],
    },
    run: async (given, callId, signal) => start(callId, askedIn((given as Record<string, unknown>).agents), signal),
  };
}

/** For Claude, beside its other tools. `elsewhere` = agents the user gave a model of another program. */
export const startLine = (elsewhere: readonly Pick<SessionHelper, "name" | "model">[]): string =>
  `${START_AGENTS}: start an agent with a model of another program (Codex, Cursor, OpenCode, …). Use it when the user wants one of those${elsewhere.length === 0 ? "" : `, and for ${elsewhere.map((h) => `${h.name} (${h.model})`).join(", ")}: the user gave ${elsewhere.length === 1 ? "it" : "them"} such a model, so the Agent tool doesn't have ${elsewhere.length === 1 ? "it" : "them"}`}.`;

/** Told to one of another program, on top of what it is. Claude's have it in their own words already. */
export const STARTED_TEXT = `# Another agent started you
Your last message goes to that agent, not to the user, and is all it sees of your work.
- Answer first, in short plain words, then what it needs to trust or use it.
- Do all of your task, completely, and nothing unrelated. Mention anything else you noticed in one line.
- Say what you checked, what came out, and what you did not check.
- What only the user or that agent can decide goes to the end of your answer, with the choices and your pick. You can be started again with the answer, and still know all you know now.
- You start no other agents.`;

/** Of the app's tools, those an agent gets that another one started: to look things up, not to lead the chat. */
const FOR_STARTED = new Set(["chat_notes", "memory", "code_map", "problems", "look", "use_page", "app_look", "workflows", "servers", "add_folder", "connections", "get_repo", "plan_limits"]);
export const forStarted = (skills: SessionSkills | undefined, tools: readonly OwnTool[]): readonly OwnTool[] => (skills?.started ? tools.filter((t) => FOR_STARTED.has(t.name)) : tools);
