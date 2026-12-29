import { PLAIN_TABS, type SideTab } from "./route.ts";

/** Tabs that are one word each: as many as their letters leave room for, the open one always. `width` = without the edges. */
export function shownWords<T extends { id: string; text: string; /** It has a cross. */ closes?: boolean }>(all: readonly T[], open: string, width: number): { shown: readonly T[]; hidden: readonly T[] } {
  const wide = (t: T) => t.text.length * 6.6 + 18 + (t.closes ? 22 : 0);
  const sum = (some: readonly T[]) => some.reduce((n, t) => n + wide(t), 0);
  if (sum(all) <= width) return { shown: all, hidden: [] };
  const room = width - 70;
  const inside = new Set(all.filter((t) => t.id === open));
  for (const t of all) {
    if (inside.has(t)) continue;
    if (sum([...inside]) + wide(t) > room) break;
    inside.add(t);
  }
  return { shown: all.filter((t) => inside.has(t)), hidden: all.filter((t) => !inside.has(t)) };
}

/** In the order they stand. */
export const TABS: readonly SideTab[] = ["steps", "checklist", "agents", "resources", "plan", "decisions", "changes", "map", "preview", "pull", "workflows", "artifacts"];
/** What is looked at first when the way of working says nothing better. */
const FIRST: readonly SideTab[] = ["steps", "changes", "plan", "artifacts", "agents", "checklist", "decisions", "pull", "resources"];
export type Filled = Partial<Readonly<Record<SideTab, boolean>>>;

export interface InChat {
  /** Without a repo of its own. */
  plain: boolean;
  /** It works in other repos too. */
  parts: boolean;
  /** Only a folder, without git: there are no pull requests. */
  noGit: boolean;
  /** The repo has a page that can be started. */
  page: boolean;
  /** The repo has workflows. */
  flows: boolean;
  /** Where this chat has something. */
  filled: Filled;
  /** What the user opened with "+". */
  opened: readonly SideTab[];
  /** Named in the address. */
  asked: SideTab | null;
}

/** The tabs beside a chat, and what "+" offers. `closes` = it is only there because it was opened. */
export function sideTabs({ plain, parts, noGit, page, flows, filled, opened, asked }: InChat): { tabs: { id: SideTab; closes: boolean }[]; more: SideTab[] } {
  const can = (id: SideTab) => (id === "steps" ? filled.steps === true : id === "workflows" ? flows : plain ? PLAIN_TABS.includes(id) || (parts && (id === "changes" || id === "map" || id === "pull")) : id !== "pull" || !noGit);
  const stays = (id: SideTab) => filled[id] === true || id === "changes" || id === "map" || id === "workflows" || (id === "preview" && page);
  const all = TABS.filter(can);
  const shown = all.filter((id) => stays(id) || opened.includes(id) || asked === id);
  return { tabs: shown.map((id) => ({ id, closes: !stays(id) })), more: all.filter((id) => !shown.includes(id)) };
}

/** The one that is open. `was` = the one the page picked before: what comes later does not take its place. Null = there is none. */
export function openTab({ tabs, filled, asked, was, first }: { tabs: readonly { id: SideTab }[]; filled: Filled; asked: SideTab | null; was: SideTab | null; first: SideTab }): SideTab | null {
  const there = (id: SideTab | null): id is SideTab => id !== null && tabs.some((t) => t.id === id);
  if (there(asked)) return asked;
  for (const id of [was, first, ...FIRST]) if (there(id) && filled[id]) return id;
  return there("changes") ? "changes" : (tabs[0]?.id ?? null);
}
