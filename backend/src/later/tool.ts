import { randomUUID } from "node:crypto";
import { AGENT_MOST, clock, dayKey, laterLine, MIN_MINUTES, type Repeat, type Until, USUAL_TIMES } from "../../../shared/later.ts";
import { AppError } from "../lib/errors.ts";
import { USER_SERVER } from "../tools/askUser.ts";
import { OwnToolError, type OwnTool } from "../tools/ownServer.ts";
import { type Laters, MOST_IN_A_ROW } from "./laters.ts";

export const LATER = `mcp__${USER_SERVER}__later`;
export const LATER_LINE = `${LATER}: be woken in this chat later, once or again and again. Only when the user asks for waiting or repeating, or something you started needs watching.`;

const NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const HOW = `Wakes you in this chat later: end your answer, and at that time you get "then" as a message, with the reason and what you said the last time. Never wait with sleep or a loop instead.
Use it only when the user asked for something later or repeated ("look again in 20 minutes", "every morning"), or something you started needs watching. Not to go on with work you can do now.
- Once: \`in_minutes\`, or \`at\`.
- Again and again: \`every_minutes\` (${MIN_MINUTES} or more), or \`days\` with \`at\` as a time of day. It ends after \`times\` (${USUAL_TIMES} when you say nothing) or on \`last_day\`.
- \`remove\`: the number of one you set, once it is no longer needed.
- Nothing at all: the list.
At most ${AGENT_MOST} at once. The user sees each as a line above the message field and can change or remove it. It works only while the app runs and the Mac is awake. You have the same rights then as now. Tell the user in one sentence what you set.`;

interface Given {
  then?: string;
  why?: string;
  in_minutes?: number;
  at?: string;
  every_minutes?: number;
  days?: string[];
  times?: number;
  last_day?: string;
  remove?: number;
}

export function laterTool(laters: Laters, threadId: string): OwnTool {
  const mine = () => laters.list(threadId).filter((l) => l.by === "agent");
  const listed = () => {
    const all = laters.list(threadId);
    if (all.length === 0) return "Nothing is planned in this chat.";
    let n = 0;
    return all.map((l) => `${l.by === "agent" ? `${++n}.` : "Set by the user:"} ${laterLine(l, laters.now())}. ${JSON.stringify(l.text.slice(0, 200))}`).join("\n");
  };
  return {
    name: "later",
    about: HOW,
    takes: {},
    shape: {
      type: "object",
      properties: {
        then: { type: "string", description: "What to do then, complete: what to look at and how, and what the user wants to hear" },
        why: { type: "string", description: "Why, in a few plain words for the user, for example: see whether the deploy is through" },
        in_minutes: { type: "number" },
        at: { type: "string", description: 'Once: "2026-12-23T15:30", in the time of this computer. With days: "09:00"' },
        every_minutes: { type: "number" },
        days: { type: "array", items: { type: "string", enum: NAMES } },
        times: { type: "number" },
        last_day: { type: "string", description: '"2026-12-30"' },
        remove: { type: "number" },
      },
    },
    run: async (raw) => {
      const g = raw as unknown as Given;
      if (g.remove !== undefined) {
        const row = mine()[g.remove - 1];
        if (!row) throw new OwnToolError(`There is no number ${g.remove} of yours. ${listed()}`);
        laters.remove(threadId, row.id);
        return `Removed. ${listed()}`;
      }
      if (g.then === undefined && g.in_minutes === undefined && g.at === undefined && g.every_minutes === undefined && g.days === undefined) return listed();
      if (!g.then?.trim() || !g.why?.trim()) throw new OwnToolError("Say what to do then (`then`) and the reason (`why`).");
      if (mine().length >= AGENT_MOST) throw new OwnToolError(`${AGENT_MOST} are set already. Remove one first, or put it together with one of them:\n${listed()}`);
      if (laters.wokenSince(threadId) >= MOST_IN_A_ROW) throw new OwnToolError(`You woke yourself ${MOST_IN_A_ROW} times since the user last wrote. Stop here: tell the user how it stands and ask whether to go on.`);
      try {
        const row = laters.add({ id: randomUUID(), threadId, by: "agent", text: g.then, why: g.why.slice(0, 200), when: whenOf(g, laters.now()) });
        return `Set. The user sees: "${laterLine(row, laters.now())}". It is ${clock(laters.now())} on ${dayKey(laters.now())} now. End your answer; don't wait.`;
      } catch (err) {
        throw err instanceof AppError ? new OwnToolError(err.message) : err;
      }
    },
  };
}

function whenOf(g: Given, now: Date): unknown {
  const kinds = [g.in_minutes, g.every_minutes, g.days ?? g.at].filter((x) => x !== undefined).length;
  if (kinds !== 1) throw new OwnToolError("Give one of these: `in_minutes`, `at`, `every_minutes`, or `days` with `at`.");
  if (g.in_minutes !== undefined) {
    if (!(g.in_minutes >= 1)) throw new OwnToolError("The shortest is in 1 minute.");
    return { at: new Date(now.getTime() + g.in_minutes * 60_000).toISOString() };
  }
  const until: Until = g.last_day !== undefined ? { kind: "day", day: g.last_day } : { kind: "times", n: g.times ?? USUAL_TIMES };
  if (g.every_minutes !== undefined) {
    const repeat: Repeat = g.every_minutes % 60 === 0 ? { kind: "every", n: g.every_minutes / 60, unit: "hours" } : { kind: "every", n: g.every_minutes, unit: "minutes" };
    return { repeat, until };
  }
  if (g.days !== undefined) return { repeat: { kind: "weekdays", days: g.days.map((d) => NAMES.indexOf(String(d).slice(0, 3).toLowerCase())), at: g.at }, until };
  return { at: g.at };
}
