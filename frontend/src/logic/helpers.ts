import type { HelperLine, HelperNote, HelperPayload, Item, Thread } from "../../../shared/protocol.ts";
import { PROVIDERS, whoAnswers } from "../../../shared/providers.ts";
import { STATE } from "../../../shared/states.ts";
import { tookText } from "./auto.ts";
import { lettersOf } from "./letters.ts";
import { timeline, type TimelineRow } from "./timeline.ts";
import { tokensText } from "./tokens.ts";

export const HELPER_STATE: Record<HelperLine["state"], string> = { working: STATE.working, needs: STATE.needs, done: STATE.finished, failed: STATE.failed, stopped: STATE.stopped };
export const isWorking = ({ state }: Pick<HelperLine, "state">): boolean => state === "working" || state === "needs";

/** One agent, with every time it worked: resumed is no new one. The first time comes first. */
export type OneAgent<H extends HelperLine = HelperLine> = H & { times: H[] };

/** Its id and how it stands are those of the newest time; time, tokens, cost and files are of all. Where it was started is the first time. */
export function oneEach<H extends HelperLine>(all: readonly H[]): OneAgent<H>[] {
  const roots = new Map<string, string>();
  const groups = new Map<string, H[]>();
  for (const h of all) {
    // The time before can be in another message. Then those after it still belong together.
    const root = h.before === null ? h.id : (roots.get(h.before) ?? h.before);
    roots.set(h.id, root);
    groups.set(root, [...(groups.get(root) ?? []), h]);
  }
  const ids = new Map<string, string>();
  const ones = [...groups.values()].map((group): OneAgent<H> => {
    const taken = group.filter((h) => !h.refused);
    const times = taken.length > 0 ? taken : group;
    const [first, last] = [times[0]!, times.at(-1)!];
    for (const h of group) ids.set(h.id, last.id);
    const sum = (of: "tokens" | "dollars") => (times.every((h) => h[of] === null) ? null : times.reduce((n, h) => n + (h[of] ?? 0), 0));
    return { ...last, parentId: first.parentId, startedAt: first.startedAt, tokens: sum("tokens"), dollars: sum("dollars"), files: [...new Set(times.flatMap((h) => h.files))], times };
  });
  const place = new Map(all.map((h, i) => [h.id, i]));
  return ones.map((o) => ({ ...o, parentId: o.parentId === null ? null : (ids.get(o.parentId) ?? o.parentId) })).sort((a, b) => place.get(a.id)! - place.get(b.id)!);
}

/** `id` = any of its times. */
export function oneOf(all: readonly HelperLine[], id: string): OneAgent | null {
  const ones = oneEach(all);
  const has = (time: string | null | undefined) => ones.find((o) => o.times.some((t) => t.id === time));
  return has(id) ?? has(all.find((h) => h.id === id)?.before) ?? null;
}

/** Those that work first, then the newest. What an agent started stands right under it. */
export function inTree(lines: readonly HelperLine[]): { helper: OneAgent; by: OneAgent | null; depth: number }[] {
  const all = oneEach(lines);
  const busy = (h: HelperLine): boolean => isWorking(h) || all.some((k) => k.parentId === h.id && busy(k));
  const under = (by: OneAgent | null, depth: number): ReturnType<typeof inTree> => {
    const mine = all.filter((h) => h.parentId === (by?.id ?? null));
    return [...mine.filter(busy), ...mine.filter((h) => !busy(h)).reverse()].flatMap((helper) => [{ helper, by, depth }, ...under(helper, depth + 1)]);
  };
  return under(null, 0);
}

/** Another program than Claude: there the team is one agent that does the work itself, so it goes by its name. */
export const isAnother = (who: string): boolean => who !== PROVIDERS.claude;

/** What the chat's own agent is called in the list under the message box. */
export function mainAgent({ agentType, agentSnapshot, model }: Pick<Thread, "agentType" | "agentSnapshot" | "model">): string {
  const who = whoAnswers(model);
  if (agentType === "lead") return isAnother(who) ? who : "Team";
  return agentSnapshot?.title ?? who;
}

/** What it does, or what it was resumed for. */
export function taskText({ task, woken = false, times }: { task: string; woken?: boolean; times?: readonly HelperLine[] }): string {
  const again = times?.filter((t) => t.woken).length ?? Number(woken);
  return again === 0 ? task : again === 1 ? `Resumed: ${task}` : `Resumed ${again} times, last: ${task}`;
}

/** "3 min, 12.4k tokens". `now` null = nobody knows if it still works, so no time for one that did. */
export function usedText(h: Pick<HelperLine, "state" | "startedAt" | "endedAt" | "tokens"> & { times?: readonly HelperLine[] }, now: number | null): string {
  // What lies between two times is no work.
  const took = (h.times ?? [h]).map((t) => {
    const end = t.endedAt !== null ? Date.parse(t.endedAt) : isWorking(t) ? now : null;
    // The clock of the page may stand a moment before it began.
    return end === null ? null : Math.max(0, end - Date.parse(t.startedAt));
  });
  const known = took.filter((ms) => ms !== null);
  return [known.length === 0 || (now === null && isWorking(h)) ? null : tookText(known.reduce((sum, ms) => sum + ms, 0)), h.tokens === null ? null : tokensText(h.tokens)].filter(Boolean).join(", ");
}

/** Under what the user wrote to an agent. */
export function noteText({ state }: Pick<HelperNote, "state">, works: boolean): string {
  if (state === "read") return "Read";
  if (state === "passed on") return "It was done already, so the main agent got this to resume it";
  return works ? "Sent. It reads this at its next step" : "Not read yet";
}

/** What stands in the box, and what happens with it. */
export function boxText({ title, state, asked = [], stopping = false }: Pick<HelperLine, "title" | "state"> & Partial<Pick<HelperLine, "asked">> & { stopping?: boolean }): { hint: string; send: string } {
  if (stopping) return { hint: `${title} is being stopped. Your message goes to the main agent, in the chat.`, send: "Send to the main agent" };
  if (state === "needs") return { hint: `${title} waits for your answer above. It reads a message at the step after that.`, send: "Send" };
  if (state === "working" && asked.some((a) => a.waits)) return { hint: "It waits for the main agent. It reads your message right away and goes on.", send: "Send" };
  if (state === "working") return { hint: "It reads this at its next step. If it is done before that, it is resumed with it.", send: "Send" };
  return { hint: `${title} ${state === "stopped" ? "was stopped" : state === "failed" ? "broke off" : "is done"}. Write to it, and the main agent resumes it with your message. It still knows all it read and did.`, send: "Resume" };
}

const lifted = new WeakMap<Item, Item>();
/** As one of the main agent. The same step stays the same thing, so only what is new in a long list is drawn again. */
function onTop(i: Item): Item {
  let top = lifted.get(i);
  if (!top) lifted.set(i, (top = { ...i, parentItemId: null }));
  return top;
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
  const all = items.filter((i) => letters.get(i.id)?.agent === id || i.parentItemId === id || below.has(i.parentItemId ?? "") || asks(i)).map((i) => (i.parentItemId === id ? onTop(i) : i));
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
