import type { RawEntry } from "../../../shared/context.ts";

export const ROLES = { all: "All", system: "System", user: "User", assistant: "Assistant", tool: "Tools" } as const;
export type Shows = keyof typeof ROLES;

/** A call and what came back belong together under "Tools". */
export function fits(e: RawEntry, shows: Shows, words: string): boolean {
  const role = shows === "all" || e.role === shows || (shows === "tool" && e.what.startsWith("Calls "));
  const text = `${e.what}\n${e.text}`.toLowerCase();
  return role && words.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w));
}

export const sizeText = (letters: number): string => (letters === 1 ? "1 letter" : letters < 1_000 ? `${letters} letters` : letters < 1_000_000 ? `${(letters / 1_000).toFixed(letters < 10_000 ? 1 : 0)}k letters` : `${(letters / 1_000_000).toFixed(1)}M letters`);
