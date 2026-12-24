import { useSyncExternalStore } from "react";

/** What is picked in the cards of open questions, by the card's id. The message box sends it along. */
const picks = new Map<string, Record<string, string[]>>();
const listeners = new Set<() => void>();
const NONE: Record<string, string[]> = {};
const onChange = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const picksOf = (card: string): Record<string, string[]> => picks.get(card) ?? NONE;

export function pick(card: string, question: string, label: string, multiple: boolean): void {
  const all = picksOf(card);
  const now = all[question] ?? [];
  picks.set(card, { ...all, [question]: now.includes(label) ? now.filter((l) => l !== label) : multiple ? [...now, label] : [label] });
  for (const l of [...listeners]) l();
}

export const usePicks = (card: string): Record<string, string[]> => useSyncExternalStore(onChange, () => picksOf(card));
