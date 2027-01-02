import { type ModelOption, type ProviderId, PROVIDERS, providerOf } from "../../../shared/providers.ts";
import type { ClaudeWindow } from "../../../shared/limits.ts";

/** What is used of one program's plan: its fullest limit. Left out of `Rooms` = not known. */
export interface Room {
  /** 0 to 100, over 100 when more than the plan is used. */
  percent: number;
  /** Which limit that is: "5-hour limit". */
  name: string;
  resetsAt: string | null;
}
export type Rooms = Partial<Record<ProviderId, Room>>;

/** From this much on a program is not picked for new work. */
export const FULL = 95;
/** From this much on it is said to be nearly used up. */
const NEARLY = 80;

/** The fullest of the limits that are known. */
export function roomOf(windows: readonly ClaudeWindow[]): Room | null {
  let most: Room | null = null;
  for (const w of windows) if (w.percent !== null && (most === null || w.percent > most.percent)) most = { percent: w.percent, name: w.name, resetsAt: w.resetsAt };
  return most;
}

export const isFull = (rooms: Rooms, model: string): boolean => (rooms[providerOf(model)]?.percent ?? 0) >= FULL;

const hhmm = (at: string): string => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** One line about a program's plan, for an agent. */
export function roomText(provider: ProviderId, room: Room | undefined): string {
  if (room === undefined) return `${PROVIDERS[provider]}: not known how much is used`;
  const when = room.resetsAt === null ? "" : `, it starts anew at ${hhmm(room.resetsAt)}`;
  const word = room.percent >= FULL ? "used up, don't pick it" : room.percent >= NEARLY ? "nearly used up" : "room left";
  return `${PROVIDERS[provider]}: ${Math.round(room.percent)}% of its ${room.name.toLowerCase()} used (${word}${when})`;
}

/** What a model is good at, by its name. Empty = nothing to say. */
export function fitOf(model: Pick<ModelOption, "id" | "label">): string {
  const name = `${model.id} ${model.label}`.toLowerCase();
  if (/haiku|mini|nano|flash|lite|fast|small/.test(name)) return "quick simple parts: look-ups, small edits, summaries";
  if (/opus|fable|mythos|\bo3\b|-pro\b| pro\b|ultra|max/.test(name)) return name.includes("gemini") ? "reading a lot at once: many or big files" : "the hardest parts: plans, tricky bugs, reviews";
  if (/codex|gpt-5/.test(name)) return "coding and tests, long careful changes";
  if (/sonnet/.test(name)) return "everyday coding";
  if (/gemini/.test(name)) return "reading a lot at once: many or big files";
  if (/grok/.test(name)) return "quick answers and small changes";
  return "";
}

/** For an agent that picks who works on what: how much each program has left and what its models are good at. */
export function roomsText(rooms: Rooms, models: readonly ModelOption[]): string {
  const programs = [...new Set(models.filter((m) => !m.hidden).map((m) => m.provider))];
  if (programs.length === 0) return "";
  return [
    "How much of each program's plan was used when this chat opened (call plan_limits for the numbers now):",
    ...programs.map((p) => `- ${roomText(p, rooms[p])}`),
    "Pick by the part: the hardest parts to the strongest model, simple parts to a quick one, and never a program whose plan is used up. Spread big work over programs that have room.",
  ].join("\n");
}

/** The best model to go on with when `from`'s program is used up: the user's pick when it has room, else the strongest with the most room. */
export function goOnWith(models: readonly ModelOption[], rooms: Rooms, from: ProviderId, pick: string | null): ModelOption | null {
  const picked = pick === null ? undefined : models.find((m) => m.id === pick && m.provider !== from && !isFull(rooms, m.id));
  // Models of the user's own API cost money for each answer: only when picked.
  const can = models.filter((m) => !m.hidden && m.provider !== from && m.provider !== "api" && !isFull(rooms, m.id));
  if (picked) return picked;
  const strong = (m: ModelOption) => (fitOf(m).startsWith("quick") ? 0 : fitOf(m).startsWith("the hardest") ? 2 : 1);
  const left = (m: ModelOption) => 100 - (rooms[m.provider]?.percent ?? 50);
  return [...can].sort((a, b) => strong(b) - strong(a) || left(b) - left(a))[0] ?? null;
}
