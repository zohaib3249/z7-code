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

/** Many small parts that belong together, under one line. */
export interface Group {
  name: string;
  entries: RawEntry[];
}

/** In the order the model gets them: instructions, tools, then what was said. What stands alone stays a line of its own. */
export function grouped(entries: readonly RawEntry[]): (RawEntry | Group)[] {
  const some = (start: string) => entries.filter((e) => e.id.startsWith(start));
  const rest = entries.filter((e) => !/^(prompt|app|tool):/.test(e.id));
  const out: (RawEntry | Group)[] = [];
  if (some("prompt:").length > 0) out.push({ name: "Claude Code’s own instructions", entries: some("prompt:") });
  out.push(...some("app:"));
  if (some("tool:").length > 0) out.push({ name: "Tools it can use", entries: some("tool:") });
  for (let i = 0; i < rest.length; ) {
    let to = i;
    while (rest[to]?.role === "system") to++;
    if (to - i > 1) out.push({ name: "Notes put in along the way", entries: rest.slice(i, to) });
    else out.push(rest[i]!);
    i = to - i > 1 ? to : i + 1;
  }
  return out;
}
