import type { CodePlace, DiffLine, PullAbout, ReviewFix, WatchedRow } from "../../../shared/protocol.ts";

export const CHECKS: Record<Exclude<PullAbout["checks"], null>, { words: string; tone: "good" | "bad" | "busy" | "quiet" }> = {
  ok: { words: "Checks passed", tone: "good" },
  failed: { words: "Check failed", tone: "bad" },
  running: { words: "Checks running", tone: "busy" },
  skipped: { words: "Checks were skipped", tone: "quiet" },
};

/** Those that wait for the user's yes or no: what can be answered now first, then what nobody read. `opened` = by a link, asked by nobody. */
export function toReview(rows: readonly WatchedRow[], opened: readonly WatchedRow[]): WatchedRow[] {
  const rank = (r: WatchedRow) => (r.review === "ready" ? 0 : r.review === "new" || r.review === "failed" ? 1 : 2);
  return rows.filter((r) => r.review !== null && r.review !== "sent" && !opened.some((o) => o.key === r.key)).sort((a, b) => rank(a) - rank(b));
}

export type Move = "approve" | "changes" | "comment" | "send" | "chat" | "look" | "fix" | "again";
/** The button that stands out. Null = none of them should. */
export function mainMove({ own, picked, comments, fix, stale, canFix }: { own: boolean; /** Comments that would be sent. */ picked: number; comments: number; fix: ReviewFix["state"] | null; /** Something was pushed since it was read. */ stale: boolean; canFix: boolean }): Move | null {
  if (fix === "needs") return "chat";
  if (fix === "ready") return own ? "look" : "send";
  if (fix === "working") return own ? "chat" : "send";
  if (stale) return "again";
  if (own) return canFix && comments > 0 ? "fix" : null;
  return picked > 0 ? "changes" : "approve";
}

/** The row of a line of the new file, or the nearest one that is shown. -1 = there is none. */
export function rowOf(lines: readonly DiffLine[], line: number): number {
  let best = -1;
  lines.forEach((l, i) => {
    if (l.now !== null && (best < 0 || Math.abs(l.now - line) < Math.abs(lines[best]!.now! - line))) best = i;
  });
  return best;
}

/** Where the user is in the changes of a pull request, kept in the address. */
export interface Spot {
  /** Null = no file in particular. */
  path: string | null;
  place: CodePlace | null;
}
/** Null = the changes are not open. */
export function readSpot(search: string): Spot | null {
  const q = new URLSearchParams(search);
  if (!q.has("changes")) return null;
  const line = Number(q.get("line"));
  return { path: q.get("changes") || null, place: Number.isInteger(line) && line > 0 ? { side: q.has("old") ? "old" : "now", line, from: null } : null };
}
export function spotHref(page: string, path: string | null = null, place: Pick<CodePlace, "side" | "line"> | null = null): string {
  const q = new URLSearchParams({ changes: path ?? "", ...(place ? { line: String(place.line) } : {}), ...(place?.side === "old" ? { old: "1" } : {}) });
  return `${page}?${q}`;
}

const numberOn = (l: DiffLine, side: CodePlace["side"]) => (l.kind === "gap" ? null : side === "old" ? l.old : l.now);

/** The rows from one to the other as GitHub takes them: in one piece, counted in the new file wherever a line is in it. */
export function placeOf(lines: readonly DiffLine[], one: number, other: number): CodePlace {
  let [start, end] = one < other ? [one, other] : [other, one];
  // Lines of another part of the file can't belong to the same comment; the one that was pressed first stays in.
  const cut = lines.slice(start, end + 1).findIndex((l) => l.kind === "gap");
  if (cut >= 0) [start, end] = one < other ? [one, start + cut - 1] : [start + lines.slice(start, end + 1).findLastIndex((l) => l.kind === "gap") + 1, one];
  const last = lines[end]!;
  const side = last.now !== null ? "now" : "old";
  if (start === end) return { side, line: (last.now ?? last.old)!, from: null };
  // Up to a line that was taken away, everything is counted in the old file; a new line at the beginning is left out then.
  if (side === "old") while (start < end && lines[start]!.old === null) start += 1;
  const first = lines[start]!;
  if (start === end) return { side, line: last.old!, from: null };
  const from: CodePlace["from"] = side === "now" && first.now !== null ? { side: "now", line: first.now } : { side: "old", line: first.old! };
  return { side, line: (side === "now" ? last.now : last.old)!, from };
}

/** The first and last row of a place. Null = it is not among the shown lines. */
export function rowsOf(lines: readonly DiffLine[], { side, line, from }: CodePlace): [number, number] | null {
  const end = lines.findIndex((l) => numberOn(l, side) === line);
  const start = from === null ? end : lines.findIndex((l) => numberOn(l, from.side) === from.line);
  return end < 0 || start < 0 || start > end ? null : [start, end];
}

export const placeWords = ({ side, line, from }: CodePlace): string => `${from && from.line !== line ? `lines ${from.line} to ${line}` : `line ${line}`}${side === "old" ? " of the old file" : ""}`;

const SIGN = { same: " ", add: "+", del: "-", gap: "" };
/** The lines of a place with their signs, for a message to an agent. */
export function codeAt(lines: readonly DiffLine[], place: CodePlace): string {
  const rows = rowsOf(lines, place);
  return rows ? lines.slice(rows[0], rows[1] + 1).map((l) => `${SIGN[l.kind]}${l.text}`).join("\n") : "";
}

/** The beginning of a question about a pull request. Code of others stands in a block it can't end. */
export function questionAbout({ number, repo, title, author, url, what, lines, question = "" }: { number: number; repo: string; title: string; author: string; url: string | null; /** What it does, when that is known. */ what?: string | undefined; lines?: { path: string; place: CodePlace; code: string } | null; /** What was typed already. */ question?: string }): string {
  const fence = "`".repeat(Math.max(3, ...[...(lines?.code.matchAll(/`+/g) ?? [])].map((m) => m[0].length + 1)));
  return [`About pull request ${number} in ${repo}, “${title}”, by ${author}${url ? `: ${url}` : ""}`, what && `What it does: ${what}`, lines && `${lines.path}, ${placeWords(lines.place)}:\n${fence}diff\n${lines.code}\n${fence}`, `My question: ${question}`].filter(Boolean).join("\n\n");
}

/** Comments on lines with the answers below each, oldest first. */
export function threads<T extends { id: string; replyTo: string | null }>(all: readonly T[]): T[][] {
  const first = all.filter((c) => c.replyTo === null || !all.some((x) => x.id === c.replyTo));
  return first.map((c) => [c, ...all.filter((x) => x.replyTo === c.id)]);
}

/** Long, or written by a program: folded until it is asked for. */
export const startsOpen = (f: { path: string; kind: string; rows: number }, files: number): boolean => files <= 30 && f.kind !== "deleted" && f.rows <= 600 && !/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|[\w-]+\.lock|go\.sum)$/.test(f.path);
