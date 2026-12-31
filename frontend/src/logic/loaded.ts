import type { Item, Run } from "../../../shared/protocol.ts";
import type { LaterMark } from "../../../shared/later.ts";
import type { ThreadData } from "../rpc/threadStore.ts";
import { GOES_ON } from "./checked.ts";
import { lettersOf } from "./letters.ts";
import { timeline, type TimelineRow } from "./timeline.ts";

// Of a long chat only the newest part is here. What is told about that part has to be right all the same.

/** Position of what can't be here: nothing is whole yet. */
export const NOTHING = Number.MAX_SAFE_INTEGER;

interface Here {
  items: readonly Item[];
  runs: readonly Run[];
  whole: number;
}

/** All of this answer is here, also what its agents did. */
export function isWhole({ items, runs, whole }: Here, run: Run): boolean {
  if (whole === 0) return true;
  const before = new Set(runs.filter((r) => r.ordinal < run.ordinal).map((r) => r.id));
  return items.some((i) => i.position >= whole && (i.id === run.userItemId || (i.runId !== null && before.has(i.runId))));
}

/** The lowest position the chat can be drawn from with all that is told about each answer being right: where one began that nothing before it belongs to. Null = not here. */
export function beginning(data: Pick<ThreadData, "items" | "runs" | "whole">): number | null {
  const { items, runs, whole } = data;
  if (whole === 0) return 0;
  const first = new Map<string | null, Item>();
  for (const i of items) if (i.position >= whole && !first.has(i.runId)) first.set(i.runId, i);
  const all = runs.filter((r) => r.status !== "queued");
  const at = all.findIndex((run, n) => {
    const item = first.get(run.id);
    const before = all[n - 1];
    if (!item || !isWhole(data, run)) return false;
    // One job, or one stretch of the same way of working, is told as one.
    if (before && (GOES_ON.includes(run.source) || ((run.mode === "brainstorm" || run.mode === "plan") && run.mode === before.mode))) return false;
    // Woken many times with nothing new, that is one line with how often.
    return (item.payload as { later?: LaterMark } | null)?.later === undefined;
  });
  return at < 0 ? null : first.get(all[at]!.id)!.position;
}

/** Everything that is drawn is here, and what it belongs to. */
export function isEnough(data: ThreadData): boolean {
  const from = beginning(data);
  return data.cursor === null || (from !== null && from <= data.from);
}

/** What is here and the agents from further back, which letters name. */
export function withAgents({ items, agents, whole }: Pick<ThreadData, "items" | "agents" | "whole">): readonly Item[] {
  if (agents.length === 0 || whole === 0) return items;
  const here = new Set(items.map((i) => i.id));
  return [...agents.filter((a) => !here.has(a.id)), ...items].sort((a, b) => a.position - b.position);
}

/** The chat as it is drawn: without a gap, so what is here from further back is left out. */
export function rowsOf(data: ThreadData): TimelineRow[] {
  const { items, runs, checkpoints, from, whole } = data;
  return timeline(from === 0 ? items : items.filter((i) => i.position >= from), runs, checkpoints, lettersOf(withAgents(data)), whole);
}
