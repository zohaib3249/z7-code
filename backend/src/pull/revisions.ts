import type { PullStory, Push } from "../github/pullTypes.ts";
import type { CommitLine, Revision, Revisions } from "./types.ts";

/** Made within this time of each other = sent together, where GitHub doesn't tell. */
const TOGETHER_MS = 30 * 60_000;
type Step = Omit<Revision, "n" | "commits">;

/**
 * What the author sent, one time after the other. From the list of what was pushed to the branch where GitHub gives
 * it; else from when the commits were replaced and made.
 */
export function revisionsOf(story: PullStory, pushes: readonly Push[] | null): Revisions {
  const sent = pushes === null || pushes.length === 0 ? null : fromPushes(story, pushes);
  const steps = sent ?? fromCommits(story);
  const known = sent !== null || steps.every((s, i) => i === 0 || s.forced);
  return { revisions: steps.map((s, i) => ({ ...s, n: i + 1, commits: commitsOf(story, s) })), guessed: !known };
}

function fromPushes(story: PullStory, pushes: readonly Push[]): Step[] {
  // The branch may be used again after the merge.
  const last = pushes.findLastIndex((p) => p.after === story.headSha);
  const all = last < 0 ? pushes : pushes.slice(0, last + 1);
  const before = all.filter((p) => p.at <= story.openedAt).at(-1);
  const later = all.filter((p) => p.at > story.openedAt);
  // Opened in the same moment as the branch came: that one is the first, whichever GitHub wrote down first.
  const first = before?.after ?? (later[0]?.before === null ? later.shift()!.after : later[0]?.before) ?? story.headSha;
  const steps: Step[] = [{ from: null, to: first, at: story.openedAt, by: story.author, forced: false }];
  for (const p of later) {
    const now = steps.at(-1)!.to;
    if (p.after !== now) steps.push({ from: now, to: p.after, at: p.at, by: p.by, forced: p.forced });
  }
  // The list can be a moment behind.
  if (steps.at(-1)!.to !== story.headSha) steps.push({ from: steps.at(-1)!.to, to: story.headSha, at: story.commits.at(-1)?.at ?? steps.at(-1)!.at, by: null, forced: !story.commits.some((c) => c.sha === steps.at(-1)!.to) });
  return steps;
}

function fromCommits(story: PullStory): Step[] {
  const { commits, replaced, openedAt, author, headSha } = story;
  const steps: Step[] = [];
  const add = (s: Omit<Step, "from">) => steps.push({ from: steps.at(-1)?.to ?? null, ...s });
  for (const r of replaced) {
    if (steps.length === 0) add({ to: r.before, at: openedAt, by: author, forced: false });
    // More commits on top, before the next time they were replaced.
    else if (r.before !== null && r.before !== steps.at(-1)!.to) add({ to: r.before, at: r.at, by: null, forced: false });
    add({ to: r.after, at: r.at, by: r.by, forced: true });
  }
  const had = steps.length === 0 ? -1 : commits.findIndex((c) => c.sha === steps.at(-1)!.to);
  // The commits after a replacing that GitHub forgot can't be told from it.
  const left = steps.length > 0 && had < 0 ? [] : commits.slice(had + 1);
  let end: number | null = null;
  for (const c of left) {
    const at = Date.parse(c.at);
    const together = end !== null && at - end < TOGETHER_MS;
    const atOpening = replaced.length === 0 && (steps.length === 0 || (steps.length === 1 && c.at <= openedAt));
    end = at;
    if (steps.length > 0 && (together || atOpening)) Object.assign(steps.at(-1)!, { to: c.sha, ...(steps.length === 1 && replaced.length === 0 ? {} : { at: c.at }) });
    else add({ to: c.sha, at: steps.length === 0 ? openedAt : c.at, by: steps.length === 0 ? author : c.author, forced: false });
  }
  if (steps.length === 0) add({ to: headSha, at: openedAt, by: author, forced: false });
  if (steps.at(-1)!.to !== headSha) {
    if (steps.at(-1)!.to === null) steps.at(-1)!.to = headSha;
    else add({ to: headSha, at: commits.at(-1)?.at ?? openedAt, by: null, forced: false });
  }
  return steps;
}

/** Null = they are not among the commits of now. */
function commitsOf({ commits, total }: PullStory, { from, to, forced }: Step): CommitLine[] | null {
  const end = commits.findIndex((c) => c.sha === to);
  const start = from === null ? (total > commits.length ? -2 : -1) : commits.findIndex((c) => c.sha === from);
  if (end < 0 || forced || (from !== null && start < 0) || start === -2) return null;
  return commits.slice(start + 1, end + 1).map(({ sha, subject }) => ({ sha, subject }));
}
