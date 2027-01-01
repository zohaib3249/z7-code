import { looksOnly, MODE_NAMES } from "../../../shared/modes.ts";
import type { ChatMode } from "../../../shared/work.ts";
import { REPORT, STEPS } from "../auto/words.ts";
import { APP_DO } from "../doing/names.ts";
import { PROGRAM } from "../later/programTools.ts";
import { START_PROGRAM } from "../later/running.ts";
import { LATER } from "../later/tool.ts";
import { OFFER_REPO } from "../rules/mapTool.ts";
import { USER_SERVER } from "./askUser.ts";
import { DIRECT } from "./direct.ts";
import { OwnToolError, type OwnTool } from "./ownServer.ts";
import { PLAN_TOOL } from "./planTool.ts";
import { AGREE, LEAVE_OUT, ON_AUTO, PLAN, type Way, WAYS } from "./ways.ts";
export { AGREE, LEAVE_OUT } from "./ways.ts";

/** On Auto: how it goes on. */
export const WAY = `mcp__${USER_SERVER}__way`;
/** Another agent or another mode fits better now: the user says yes, or it goes on as it is. */
export const SWITCH = `mcp__${USER_SERVER}__suggest_switch`;
export const SWITCH_LINE = `- ${SWITCH}: suggest that another agent takes over this chat, or that it goes on in another mode, when what comes next is their whole job. The user has a few seconds to say yes; without it go on as you are. For a part whose result you need, start a helper; small things do yourself.`;
/** For the chat itself; its helpers don't get them. */
export const CHAT_TOOLS: readonly string[] = [AGREE, LEAVE_OUT, PLAN, WAY, SWITCH, DIRECT, REPORT, STEPS, LATER, START_PROGRAM, PROGRAM, APP_DO, OFFER_REPO, `mcp__${USER_SERVER}__agents`];

/** `alone` = nobody waits for it: an automation started it, or it does a part for another chat. */
export function chatTools(mode: ChatMode | null, alone = false, /** Told once a way is picked; what it returns is added to the answer. */ took?: (way: string, send?: string) => Promise<string>, /** Nothing can be changed here: there is no repo. */ looks = false): readonly OwnTool[] {
  switch (mode) {
    case "auto":
      if (looks) return [wayTool(["brainstorm", "ask", "plan", "investigate", "debug"], took), PLAN_LATER];
      return alone ? [wayTool(["investigate", "debug", "code", "ui"], took)] : [wayTool(["brainstorm", "ask", "plan", "investigate", "debug", "code", "ui"], took), PLAN_LATER];
    case "plan":
      return [PLAN_TOOL];
    case null:
      return [wayTool(["brainstorm", "investigate"])];
    default:
      return [];
  }
}

/** On Auto few messages end in a plan, and what it takes is long: it is looked up when one does. */
const PLAN_LATER: OwnTool = { ...PLAN_TOOL, always: false };

/** When it doesn't go on by itself to the pull request. */
const BY_HAND = "Commit if the rules let you. Pushing and pull requests are the user's click.";

const NOT_HERE = `This chat has no repo, so nothing is changed here. When something has to change, say what and in which repo, and offer that repo with ${OFFER_REPO}.`;

/** Its call is a line in the chat: which way, and why. The answer says how that way goes, so the others don't fill Claude's view. */
function wayTool(ways: readonly Way[], took?: (way: string, send?: string) => Promise<string>): OwnTool {
  return {
    name: "way",
    about: "Choose how you work on this message, before anything else. Returns the steps of that way, and the user sees your choice as a line in the chat. Call it again when you change to another way.",
    always: true,
    takes: {},
    shape: {
      type: "object",
      required: ["way", "why", "repos"],
      properties: {
        way: { type: "string", enum: ways },
        why: { type: "string", description: "One short sentence for the user, in plain words: what you do now and why this way" },
        repos: { type: "array", items: { type: "string" }, description: "The repos it touches, this one first" },
        ...(ways.includes("code") ? { send: { type: "string", enum: ["no"], description: "Only when the user wants nothing pushed, no pull request, or the work only on this computer: the app then sends nothing" } } : {}),
      },
    },
    run: async (given) => {
      const { way, send } = given as { way: Way; send?: string };
      if (!ways.includes(way)) throw new OwnToolError(`Pick one of: ${ways.join(", ")}.`);
      return [WAYS[way], way === "plan" ? `Get ${PLAN} with ToolSearch before you call it.` : "", ways.includes("code") ? ON_AUTO[way] : ways.includes("plan") ? NOT_HERE : "", (await took?.(way, send)) || (way === "code" ? BY_HAND : "")].filter(Boolean).join("\n\n");
    },
  };
}

const AUTO = `# Mode: Auto
You choose how to work and go from step to step by yourself. When a message starts something new, first call ${WAY} with one of these; it returns how that way goes.
- brainstorm: the user wants to think something through, asks what you think of an idea, or has an idea without saying what it should be.
- investigate: find out, explain or draw something, including a design or drawing of what is there. Nothing changes.
- debug: something doesn't work as it should.
- ask: the goal is clear, but one thing only the user knows is open, and a wrong guess would cost real work.
- plan: the user should see it before it happens: a big change, deleting something, or touching live data, money, points, permissions or the shape of a table or stream.
- code: any other change, also in several repos. You don't need to ask whether you may.
- ui: how a page looks or behaves.
Go on in the same answer when the next step is clear: after the questions comes the plan or the code. When the user started a plan, the way is code.
Skip the call when the conversation stays on its way, and for what you can answer at once without looking.`;
const AUTO_ALONE = `# Mode: Auto, by itself
Nobody is watching: an automation started this, or it is a part for a chat in another repo, where it was agreed. First call ${WAY} with investigate, debug, code or ui; it returns how that way goes. Don't wait for an OK for the plan. Leave out what only a person can decide, and say so at the end.`;
const PLAIN = `# Mode: none picked
When the user wants to brainstorm or hear what you think of an idea, or when finding something out takes more than one look, first call ${WAY}; it returns how that goes. Just answer everything else.`;

/** On Auto without a repo, as long as nothing may be changed there. */
const AUTO_LOOKS = [...AUTO.split("\n").filter((l) => !/^- (code|ui):/.test(l) && !l.startsWith("Go on in the same answer")), NOT_HERE].join("\n");

/** What always holds in a mode. How it is done comes with the message it begins with. */
const LINES: Record<Exclude<ChatMode, "auto">, string> = {
  brainstorm: "Work out with the user what should be built and why, without planning or building it. Every answer is a short chat message of at most 150 words with at most one question.",
  plan: `Work out one change in full and show it as a plan with ${PLAN}, never as text. Change nothing; the user starts it.`,
  investigate: "Find something out and change nothing. The answer comes first, then the evidence with file and line, in at most 150 words. A design, diagram or report the user asks for is an artifact.",
  debug: "Find the first place where it goes wrong and prove it before you change anything in the repo. Then make the smallest fix, with a test that fails without it. The answer names the cause first, in at most 150 words.",
};

/** What stands in the system prompt about the way of working: only what always holds. */
export function modeText(mode: ChatMode | null, alone = false, /** See `chatTools`. */ looks = false): string {
  if (mode === null) return PLAIN;
  if (mode === "auto") return alone ? AUTO_ALONE : looks ? AUTO_LOOKS : AUTO;
  const stay = alone ? "" : ` The user picked this. If another one fits better (${Object.values(MODE_NAMES).filter((n) => n !== MODE_NAMES[mode]).join(", ")}), suggest it once with ${SWITCH}; without their yes go on in this one.`;
  return `# Mode: ${MODE_NAMES[mode]}
${LINES[mode]} The full steps came with the first message in this mode. Follow them until the user picks another mode; for the form of your answers they go before everything else here.${stay}`;
}

/** In front of the first message in a mode, and once more when the chat was shortened. `was` = the mode before, when Claude still knows it. */
export function modeStart(mode: ChatMode | null, was: ChatMode | null = null, alone = false, looks = false): string {
  const over = was === null || was === mode || mode === null ? "" : switched(was, mode, alone, looks);
  const how = mode === null || mode === "auto" ? "" : [WAYS[mode], mode === "debug" ? (looks ? NOT_HERE : BY_HAND) : ""].filter(Boolean).join("\n\n");
  return over === "" && how === "" ? "" : `<mode>\n${[over, how].filter(Boolean).join("\n\n")}\n</mode>\n\n`;
}

/** The chat remembers what it was told and did before, tools included. */
function switched(was: ChatMode, mode: ChatMode, alone: boolean, looks: boolean): string {
  const namesOf = (m: ChatMode) => [...chatTools(m, alone, undefined, looks).map((t) => `mcp__${USER_SERVER}__${t.name}`), ...(m === "auto" ? [REPORT, STEPS, DIRECT] : [])];
  const now = namesOf(mode);
  const gone = namesOf(was).filter((t) => !now.includes(t));
  return `The user switched this chat from ${MODE_NAMES[was]} to ${MODE_NAMES[mode]}. What you were told about ${MODE_NAMES[was]} is over with this message, and work it had going is not carried on unless the user asks. What was found out and decided stays.${gone.length === 0 ? "" : ` These tools are gone: ${gone.join(", ")}.`}${looksOnly(mode) && !looksOnly(was) ? " From now on nothing may be changed." : ""}${mode === "auto" ? ` For this message call ${WAY} first.` : ""}`;
}
