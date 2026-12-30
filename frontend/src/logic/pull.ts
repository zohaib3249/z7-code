import type { InnerPull, MergeStyle, OpenPull, Pull, PullCheck, PullPart, PullTalk, PullView, RepoPulls, Revision } from "../../../shared/team.ts";

export const STYLE: Record<MergeStyle, string> = { squash: "As one commit", merge: "Keep all commits", rebase: "Rebase" };

export const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

/** All repos of a chat with repos inside its own, that one ("") first. Empty = there are none inside. */
export const reposOf = (view: PullView): InnerPull[] => (view.inner.length === 0 ? [] : [{ path: "", can: view.not === null, commits: view.here?.commits ?? 0, unsaved: view.here?.unsaved ?? 0, pull: view.pull }, ...view.inner]);
/** Those with something to send or to see. */
export const worksOf = (view: PullView): InnerPull[] => reposOf(view).filter((r) => r.can && (r.commits > 0 || r.pull !== null));
/** Its commits are in no pull request yet. */
export const isUnsent = (r: InnerPull): boolean => r.commits > 0 && (r.pull === null || r.pull.state === "closed");
export const isIn = (r: InnerPull): boolean => r.pull?.state === "merged";
/** One of them in the list to pick from. */
export function repoText(r: InnerPull): string {
  const has = [r.pull ? (isIn(r) ? "merged" : `pull request ${r.pull.number}${r.pull.state === "closed" ? ", closed" : ""}`) : r.commits > 0 && many(r.commits, "commit"), r.unsaved > 0 && `${r.unsaved} not committed`].filter(Boolean).join(", ");
  return `${r.path || "This repo"}${has && ` (${has})`}`;
}

/** "1 min 12 s" */
export function tookText(ms: number | null): string {
  if (ms === null) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return s % 60 === 0 ? `${m} min` : `${m} min ${s % 60} s`;
}

/** The headline of the checks. */
export const checksTitle = (checks: readonly PullCheck[]) => (checks.length > 0 && checks.every((c) => c.runId !== null) ? "GitHub Actions" : "Checks");

/** Failed and running ones first. */
export const inOrder = (checks: readonly PullCheck[]): PullCheck[] => [...checks].sort((a, b) => RANK[a.state] - RANK[b.state]);
const RANK: Record<PullCheck["state"], number> = { failed: 0, running: 1, ok: 2, skipped: 2 };

/** Why it can't be merged now, and what Claude can do about it. Null = it can. */
export function inTheWay(p: Pull): { text: string; task?: "main" } | null {
  if (p.draft) return { text: "It is still a draft. Mark it as ready when others may look at it." };
  if (!p.mayMerge) return { text: "Your account may not merge in this repo. Somebody with more rights has to do it." };
  switch (p.mergeable) {
    case "yes":
      return p.styles.length === 0 ? { text: "The repo allows no way of merging. Look at its settings on GitHub." } : null;
    case "checking":
      return { text: "GitHub is still finding out if it can be merged. This takes a few seconds." };
    case "conflict":
      return { text: `${p.base} changed the same lines meanwhile.`, task: "main" };
    case "behind":
      return { text: `The branch needs the newest ${p.base} first.`, task: "main" };
    case "no":
      return { text: missing(p) };
  }
}

function missing(p: Pull): string {
  const needed = p.checkList.filter((c) => c.required);
  const names = (list: PullCheck[]) => list.map((c) => c.name).join(", ");
  const failed = needed.filter((c) => c.state === "failed");
  if (failed.length > 0) return `The repo needs ${names(failed)} to pass first.`;
  if (p.review === "changes") return "Somebody asked for changes. They have to approve it first.";
  const running = needed.filter((c) => c.state === "running");
  if (running.length > 0) return `The repo waits for ${names(running)}.`;
  if (p.review === "needed") return "Somebody has to approve it first.";
  return "The rules of the repo don't allow the merge yet. Open it on GitHub to see what is missing.";
}

/** What a merge now would leave out or ignore. Then the user is asked once more. */
export function careful({ here, pull }: Pick<PullView, "here" | "pull">): string[] {
  const left = here ? here.toPush.length + here.more : 0;
  const checks = pull?.checkList ?? [];
  const failed = checks.filter((c) => c.state === "failed").map((c) => c.name);
  const running = checks.filter((c) => c.state === "running").map((c) => c.name);
  return [
    left > 0 && `${many(left, "commit")} of this chat ${left === 1 ? "is" : "are"} not on GitHub, so ${left === 1 ? "it is" : "they are"} not merged.`,
    here && here.unsaved > 0 && `${many(here.unsaved, "changed file")} ${here.unsaved === 1 ? "is" : "are"} in no commit, so ${here.unsaved === 1 ? "it is" : "they are"} not merged.`,
    failed.length > 0 && `${failed.join(", ")} failed.`,
    running.length > 0 && `${running.join(", ")} ${running.length === 1 ? "is" : "are"} not finished.`,
    pull?.review === "changes" && "Somebody asked for changes.",
  ].filter((x) => typeof x === "string");
}

/** Comments on one line stand together; the oldest talk first. */
export function talks(comments: readonly PullTalk[]): PullTalk[][] {
  const out = new Map<string, PullTalk[]>();
  for (const c of comments) {
    const first = c.replyTo !== null && out.has(c.replyTo) ? c.replyTo : c.id;
    out.set(first, [...(out.get(first) ?? []), c]);
  }
  return [...out.values()];
}

/** The user wrote something after it. Under a pull request nobody can say to which words, so any later one counts. */
export const answered = (talk: readonly PullTalk[], all: readonly PullTalk[]): boolean => {
  const last = talk.at(-1)!;
  return last.kind !== "line" && all.some((c) => c.mine && c.kind !== "line" && c.at > last.at);
};

/** Notes for machines that some programs hide in their comments. */
export const readable = (text: string) => text.replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/<\/?(details|summary|sub|sup|br|p|div|table|tr|td|th|h\d|a|b|i|strong|em|img)\b[^>]*>/gi, " ").trim();

/** Something on GitHub is about to change by itself. */
export const isMoving = (p: Pull | null) => p !== null && p.state === "open" && (p.mergeable === "checking" || p.checks === "running" || p.checkList.some((c) => c.state === "running"));

// ---------- the other ones of the repo ----------

/** One repo of the start page: what this chat has there that is in no open pull request, then all open ones. */
export interface RepoGroup {
  path: string;
  name: string;
  /** Merged, closed, or still to be made. */
  own: InnerPull | null;
  open: OpenPull[];
  /** Older ones that are not listed. */
  more: number;
  main: string;
  problem: string | null;
}
export function groupsOf(repos: readonly InnerPull[], lists: Readonly<Record<string, RepoPulls>>): RepoGroup[] {
  return repos.flatMap((r) => {
    const list = lists[r.path];
    if (!r.can || !list) return [];
    const own = r.pull?.state === "open" && list.open.some((p) => p.number === r.pull!.number) ? null : r.pull !== null || r.commits > 0 ? r : null;
    return [{ path: r.path, name: list.repo.name, own, open: list.open, more: list.more, main: list.main, problem: list.problem }];
  });
}
/** With one in all, that one is shown at once. */
export const isSeveral = (groups: readonly RepoGroup[]): boolean => groups.reduce((n, g) => n + g.open.length + g.more + (g.own ? 1 : 0), 0) > 1;

export const SECTIONS = { overview: "Overview", commits: "Commits", files: "Files", revisions: "Revisions" } as const;
export type Section = keyof typeof SECTIONS;
/** What the tab shows. "start" = all open ones, or the one of the chat when there is no other; `number` null = the one of the chat; `item` = the open commit, or the number of the revision. */
export type PullPlace = { at: "start" } | { at: "all" } | { at: "new"; branch: string | null } | { at: "one"; number: number | null; section: Section; item: string | null };

export function readPullPlace(text: string | null | undefined): PullPlace {
  if (text == null) return { at: "start" };
  if (text === "all") return { at: "all" };
  if (text === "new" || text?.startsWith("new/")) return { at: "new", branch: text.slice(4) || null };
  const parts = (text ?? "").split("/");
  const number = /^[1-9]\d{0,9}$/.test(parts[0]!) ? Number(parts.shift()) : null;
  const section = Object.keys(SECTIONS).find((s) => s === parts[0]) as Section | undefined;
  return { at: "one", number, section: section ?? "overview", item: section === "commits" || section === "revisions" ? (parts[1] ?? null) : null };
}
/** Null = what is there without a word in the address. */
export function pullPlaceText(p: PullPlace): string | null {
  if (p.at === "start") return null;
  if (p.at === "all") return "all";
  if (p.at === "new") return p.branch === null ? "new" : `new/${p.branch}`;
  return [p.number, p.section === "overview" ? null : p.section, p.item].filter((x) => x !== null).join("/") || "chat";
}

export const shortSha = (sha: string) => sha.slice(0, 7);

/** What the author did at that time, in a line. */
export function revisionText(r: Revision): string {
  const n = r.commits?.length ?? 0;
  if (r.n === 1) return n > 0 ? `Opened with ${many(n, "commit")}` : "Opened";
  if (r.to === null) return "Replaced the commits. GitHub no longer says by which.";
  if (r.forced) return "Replaced the commits from before";
  return n > 0 ? `Added ${many(n, "commit")}` : "Added commits";
}

export type Question = "explain" | "problems" | "own";
/** For the message box of the chat; what it is about is in a file beside it. No words of others: those stay in the file. */
export function askWords(question: Question, number: number, part: PullPart, n?: number): string {
  const it = part === null ? `pull request ${number}` : "commit" in part ? `commit ${shortSha(part.commit)} of pull request ${number}` : `revision ${n} of pull request ${number}`;
  if (question === "explain") return `Explain ${it} to me in plain words: what it changes and why. It is in the file beside this message. Change nothing.`;
  if (question === "problems") return `Look for problems in ${it}. It is in the file beside this message; read the code around it too. For each one say where it is, what goes wrong and how sure you are. Change nothing.`;
  return `About ${it}, which is in the file beside this message: `;
}
