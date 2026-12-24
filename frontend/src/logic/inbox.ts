import type { DecisionRow, RepoName } from "../../../shared/protocol.ts";
import { titleOf } from "../../../shared/agentName.ts";

/** "Now", "20 min", "2 h", "Yesterday", "3 days". */
export function waited(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 2) return "Now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return hours < 48 ? "Yesterday" : `${Math.floor(hours / 24)} days`;
}

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The day a ticket is due goes on while it waits. */
export function titleFor(d: DecisionRow, now: number): string {
  if (d.kind !== "ticket" || d.details.due === null) return d.title;
  return `${d.details.due < dayOf(new Date(now)) ? "Overdue" : "Due today"}: ${d.details.title}`;
}

/** The second line in the list. */
export function placeText(d: DecisionRow): string {
  switch (d.kind) {
    case "reply":
      return d.details.place;
    case "review":
      return `${d.details.ref.name} ${d.details.ref.number}, by ${d.details.author}`;
    case "ticket":
      return `${d.details.key}, ${d.details.repo ? `for ${d.details.repo.name}` : "nobody has started"}`;
    default:
      return [d.repo, d.chat].filter(Boolean).join(", ") || "Automations";
  }
}

/** Which one comes after this one. Null = none is left. */
export function nextAfter(open: readonly { id: string }[], id: string): string | null {
  const at = open.findIndex((d) => d.id === id);
  const rest = open.filter((d) => d.id !== id);
  return (rest[Math.max(0, at)] ?? rest[0])?.id ?? null;
}

export const agentName = (agent: string | null) => (agent === null ? "Claude" : titleOf(agent));
export const sameRepo = (a: RepoName, b: RepoName) => [a.host, a.owner, a.name].join("/").toLowerCase() === [b.host, b.owner, b.name].join("/").toLowerCase();

/** What the agent is told when the user starts the ticket in a chat of their own. */
export const ticketText = (t: { key: string; title: string; asked: string; url: string | null }): string => [`Work on ${t.key}: ${t.title}`, t.url, t.asked && `What the ticket says:\n${t.asked.split("\n").map((l) => `> ${l}`).join("\n")}`].filter(Boolean).join("\n\n");

/** Which lines of a page are new or gone, with a few around them. */
export function lineChanges(before: string | null, after: string): { kind: "same" | "add" | "remove" | "gap"; text: string }[] {
  const [a, b] = [(before ?? "").trimEnd().split("\n"), after.trimEnd().split("\n")];
  if (before === null) return b.map((text) => ({ kind: "add", text }));
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const rows: { kind: "same" | "add" | "remove"; text: string }[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  if (x.length * y.length > 4_000_000) rows.push(...x.map((text) => ({ kind: "remove" as const, text })), ...y.map((text) => ({ kind: "add" as const, text })));
  else {
    // The longest common part of what is left.
    const w = y.length + 1;
    const len = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
    let [i, j] = [0, 0];
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) rows.push({ kind: "same", text: x[(j++, i++)]! });
      else if (i < x.length && (j >= y.length || len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) rows.push({ kind: "remove", text: x[i++]! });
      else rows.push({ kind: "add", text: y[j++]! });
    }
  }
  rows.push(...a.slice(a.length - end).map((text) => ({ kind: "same" as const, text })));
  const near = rows.map((_, n) => rows.slice(Math.max(0, n - 2), n + 3).some((r) => r.kind !== "same"));
  return rows.flatMap((r, n): { kind: "same" | "add" | "remove" | "gap"; text: string }[] => (near[n] ? [r] : near[n - 1] || n === 0 ? [{ kind: "gap", text: "" }] : []));
}
