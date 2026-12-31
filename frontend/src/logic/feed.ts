import type { FeedRow } from "../../../shared/protocol.ts";
import { HREF } from "./route.ts";

/** `pulls` and `tickets` are all that are open, by repo and board; the others are news. */
export const SHOWS = ["all", "needs", "named", "pulls", "tickets", "archived"] as const;
export type Show = (typeof SHOWS)[number];
/** The tabs. The rest is in the menu beside the title, and a tab while it is looked at. */
export const FIRST_SHOWS: readonly Show[] = ["all", "needs", "tickets", "pulls"];
export const SHOW_NAME: Record<Show, string> = { all: "All", needs: "Needs you", named: "Mentions", pulls: "GitHub", tickets: "Tickets", archived: "Archived" };
export const isTree = (show: Show): show is "pulls" | "tickets" => show === "pulls" || show === "tickets";

export const readShow = (search: string): Show => SHOWS.find((s) => s === new URLSearchParams(search).get("show")) ?? "all";
/** What is open, and which list stands beside it. A ticket or pull request that is no news is in the list of its kind. */
export function readInbox(rest: readonly string[], search: string, isNews: (key: string) => boolean): { show: Show; picked: string | null } {
  const show = readShow(search);
  const at = rest[0] ?? null;
  if (at === "pulls" || at === "tickets") return { show: at, picked: null };
  if (at === null || show !== "all" || isNews(at)) return { show, picked: at };
  return { show: at.startsWith("ticket:") ? "tickets" : at.startsWith("pull:") ? "pulls" : show, picked: at };
}
/** `at` = the id of a question, or the key of a line. Null = the list. */
export const inboxHref = (at: string | null, show: Show = "all") => `${HREF.inbox}${at === null ? "" : `/${encodeURIComponent(at)}`}${show === "all" ? "" : `?show=${show}`}`;
export const placeIn = (r: FeedRow) => r.decisionId ?? r.key;

const inShow: Record<Show, (r: FeedRow) => boolean> = {
  all: (r) => !r.archived,
  needs: (r) => !r.archived && r.needs,
  named: (r) => !r.archived && r.named,
  archived: (r) => r.archived,
  pulls: () => false,
  tickets: () => false,
};

export interface FeedGroup {
  id: "needs" | "today" | "yesterday" | "week" | "older";
  name: string;
  rows: FeedRow[];
}
const NAMES: Record<FeedGroup["id"], string> = { needs: "Needs you", today: "Today", yesterday: "Yesterday", week: "This week", older: "Older" };

/** What the list shows, newest first, under the day it happened. What waits for the user stands above all days, the oldest first: it waits longest. */
export function groupsOf(rows: readonly FeedRow[], show: Show, now: number): FeedGroup[] {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const dayOf = (at: string): FeedGroup["id"] => {
    const days = Math.ceil((midnight.getTime() - Date.parse(at)) / 86_400_000);
    return days <= 0 ? "today" : days === 1 ? "yesterday" : days < 7 ? "week" : "older";
  };
  const groups = new Map<FeedGroup["id"], FeedRow[]>();
  for (const id of Object.keys(NAMES) as FeedGroup["id"][]) groups.set(id, []);
  for (const r of rows.filter(inShow[show])) groups.get(show === "all" && r.needs ? "needs" : dayOf(r.at))!.push(r);
  return [...groups].filter(([, list]) => list.length > 0).map(([id, list]) => ({ id, name: NAMES[id], rows: list }));
}

/** The rows of a group that are drawn: the first `most`, and always up to the one that is open. */
export function drawn(rows: readonly FeedRow[], most: number, open: string | null): readonly FeedRow[] {
  const at = open === null ? -1 : rows.findIndex((r) => r.key === open);
  return rows.slice(0, Math.max(most, at + 1));
}

export const countOf = (rows: readonly FeedRow[], show: Show): number => rows.filter((r) => inShow[show](r) && (show !== "named" || r.unread)).length;

/** The line that comes after this one is put away. Null = none is left. */
export function afterRow(groups: readonly FeedGroup[], key: string): FeedRow | null {
  const all = groups.flatMap((g) => g.rows);
  const at = all.findIndex((r) => r.key === key);
  const rest = all.filter((r) => r.key !== key);
  return rest[Math.max(0, at)] ?? rest.at(-1) ?? null;
}
