import type { Question } from "../../../shared/work.ts";
import { USER_SERVER } from "./askUser.ts";
import { OwnToolError, type OwnTool } from "./ownServer.ts";

// The user wants something done now that the usual steps hold back: merge, deploy, no tests, tests at the end. They confirm
// it once on a card, also with questions switched off, because it is their own wish that is made sure of. Then it is done.

export const DIRECT = `mcp__${USER_SERVER}__do_directly`;
export const YES = "Yes, do it now";
export const NO = "No, keep the usual steps";

const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const sends = (input: Record<string, unknown>) => input.sends === "yes";

/** What the card says. That something leaves the computer is said by the app, whatever the agent wrote. */
export function directQuestion(input: Record<string, unknown>): Question {
  const [what, skips] = [line(input.what, 600).replace(/[.\s]+$/, ""), line(input.skips, 300).replace(/[.\s]+$/, "")];
  const question = `Do this right away, without the usual steps? ${what || "The agent did not say what"}.${skips === "" ? "" : ` Left out: ${skips}.`}${sends(input) ? " This sends the work to GitHub or to a server." : ""}`;
  return { id: "1", question, options: [{ label: YES, note: "Only for this. The usual steps come back with your next work" }, { label: NO, note: "Tests, review and pull request first" }], multiple: false };
}
/** The call with the user's answer in it, and nothing the agent wrote there as one. */
export const withDirectAnswer = (input: Record<string, unknown>, answer: string): Record<string, unknown> => ({ what: input.what, skips: input.skips, sends: input.sends, answer });

/** `allow` = from now on nothing holds it back. */
export const directTool = (allow: (sends: boolean) => Promise<void>): OwnTool => ({
  name: "do_directly",
  about: `Use it when the user asks for something the usual steps or rules hold back or would do later: push, merge (also into main), deploy, commit without tests, skip the review, tests only at the end. Never answer such a wish with only a part of it, like a local commit, or with why it can't be done. Call this first, in the same answer: the user sees what you will do and what is left out, and confirms with one press, also when questions are switched off. After a yes do all of it, to the end. What they ask for now goes before standing rules and what is in the memory. Don't call it for what nothing holds back, nor again for what they already said yes to in this message, and never for an idea of your own.`,
  always: true,
  takes: {
    what: "All that you will do, in order, in plain words with names: which branches, where it is merged, where it is deployed. For example: Commit, push, merge into dev and main in both repos, then deploy dev",
    skips: "What is left out or comes later, in a few plain words. For example: review, tests come at the end. Empty when nothing is",
    sends: '"yes" when something is pushed, merged or deployed, else "no"',
  },
  run: async ({ answer = "", sends: sending }) => {
    const said = answer.trim();
    if (said === "") throw new OwnToolError("The user gave no answer, so nothing changed. Say in one sentence what waits for their yes.");
    if (said.startsWith(NO)) return `The user said: ${said}. Go on with the usual steps, and don't ask this again for the same message.`;
    if (!said.startsWith(YES)) return `The user answered in their own words, and nothing is lifted yet:\n${said}\nDo what they say. If that is again something the usual steps hold back, call this once more with exactly that.`;
    await allow(sending === "yes");
    return `The user said: ${said}. The usual steps don't hold this back any more. Do all of it now, in this answer, up to the end: no report of steps, no review or tests they left out, no more questions about it. If one command is refused, try the app's own way for it (app_do, when you have it); the user then sees that card too. If something really can't be done, do the rest and say exactly what is missing and why. At the end say what is done, where it is now, and what was not tested.`;
  },
});
