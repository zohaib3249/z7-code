import type { LookItem } from "../../../shared/protocol.ts";

const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
/** "14 skills and 1 MCP server" */
export const countOf = ({ skills, tools }: { skills: readonly unknown[]; tools: readonly unknown[] }): string => [skills.length > 0 ? n(skills.length, "skill") : "", tools.length > 0 ? n(tools.length, "MCP server") : ""].filter(Boolean).join(" and ") || "nothing that is used here";

/** Every word stands somewhere in it; those with it in the name come first. */
export function searchItems(items: readonly LookItem[], query: string): LookItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  const fits = items.filter((i) => words.every((w) => `${i.title} ${i.about} ${i.skills?.join(" ") ?? ""}`.toLowerCase().includes(w)));
  const named = (i: LookItem) => words.every((w) => i.title.toLowerCase().includes(w));
  return [...fits.filter(named), ...fits.filter((i) => !named(i))];
}
