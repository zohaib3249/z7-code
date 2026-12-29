import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { ownServer, type OwnTool } from "./ownServer.ts";

export const USER_SERVER = "user";
export const ASK_USER = `mcp__${USER_SERVER}__ask`;

export const ASK_MAIN = `mcp__${USER_SERVER}__ask_main`;

/** What the agent asks, for the card. */
export function questionIn(input: Record<string, unknown>): { question: string; choices: { label: string; note: string | null }[]; several: boolean } {
  const choices = typeof input.choices === "string" ? input.choices.split("\n").map((c) => c.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim()).filter(Boolean) : [];
  const all = new Map(choices.map((c) => {
    const [label = "", ...note] = c.split(" | ");
    return [label.trim(), note.join(" | ").trim() || null] as const;
  }));
  return { question: String(input.question ?? "").trim(), choices: [...all].map(([label, note]) => ({ label, note })), several: String(input.several ?? "").trim().toLowerCase() === "yes" };
}
/** The call with the user's answer in it. Whatever Claude wrote there itself is gone. */
export const withAnswer = (input: Record<string, unknown>, answer: string): Record<string, unknown> => ({ question: input.question, answer });

/**
 * One way to ask for the chat's agent and its helpers: Claude Code's own takes ten times the words and is not there for
 * helpers. The question is shown when Claude asks to use this tool: a yes comes with `answer` in its input, and all that is left here is to hand it over. `more` = the chat's own tools.
 */
export function userServer({ ask, more, askMain }: { ask: boolean; more: readonly OwnTool[]; askMain?: AskMain | undefined }): McpSdkServerConfigWithInstance {
  return ownServer(USER_SERVER, [ASK, ...(ask ? [askTheMain(askMain)] : []), ...more]);
}

export const ASK: OwnTool = {
  name: "ask",
  about: "Ask the user one question and wait for the answer. Use it when you need an OK, or for something that changes the result and only the user knows. Don't use it for what the code can tell you or what has a sensible default: decide that and mention it. The user may not have seen your work, so say in a sentence or two what it is about. They can always write their own answer.",
  always: true,
  takes: { question: "The question, in plain words" },
  mayTake: { choices: "Two to four answers to pick from, one per line, the one you would pick first. Behind each \" | \" and what it means for the user. Leave it out when there is nothing to pick from", several: '"yes" = more than one may be picked' },
  run: async ({ answer }) => (answer === undefined || answer.trim() === "" ? "The user gave no answer. Don't guess: say what you still need to know." : `The user answered:\n${answer.trim()}`),
};

/** Hands a helper's question to the main agent. Resolves with what the helper reads. `waits` = until there is an answer, or it takes too long. */
export type AskMain = (callId: string, question: string, waits: boolean) => Promise<string>;

/** For when the main agent can't be told now: the question stands in this call, and goes along with the helper's answer (`HelperDesk`). */
export const KEPT = "Kept. Go on with everything that doesn't depend on it. Then hand back your answer: what is done, and what waits for this. The main agent gets the question with it, and wakes you with the answer; you go on from there and still know all you know now. If the rest can't wait, take what you would take and say so.";

const askTheMain = (ask?: AskMain): OwnTool => ({
  name: "ask_main",
  about: "Only for an agent that another one started: ask the main agent something it may know or decide, like what was agreed or which of two ways fits the rest of the work. It gets the question right away. You wait for the answer, a few minutes at most, or you go on and get it beside a later step.",
  takes: { question: "One question, with what you need to know to answer it, and what you would take" },
  mayTake: { wait: '"no" = go on with other work until the answer comes. Leave it out when you can do nothing without it' },
  run: async ({ question, wait }, callId) => (ask === undefined || callId === undefined ? KEPT : ask(callId, question!, wait?.trim().toLowerCase() !== "no")),
});
