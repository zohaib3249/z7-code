import type { Review, ReviewFile, ReviewLine } from "../../../shared/protocol.ts";
import { byRepo } from "./repos.ts";

/** One of the two lists, and a file in it. */
export interface At {
  accepted: boolean;
  path: string;
}

const count = (n: number, what: string) => `${n.toLocaleString("en")} ${what}${n === 1 ? "" : "s"}`;
export const filesText = (n: number) => count(n, "file");

/** A file that is accepted in part is not done yet. */
export function progress({ open, accepted }: Pick<Review, "open" | "accepted">): { done: number; all: number; words: string } {
  const left = new Set(open.map((f) => f.path));
  const done = accepted.filter((f) => !left.has(f.path)).length;
  const all = left.size + done;
  return { done, all, words: done === 0 ? `${filesText(all)} to review` : done === all ? `${all === 1 ? "The file is" : `All ${all.toLocaleString("en")} files are`} accepted` : `${done.toLocaleString("en")} of ${filesText(all)} accepted` };
}

/** What "all" leaves for the user to decide one by one. */
export const forAll = (files: readonly ReviewFile[]): ReviewFile[] => files.filter((f) => !f.secret && !f.clash);

/**
 * The file that is shown. One that is gone from its list (accepted, committed) makes room for the one that took its place;
 * `was` = where it stood. Null = nothing is left to review.
 */
export function shownFile(review: Pick<Review, "open" | "accepted">, picked: At | null, was: number): (At & { file: ReviewFile; index: number }) | null {
  const at = (accepted: boolean, index: number) => {
    const file = (accepted ? review.accepted : review.open)[index];
    return file ? { accepted, path: file.path, file, index } : null;
  };
  // Nothing to read in a file with passwords, so it is not the one to begin with.
  if (picked === null) return at(false, Math.max(0, review.open.findIndex((f) => !f.secret)));
  const list = picked.accepted ? review.accepted : review.open;
  const index = list.findIndex((f) => f.path === picked.path);
  if (index >= 0) return at(picked.accepted, index);
  return picked.accepted ? at(false, 0) : at(false, Math.max(0, Math.min(was, list.length - 1)));
}

/** One repo of a chat, by the chat that works there. `review` null = not known (yet). */
export interface OfRepo {
  id: string;
  review: Review | null;
}
/** The same over all repos of a chat: once nothing is left in one, the next one with something to read follows. */
export function shownOf(repos: readonly OfRepo[], picked: (At & { repo: string }) | null, was: number): (At & { repo: string; file: ReviewFile; index: number }) | null {
  const from = Math.max(0, repos.findIndex((r) => r.id === picked?.repo));
  for (let i = 0; i < repos.length; i++) {
    const { id, review } = repos[(from + i) % repos.length]!;
    const found = review && shownFile(review, id === picked?.repo ? picked : null, was);
    if (found) return { ...found, repo: id };
  }
  return null;
}

export const inRepos = (files: number, repos: number): string => (files === 0 ? "Nothing is changed" : `${filesText(files)} in ${count(repos, "repo")}`);
/** Where all of them stand together, as "7 files in 3 repos, 2 accepted". */
export function total(repos: readonly OfRepo[]): { done: number; all: number; words: string } {
  const each = repos.flatMap((r) => (r.review ? [progress(r.review)] : [])).filter((p) => p.all > 0);
  const done = each.reduce((n, p) => n + p.done, 0);
  const all = each.reduce((n, p) => n + p.all, 0);
  const words = inRepos(all, each.length);
  return { done, all, words: all === 0 ? "Nothing to review" : done === 0 ? words : done === all ? `${words}, all accepted` : `${words}, ${done.toLocaleString("en")} accepted` };
}

/** A commit that can be made: one for each repo, also for one inside another. */
export interface CommitOf {
  /** The chat that works there, and the folder inside ("" = the repo itself). */
  id: string;
  path: string;
  /** What is accepted. */
  files: number;
  /** Another branch was brought in: that is a commit too, also without a file. */
  merge: boolean;
  head: string | null;
  seen: string | undefined;
  /** Why it can't be made now, for the user. */
  not: string | null;
  unsent: number;
}
export function commitsOf({ id, review }: OfRepo): CommitOf[] {
  if (!review) return [];
  const open = byRepo(review.open, review.inner);
  const accepted = byRepo(review.accepted, review.inner);
  return [{ path: "", ...review }, ...review.inner].map((r) => {
    const clash = open.some((o) => o.path === r.path && o.files.some((f) => f.clash));
    const not = clash ? "Both sides of a merge changed some files. Settle them first." : r.going === "rebase" || r.going === "other" ? "Bringing commits over was begun in this folder and is not finished. Finish it in the terminal, or ask for it in the chat." : null;
    return { id, path: r.path, files: accepted.find((a) => a.path === r.path)?.files.length ?? 0, merge: r.going === "merge", head: r.head, seen: review.seen[r.path], not, unsent: review.chatBranch === null ? 0 : (r.unsent ?? 0) };
  }).filter((c) => c.files > 0 || c.merge || c.unsent > 0);
}

/** What was committed and what not, in one sentence. */
export const committedText = (made: readonly string[], not: readonly string[]): string => [made.length > 0 && `Committed in ${listed(made)}.`, not.length > 0 && `Not in ${listed(not)}: it says there why.`].filter(Boolean).join(" ");
export const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The marked lines after a click on another number. A finger has no Shift: with a line marked, the next one ends the marks. */
export function markNext(marked: { from: number; to: number } | null, at: number, more: boolean, finger: boolean): { from: number; to: number } | null {
  if (marked && marked.from === at && marked.to === at) return more ? marked : null;
  return marked && (more || finger) ? { from: marked.from, to: at } : { from: at, to: at };
}

/** The lines from one to another, as they stand in the page. */
export function between(lines: readonly ReviewLine[], from: number, to: number): ReadonlySet<number> {
  const [a, b] = from < to ? [from, to] : [to, from];
  return new Set(lines.filter((l) => l.at >= a && l.at <= b).map((l) => l.at));
}
/** Those of them that can be accepted: only lines that are different. */
export const changedOf = (lines: readonly ReviewLine[], marked: ReadonlySet<number>): number[] => lines.filter((l) => l.block !== null && marked.has(l.at)).map((l) => l.at);

/** Lines that belong together: a block of changes, or what stands between two. */
export function groups(lines: readonly ReviewLine[]): { block: number | null; lines: ReviewLine[] }[] {
  const out: { block: number | null; lines: ReviewLine[] }[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (last && last.block === l.block) last.lines.push(l);
    else out.push({ block: l.block, lines: [l] });
  }
  return out;
}

const some = (paths: readonly string[]) => (paths.length === 1 ? `“${paths[0]!.split("/").at(-1)}”` : filesText(paths.length));
/** What happened, for the line above the commit. `skipped` = left out because they may hold secrets or are a clash. */
export function doneText(what: "accept" | "takeBack" | "reject", { files, left }: { files: number; left: readonly string[] }, skipped: readonly ReviewFile[] = []): { words: string; bad: boolean } | null {
  const secret = skipped.filter((f) => f.secret).map((f) => f.path);
  const clash = skipped.filter((f) => f.clash && !f.secret).map((f) => f.path);
  const parts = [
    left.length > 0 && `${some(left)} changed after ${left.length === 1 ? "it was" : "they were"} shown, so nothing was done with ${left.length === 1 ? "it" : "them"}. Look once more.`,
    secret.length > 0 && `${some(secret)} may hold passwords or keys, so ${secret.length === 1 ? "it is" : "they are"} left for you to decide.`,
    clash.length > 0 && `${some(clash)} ${clash.length === 1 ? "was" : "were"} changed on both sides. Settle ${clash.length === 1 ? "it" : "them"} first.`,
  ].filter((p) => p !== false);
  if (parts.length === 0) return null;
  const did = files === 0 ? "" : `${filesText(files)} ${what === "accept" ? "accepted" : what === "reject" ? "rejected" : "taken back"}. `;
  return { words: did + parts.join(" "), bad: left.length > 0 };
}
