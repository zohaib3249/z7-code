import type { HelperLine, HelperNote, HelperPayload, Item, Thread } from "../../../shared/protocol.ts";
import { PROVIDERS, whoAnswers } from "../../../shared/providers.ts";
import { STATE } from "../../../shared/states.ts";
import { tookText } from "./auto.ts";
import { lettersOf } from "./letters.ts";
import { timeline, type TimelineRow } from "./timeline.ts";
import { tokensText } from "./tokens.ts";

export const HELPER_STATE: Record<HelperLine["state"], string> = { working: STATE.working, needs: STATE.needs, done: STATE.finished, failed: STATE.failed, stopped: STATE.stopped };
export const isWorking = ({ state }: Pick<HelperLine, "state">): boolean => state === "working" || state === "needs";

/** Those that work first, then the newest. What an agent started stands right under it. */
export function inTree(all: readonly HelperLine[]): { helper: HelperLine; by: HelperLine | null; depth: number }[] {
  const busy = (h: HelperLine): boolean => isWorking(h) || all.some((k) => k.parentId === h.id && busy(k));
  const under = (by: HelperLine | null, depth: number): ReturnType<typeof inTree> => {
    const mine = all.filter((h) => h.parentId === (by?.id ?? null));
    return [...mine.filter(busy), ...mine.filter((h) => !busy(h)).reverse()].flatMap((helper) => [{ helper, by, depth }, ...under(helper, depth + 1)]);
  };
  return under(null, 0);
}

/** Only Claude starts other agents here: every other program works alone. */
export const worksAlone = (who: string): boolean => who !== PROVIDERS.claude;

/** What the chat's own agent is called in the list under the message box. */
export function mainAgent({ agentType, agentSnapshot, model }: Pick<Thread, "agentType" | "agentSnapshot" | "model">): string {
  const who = whoAnswers(model);
  if (agentType === "lead") return worksAlone(who) ? who : "Team";
  return (agentSnapshot as { title?: string } | null)?.title ?? who;
}

/** What it does, or what the main agent woke it for. */
export const taskText = ({ task, woken }: { task: string; woken?: boolean }): string => (woken ? `Woken again: ${task}` : task);

/** "3 min, 12.4k tokens". `now` null = nobody knows if it still works, so no time for one that did. */
export function usedText(h: Pick<HelperLine, "state" | "startedAt" | "endedAt" | "tokens">, now: number | null): string {
  const end = h.endedAt !== null ? Date.parse(h.endedAt) : isWorking(h) ? now : null;
  return [end === null ? null : tookText(end - Date.parse(h.startedAt)), h.tokens === null ? null : tokensText(h.tokens)].filter(Boolean).join(", ");
}

/** Under what the user wrote to an agent. */
export function noteText({ state }: Pick<HelperNote, "state">, works: boolean): string {
  if (state === "read") return "Read";
  if (state === "passed on") return "It was done already, so the main agent got this";
  return works ? "Sent. It reads this at its next step" : "Not read yet";
}

/** What stands in the box, and what happens with it. */
export function boxText({ title, state, asked = [], stopping = false }: Pick<HelperLine, "title" | "state"> & Partial<Pick<HelperLine, "asked">> & { stopping?: boolean }): { hint: string; send: string } {
  if (stopping) return { hint: `${title} is being stopped. Your message goes to the main agent, in the chat.`, send: "Send to the main agent" };
  if (state === "needs") return { hint: `${title} waits for your answer above. It reads a message at the step after that.`, send: "Send" };
  if (state === "working" && asked.some((a) => a.waits)) return { hint: "It waits for the main agent. It reads your message right away and goes on.", send: "Send" };
  if (state === "working") return { hint: "It reads this at its next step. If it is done before that, the main agent gets it.", send: "Send" };
  return { hint: `${title} ${state === "stopped" ? "was stopped" : "is done"} and can't read any more. Your message goes to the main agent, in the chat.`, send: "Send to the main agent" };
}

/** One agent's work as a chat, with what the user wrote to it. `items` = what the page has of the whole chat. */
export function helperRows(items: readonly Item[], id: string, notes: readonly HelperNote[], works: boolean): TimelineRow[] {
  const helper = items.find((i) => i.id === id) as Item<HelperPayload> | undefined;
  if (!helper) return [];
  const own = items.filter((i) => i.parentItemId === id);
  const calls = new Set(own.flatMap((i) => i.nativeId ?? []));
  const below = new Set(own.flatMap((i) => (i.type === "subagent" ? i.id : [])));
  const asks = (i: Item) => i.runId === helper.runId && (i.type === "approval_request" || i.type === "user_input_request") && i.nativeId !== null && calls.has(i.nativeId);
  const letters = lettersOf(items);
  // The same call of the main agent stands in the chat too.
  const all = items.filter((i) => letters.get(i.id)?.agent === id || i.parentItemId === id || below.has(i.parentItemId ?? "") || asks(i)).map((i) => (i.parentItemId === id ? { ...i, parentItemId: null } : i));
  // Its last words come once more as its answer.
  const said = all.findLast((i) => i.type === "assistant_message");
  if (said && helper.payload.result !== null && said.text?.trim() === helper.payload.result.trim()) all.splice(all.indexOf(said), 1);
  for (const n of notes) {
    const at = all.findIndex((i) => i.createdAt > n.at);
    const item: Item = { ...helper, id: n.id, type: "user_message", status: "completed", nativeId: null, parentItemId: null, text: n.text, payload: { note: noteText(n, works) }, createdAt: n.at };
    all.splice(at < 0 ? all.length : at, 0, item);
  }
  return timeline(all, [], [], new Map([...letters].map(([at, l]) => [at, l.agent === id ? { ...l, agent: null } : l])));
}

/** An agent by the name of its file, as the user reads it. */
export const agentTitle = (name: string): string => (name === "lead" ? "Team" : name.startsWith("ui-") ? `UI ${name.slice(3).replaceAll("-", " ")}` : `${name.slice(0, 1).toUpperCase()}${name.slice(1).replaceAll("-", " ")}`);
