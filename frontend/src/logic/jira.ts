import type { Connected, JiraComment, JiraTicket, WatchedEvent, WatchedRow } from "../../../shared/protocol.ts";
import { needCount } from "./automations.ts";

export interface BoardGroup {
  id: number;
  name: string;
  /** Its project, when another board has the same name. */
  project: string | null;
  /** Null = not looked yet. */
  mine: WatchedRow[] | null;
  /** How many of them wait for the user. */
  needs: number;
}

/** The user's tickets under every board they are on. What needs the user comes first, then boards with a ticket of theirs. */
export function boardGroups({ boards, tickets, placing }: Pick<Connected["jira"], "boards" | "tickets" | "placing">): { boards: BoardGroup[]; rest: WatchedRow[]; restTitle: string } {
  const groups = boards.map((b): BoardGroup => {
    const mine = b.mine === null ? null : tickets.filter((t) => b.mine!.includes(t.number)).sort((x, y) => needCount([y]) - needCount([x]));
    return { id: b.id, name: b.name, project: boards.some((x) => x.id !== b.id && x.name === b.name) ? b.project : null, mine, needs: needCount(mine ?? []) };
  });
  const rank = (g: BoardGroup) => (g.needs > 0 ? 2 : (g.mine?.length ?? 0) > 0 ? 1 : 0);
  const rest = tickets.filter((t) => !boards.some((b) => b.mine?.includes(t.number)));
  // A board that could not be looked at may hold them.
  const all = boards.every((b) => b.mine !== null);
  return { boards: groups.sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name, undefined, { numeric: true })), rest, restTitle: all ? "Not on a board" : placing ? "Looking for their board…" : "Board not known" };
}

/** What stands on a board beside the tickets of the user, as rows of the tree. Finished ones last. */
export const othersOf = (tickets: readonly JiraTicket[], mine: readonly WatchedRow[]): WatchedRow[] =>
  tickets
    .filter((t) => !mine.some((m) => m.number === t.key))
    .sort((a, b) => Number(a.phase === "done") - Number(b.phase === "done"))
    .map((t) => ({ key: `ticket:${t.key}`, kind: "ticket", title: t.title, number: t.key, repo: null, account: null, url: t.url, state: { text: `${t.status}, ${t.assignedToMe ? "yours" : (t.assignee ?? "nobody yet")}`, tone: t.phase === "done" ? "good" : "quiet" }, review: null }));

/** Everything that happened in a ticket, oldest first. A comment the app noticed is the same one Jira has, and stands there once. */
export function storyOf(events: readonly WatchedEvent[], comments: readonly JiraComment[], url: string): WatchedEvent[] {
  // Jira gives the newest 100. With fewer than that, one that is missing was deleted.
  const known = comments.length < 100 ? () => false : (e: WatchedEvent) => !comments.some((c) => `jira:${c.id}` === e.key);
  return [
    ...events.filter((e) => !e.key.startsWith("jira:") || known(e)),
    ...comments.map((c): WatchedEvent => ({ key: `jira:${c.id}`, who: c.mine ? "You" : c.author, text: c.editedAt ? `${c.text}\n(changed later)` : c.text, at: c.at, tone: "person", url: `${url}?focusedCommentId=${c.id}` })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Every word is somewhere in its number, title, person or labels. */
export function fits(t: JiraTicket, typed: string): boolean {
  const text = [t.key, t.title, t.assignee, t.type, ...t.labels].filter(Boolean).join(" ").toLowerCase();
  return typed.toLowerCase().split(/\s+/).every((w) => text.includes(w));
}

/** "Late since 20 Dec", "Due today". Null = nothing to say. */
export function dueText({ due, phase }: Pick<JiraTicket, "due" | "phase">, now: number): { text: string; late: boolean } | null {
  if (due === null || phase === "done") return null;
  const d = new Date(now);
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const day = new Date(`${due}T12:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return due < today ? { text: `Late since ${day}`, late: true } : { text: due === today ? "Due today" : `Due ${day}`, late: due === today };
}
