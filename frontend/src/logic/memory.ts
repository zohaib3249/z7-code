import type { MemoryFact, MemoryLevel, MemoryPriority } from "../../../shared/protocol.ts";

/** Where one can hold, as the user picks it. */
export interface MemoryPlace {
  level: MemoryLevel;
  owner: string | null;
  title: string;
}
export const placeKey = ({ level, owner }: Pick<MemoryPlace, "level" | "owner">) => `${level}:${owner ?? ""}`;
export const EVERY_REPO: MemoryPlace = { level: "app", owner: null, title: "Every repo" };

export const WHEN: Record<MemoryPriority, string> = {
  always: "Every new chat is told this.",
  important: "New chats are told this as long as there is room.",
  needed: "Agents find this when a message or a task is about it.",
};

/** Every word is somewhere in it. */
export function factFits(f: Pick<MemoryFact, "topic" | "text">, typed: string): boolean {
  const all = `${f.topic} ${f.text}`.toLowerCase();
  return typed.toLowerCase().split(/\s+/).every((w) => all.includes(w));
}

/** A decision as something to remember: what was open becomes what it is about. */
export function fromDecision(question: string, answer: string): { topic: string; text: string } {
  const topic = question.replace(/\?+\s*$/, "").trim();
  const text = `${question.trim()} ${answer.trim()}`;
  return { topic: topic.length > 80 ? `${topic.slice(0, 79)}…` : topic, text: text.length > 400 ? answer.trim().slice(0, 400) : text };
}
