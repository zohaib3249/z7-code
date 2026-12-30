import { fullName } from "../../../shared/agentNames.ts";
import type { HelperLine, HelperPayload, Item, ToolPayload } from "../../../shared/protocol.ts";

/** What the main agent and one it started wrote to each other. */
export interface Letter {
  from: string;
  to: string;
  text: string;
  /** Whether it is there, or answered. */
  state: string;
  /** Somebody still waits. */
  open: boolean;
  /** The agent, to open it. Null: it is open. */
  agent: string | null;
  at: string;
  asks: boolean;
  /** The question this is the answer to: it stands right under it. */
  answers: string | null;
}

const WRITES = "SendMessage";
const ASKS = "mcp__user__ask_main";
export const MAIN = "Main agent";
export const messageState = (read: boolean, works: boolean): string => (read ? "Read" : works ? "Sent. It reads this at its next step" : "Not read. The agent ended before that");
export const questionState = (answered: boolean, waits: boolean, works: boolean): string => (answered ? "Answered" : waits ? "Waits for the answer" : works ? "No answer yet. It goes on meanwhile" : "No answer yet");

const toolOf = (i: Item) => (i.type === "tool_call" ? (i.payload as ToolPayload) : null);
const isHelper = (i: Item): i is Item<HelperPayload> => i.type === "subagent";

/** By the item it stands in. What woke one that was done is that one's new start, and no letter. */
export function lettersOf(items: readonly Item[]): Map<string, Letter> {
  const out = new Map<string, Letter>();
  const agents = items.filter(isHelper);
  /** Those from before have no name: with its task, when the chat has more of its kind. */
  const nameOf = ({ payload: p }: Item<HelperPayload>) => (p.who ? fullName(p) : agents.some((h) => h.payload.title === p.title && !h.payload.woken && !p.woken && h.payload.task !== p.task) ? `${p.title}, ${p.task}` : p.title);
  /** By agent: what it asked last, while nobody answered. */
  const waiting = new Map<unknown, string>();
  items.forEach((i, at) => {
    const call = toolOf(i);
    if (call === null || i.status === "failed") return;
    const { tool, input, arrived } = call;
    if (tool === WRITES && typeof input.message === "string") {
      const to = items.slice(0, at).findLast((h) => isHelper(h) && h.payload.agentId === input.to) as Item<HelperPayload> | undefined;
      const answers = waiting.get(input.to) ?? null;
      waiting.delete(input.to);
      if (to) out.set(i.id, { at: i.createdAt, asks: false, answers, from: MAIN, to: nameOf(to), text: input.message, state: messageState(arrived === true, to.status === "running"), open: !arrived && to.status === "running", agent: to.id });
    }
    if (tool === ASKS && typeof input.question === "string") {
      const from = items.find((h) => h.id === i.parentItemId && isHelper(h)) as Item<HelperPayload> | undefined;
      const { agentId } = from?.payload ?? {};
      if (!from) return;
      const answered = agentId !== undefined && items.slice(at + 1).some((o) => o.status !== "failed" && ((toolOf(o)?.tool === WRITES && toolOf(o)?.input.to === agentId) || (isHelper(o) && o.payload.woken === true && o.payload.agentId === agentId)));
      const works = from.status === "running";
      if (agentId !== undefined) waiting.set(agentId, i.id);
      out.set(i.id, { at: i.createdAt, asks: true, answers: null, from: nameOf(from), to: MAIN, text: input.question, state: questionState(answered, works && i.status === "running", works), open: !answered && works, agent: from.id });
    }
  });
  return out;
}

/** One line about it, for where there is only room for one: a question that is open, else what was written last. */
export function lastWord({ asked, told, state }: Pick<HelperLine, "asked" | "told" | "state">): string | null {
  const works = state === "working" || state === "needs";
  const open = asked.find((a) => a.answer === null);
  if (open) return `Asks the main agent: ${open.question}`;
  const last = told.at(-1);
  if (last) return `Main agent${last.read ? "" : works ? ", on its way" : ", not read"}: ${last.text}`;
  const done = asked.at(-1);
  return done ? `Main agent answered: ${done.answer}` : null;
}
