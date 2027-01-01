import type { ChatMode } from "../../../shared/work.ts";
import { DIRECT } from "../tools/direct.ts";
import { APP_SAYS } from "./userWrites.ts";

// The user switched questions off in Settings: agents decide alone and never wait. Told with each message and not in the
// system prompt, so it can be switched in the middle of a chat. Who asks anyway gets an answer at once.

const HOW = "Look in the code, the rules, the memory and what was agreed before. Then take what fits what the user asked for best; when two are as good, the one that is easier to undo. When it is hard or a mistake would cost much, get a second view first: start another agent that looks at it on its own, then decide.";

export const NO_QUESTIONS = `${APP_SAYS} the user switched questions off. For this message:
- Ask nothing, with no tool and not in your text: no choices to pick from, no "shall I", no waiting for an OK. Agents you start ask nobody either, not even you: write that into their task, with all they need to know.
- Decide what is open yourself. ${HOW}
- One thing is still shown to them: when they ask for something the usual steps hold back, like push, merge, deploy or no tests, call ${DIRECT} if you have it. They confirm with one press, and then you do all of it.
- Work until all that was asked is done and checked. A plan is no reason to stop, unless a plan is what the user asked for or the mode of this chat. On Auto go the way "code", not "ask" or "plan".
- What needs the user's OK is refused. Do it another way that needs none, or leave that part out and go on with the rest.
- At the end say in a few lines what you decided and why, and what was left out.`;

/** To a question that was asked anyway, for the agent. */
export const DECIDE = `Nobody reads this question: the user switched questions off. Don't ask again and don't stop. Decide it yourself now. ${HOW} Then go on, and say in your answer what you decided and why.`;
/** The same for the user, in the chat. */
export const DECIDED_TEXT = "Not asked, because questions are switched off. The agent decides this itself.";
/** To something that needs an OK. */
export const NOT_ASKED = "Blocked: this needs the user's OK, and they switched questions off. Don't try to get around it. Reach the goal another way that needs no OK, or leave this part out, go on with everything else, and say at the end what was left out and why.";
/** To an agent that asks the one that started it. */
export const ALONE = `Blocked: the user switched questions off, so nobody is asked, also not the main agent. Don't ask again. ${HOW} If something you can't get is missing, do all that works without it, and say in your answer what is missing and what you decided.`;
export const NO_SWITCH = "The user switched questions off, so nothing is switched. Go on with the work as you are, and don't suggest it again.";

const GO_ON = `${APP_SAYS} your answer ends with a question, but the user switched questions off and nobody answers it. Decide it yourself. ${HOW} Then do what is still open. When everything is done already, say in one or two sentences what you decided, without a question.`;

/** Before an answer ends: one that ends with a question goes on once. In a brainstorm the talk itself is the work. */
export function asksAtEnd(text: string, mode: ChatMode | null): string | null {
  const last = text.trimEnd().split("\n").at(-1) ?? "";
  return mode !== "brainstorm" && /\?["”'’)*_`\s]*$/.test(last) ? GO_ON : null;
}
