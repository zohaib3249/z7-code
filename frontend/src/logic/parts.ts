import type { ChangeList, CloneView, PartLine, Thread } from "../../../shared/protocol.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { pullState, STATE, type PullTone } from "../../../shared/states.ts";
import type { PullView } from "../../../shared/team.ts";
import { inTheWay, isIn, isUnsent, talks, worksOf } from "./pull.ts";
import { chatMark, type Tone } from "./sidebar.ts";

/** A repo, another branch of one, or any other folder that a chat works in. The first is its own. */
export interface Place {
  threadId: string;
  repo: string;
  branch: string | null;
  /** Null: the chat's own. */
  part: PartLine | null;
}

/** Not only a folder: it has changes and pull requests. */
export const hasGit = ({ part }: Place): boolean => part?.projectId !== WITHOUT_REPO;
/** All a chat works in. One without a repo has only its parts. */
export const placesOf = (own: { threadId: string; repo: string; branch: string | null } | null, parts: readonly PartLine[]): Place[] => [...(own ? [{ ...own, part: null }] : []), ...parts.map((part) => ({ threadId: part.threadId, repo: part.repo, branch: part.branch, part }))];
export const placeText = ({ repo, branch }: Pick<Place, "repo" | "branch">) => (branch === null ? repo : `${repo} / ${branch}`);

/** How many of them have room by name, in letters; the rest is "+2". */
export function fitting(places: readonly Pick<Place, "repo" | "branch">[], letters: number): number {
  let n = 0;
  for (const p of places) {
    letters -= placeText(p).length + 3;
    if (letters < 0) break;
    n += 1;
  }
  return n;
}

export const worksNow = ({ runState }: Pick<Thread, "runState">) => runState === "running" || runState === "waiting" || runState === "queued";
/** It can't go on without the user. */
export const asksUser = (t: Pick<Thread, "runState" | "badge">) => t.runState === "waiting" || (t.badge === "question" && t.runState !== "running" && t.runState !== "queued");

/** How the folder of one of them stands, for Changes. `coming` = nothing to do but wait, `failed` = it can be tried again. */
export type FolderState = { kind: "ready" | "empty" | "coming" | "failed" | "gone"; words: string | null; percent?: number | null };
export function folderState(part: Pick<PartLine, "agent" | "runState" | "worktreeState" | "problem"> | null, list: Pick<ChangeList, "state"> | null, clone: Pick<CloneView, "state" | "percent" | "problem"> | null): FolderState {
  const line = part?.runState === "queued" ? "It waits in line and starts as soon as there is room." : null;
  if (clone?.state === "waiting" && part?.agent && !worksNow(part)) return { kind: "empty", words: "Not on this computer yet. Write to its agent, and it is fetched from GitHub first." };
  if (clone && clone.state !== "failed") return clone.state === "waiting" && line ? { kind: "coming", words: line } : { kind: "coming", words: clone.percent === null ? "Getting it from GitHub…" : `Getting it from GitHub, ${clone.percent}%`, percent: clone.percent };
  if (clone || part?.worktreeState === "failed") return { kind: "failed", words: clone?.problem?.message ?? part?.problem ?? "Its folder could not be made." };
  if (list?.state === "ready") return { kind: "ready", words: null };
  if (list?.state === "plain") return { kind: "empty", words: "This folder has no git, so nobody knows how its files were before." };
  if (list?.state === "missing" || part?.worktreeState === "removed") return { kind: "gone", words: "Its folder was deleted from this computer. What was pushed is still on GitHub." };
  if (part?.worktreeState === "creating") return { kind: "coming", words: "Making a separate copy of the repo…" };
  if (line) return { kind: "coming", words: line };
  if (part && worksNow(part)) return { kind: "coming", words: "Its agent is starting…" };
  return list ? { kind: "empty", words: part?.agent === false ? "Its folder is not there now. It is made again with your next message." : "It has no folder yet. That is made with the first message there." } : { kind: "coming", words: "Loading…" };
}

/** The mark of a chat in the left bar, its parts included: what needs the user first, then what works, then what failed. */
export function wholeMark(chat: Pick<Thread, "runState" | "badge">, parts: readonly Pick<Thread, "runState" | "badge">[]): { text: string; tone: Tone } | null {
  const own = chatMark(chat);
  if (own?.tone === "ask" || own?.tone === "bad") return own;
  const marks = parts.map(chatMark);
  // "Finished" is only about this chat, so it gives way to a part that failed; "Merged" and "Ready to merge" say more.
  const over = own === null || own.text === STATE.finished;
  return marks.find((m) => m?.tone === "ask") ?? (own?.tone === "busy" ? own : (marks.find((m) => m?.tone === "busy") ?? (over ? marks.find((m) => m?.tone === "bad") : null) ?? own));
}

/** What a long list shows before it is opened: the first ones, and every one that needs the user. */
export function firstChats(chats: readonly Thread[], parts: ReadonlyMap<string, readonly { chat: Thread }[]> | undefined, most: number): ReadonlySet<Thread> {
  return new Set(chats.filter((c, i) => i < most || wholeMark(c, (parts?.get(c.id) ?? []).map((p) => p.chat))?.tone === "ask"));
}

/** An agent of a part, in the address: the chat of the part, and the agent there. */
export const partAgent = (threadId: string, agent: string | null) => (agent === null ? threadId : `${threadId}~${agent}`);
export function readAgent(agent: string | null, parts: readonly PartLine[]): { part: PartLine | null; agent: string | null } {
  const [first = null, ...rest] = agent?.split("~") ?? [];
  const part = parts.find((p) => p.threadId === first) ?? null;
  return part ? { part, agent: rest.length === 0 ? null : rest.join("~") } : { part: null, agent };
}

/** In the order they are merged: those that go before the chat's own, that one, the rest. */
export const inMergeOrder = (places: readonly Place[]): Place[] => {
  const rank = (p: Place) => (p.part === null ? 1 : p.part.order?.first === "part" ? 0 : 2);
  return places.toSorted((a, b) => rank(a) - rank(b));
};

const reason = (why: string) => (why === "" ? "" : `: ${why.replace(/[.\s]+$/, "")}`);
/** Which one goes first and why, for one of them. Null = nobody said. */
export function orderText(place: Place, places: readonly Place[]): string | null {
  const own = places.find((p) => p.part === null);
  if (!own) return null;
  if (place.part) return place.part.order === null ? null : place.part.order.first === "part" ? `Before ${own.repo}${reason(place.part.order.why)}` : `After ${own.repo}${reason(place.part.order.why)}`;
  const before = places.filter((p) => p.part?.order?.first === "part").map((p) => p.repo);
  return before.length === 0 ? null : `After ${before.join(" and ")}`;
}

/** What to say before a merge that comes too early. */
export function tooEarly(place: Place, places: readonly Place[], views: Readonly<Record<string, PullView>>): string | null {
  const own = places.find((p) => p.part === null);
  const before = place.part === null ? places.filter((p) => p.part?.order?.first === "part") : place.part.order?.first === "main" && own ? [own] : [];
  const open = before.filter((p) => !views[p.threadId] || !isMerged(views[p.threadId]!));
  if (open.length === 0) return null;
  const why = (place.part ?? open[0]!.part)?.order?.why ?? "";
  return `${open.map((p) => p.repo).join(" and ")} should go in first and ${open.length === 1 ? "is" : "are"} not merged yet${reason(why)}.`;
}

/** Comments nobody here has answered or worked on. */
export const newComments = ({ comments }: Pick<PullView, "comments">): number => talks(comments).filter((t) => t.every((c) => !c.mine && c.work === null && c.reply === null)).length;

/** All its repos are, when it has some inside. */
const isMerged = (view: PullView): boolean => {
  const works = worksOf(view);
  return works.length > 0 ? works.every(isIn) : view.pull?.state === "merged";
};

/** How one stands, in words. `needs` = the next step is the user's. */
export function pullRow(view: PullView): { words: string; tone: PullTone; more: string[]; needs: boolean } {
  const { pull } = view;
  const works = worksOf(view);
  if (works.some((r) => r.path !== "")) {
    const [merged, unsent] = [works.filter(isIn).length, works.filter(isUnsent)];
    if (merged === works.length) return { words: "Merged", tone: "good", more: [], needs: false };
    return { words: `${merged} of ${works.length} merged`, tone: "quiet", more: unsent.length === 0 ? [] : [`No pull request yet for ${unsent.map((r) => r.path || "the repo itself").join(" and ")}`], needs: unsent.length > 0 };
  }
  if (view.not !== null) return { words: "No pull request here", tone: "quiet", more: [view.not], needs: false };
  if (!pull || pull.state === "closed") {
    const send = (view.here?.commits ?? 0) > 0;
    const unsaved = view.here?.unsaved ?? 0;
    return { words: "No pull request yet", tone: "quiet", more: send ? [] : [unsaved > 0 ? "The changes are not committed yet" : "Nothing to send yet"], needs: send };
  }
  const { words, tone } = pullState(pull);
  if (pull.state === "merged") return { words, tone, more: [], needs: false };
  const fresh = newComments(view);
  const more = [
    pull.checks === "ok" && "Checks passed",
    pull.checks === "failed" && words !== "Check failed" && "Check failed",
    pull.checks === "running" && words !== "Checks running" && "Checks running",
    pull.review === "approved" && "Approved",
    pull.review === "needed" && words !== "Needs a review" && "Needs a review",
    fresh > 0 && (fresh === 1 ? "1 new comment" : `${fresh} new comments`),
  ].filter((x) => typeof x === "string");
  return { words, tone, more, needs: fresh > 0 || ["Conflict", "Check failed", "Changes asked"].includes(words) || (words === "Ready to merge" && inTheWay(pull) === null) };
}

export interface WholePull {
  merged: number;
  all: number;
  /** So many wait for the user. */
  needs: number;
  text: string;
}
/** Where all of them stand together. */
export function wholePull(places: readonly Place[], views: Readonly<Record<string, PullView>>): WholePull | null {
  const known = places.flatMap((p) => views[p.threadId] ?? []).filter((v) => v.not === null || worksOf(v).length > 0);
  // Nothing is sent and there is nothing to send: no count to show.
  if (!known.some((v) => v.pull || (v.here && v.here.commits > 0) || worksOf(v).length > 0)) return null;
  const merged = known.filter(isMerged).length;
  const needs = known.filter((v) => pullRow(v).needs).length;
  const text = merged === known.length ? "All merged" : [`${merged} of ${known.length} merged`, needs > 0 && (needs === 1 ? "1 needs you" : `${needs} need you`)].filter(Boolean).join(", ");
  return { merged, all: known.length, needs, text };
}
