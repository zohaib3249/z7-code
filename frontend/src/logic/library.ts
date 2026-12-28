import type { LookItem, Runs } from "../../../shared/protocol.ts";

const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
/** "14 skills, 2 scripts and 1 MCP server" */
export function countOf({ skills, tools, runs }: { skills: readonly unknown[]; tools: readonly unknown[]; runs?: Runs | undefined }): string {
  const all = ([[skills, "skill"], [runs?.agents ?? [], "agent"], [runs?.scripts ?? [], "script"], [runs?.commands ?? [], "command"], [tools, "MCP server"]] as const).flatMap(([some, what]) => (some.length > 0 ? [n(some.length, what)] : []));
  if (all.length === 0) return runs && runs.hooks.length > 0 ? "programs that start by themselves" : "nothing that is used here";
  return [all.slice(0, -1).join(", "), all.at(-1)].filter(Boolean).join(" and ");
}

/** It starts programs on this computer, so it is only on when the user said so. */
export const startsPrograms = ({ tools, runs }: { tools: readonly unknown[]; runs: Runs }): boolean => tools.length + runs.scripts.length + runs.commands.length + runs.hooks.length > 0;

/** What it may do on this computer, one line for each kind. Said before it is added and before it is switched on. */
export function mayDo({ tools, runs }: { tools: readonly string[]; runs: Runs }): string[] {
  const names = (some: Runs["scripts"]) => some.map((s) => s.name).join(", ");
  const reads = runs.scripts.filter((s) => !s.changes);
  const changes = runs.scripts.filter((s) => s.changes);
  const online = [...runs.scripts.filter((s) => s.internet).map((s) => s.name), ...runs.commands.filter((c) => c.internet).map((c) => `/${c.name}`), ...(runs.hooks.length > 0 ? ["Programs that start by themselves"] : [])];
  const list = runs.hooks.length > 1 ? `${runs.hooks.slice(0, -1).join(", ")} and ${runs.hooks.at(-1)}` : runs.hooks[0];
  return [
    reads.length > 0 && `Agents run ${names(reads)} without asking you. ${reads.length === 1 ? "It reads" : "They read"} the chat’s folder and can’t change it.`,
    changes.length > 0 && `Agents run ${names(changes)}, which can change files of the chat. You are asked first, unless the chat may do everything.`,
    runs.commands.length > 0 && `You can run ${runs.commands.map((c) => `/${c.name}`).join(", ")}${runs.commands.some((c) => c.changes) ? ", which can change files of the chat" : ""}.`,
    list !== undefined && `Programs start by themselves ${list}. They read the chat’s folder and can stop a step, and can’t change files.`,
    tools.length > 0 && `The MCP server${tools.length === 1 ? "" : "s"} ${tools.join(", ")} run${tools.length === 1 ? "s" : ""} with the same rights as you.`,
    online.length > 0 && `${online.join(", ")} can use the internet, so what they read could be sent somewhere.`,
    runs.settings.length > 0 && `It asks you for: ${runs.settings.join(", ")}. Only its own programs get that.`,
  ].filter((l) => l !== false);
}

/** Every word stands somewhere in it; those with it in the name come first. */
export function searchItems(items: readonly LookItem[], query: string): LookItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  const fits = items.filter((i) => words.every((w) => `${i.title} ${i.about} ${i.skills?.join(" ") ?? ""}`.toLowerCase().includes(w)));
  const named = (i: LookItem) => words.every((w) => i.title.toLowerCase().includes(w));
  return [...fits.filter(named), ...fits.filter((i) => !named(i))];
}
