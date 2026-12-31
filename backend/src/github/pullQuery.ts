import type { CheckState, MergeStyle, Pull, PullCheck, PullComment, PullStory, PullSummary, Talk, TalkWords } from "./pullTypes.ts";

const SUMMARY = `number title url isDraft state updatedAt mergedAt headRefName headRefOid reviewDecision mergeable mergeStateStatus author { login }
  repository { name owner { login } }
  commits(last: 1) { nodes { commit { author { name user { login } } statusCheckRollup { state } } } }`;

export const MINE_QUERY = `query Mine($own: String!, $review: String!, $merged: String!, $involved: String!) {
  own: search(type: ISSUE, first: 50, query: $own) { nodes { ... on PullRequest { ${SUMMARY} } } }
  toReview: search(type: ISSUE, first: 50, query: $review) { nodes { ... on PullRequest { ${SUMMARY} } } }
  involved: search(type: ISSUE, first: 50, query: $involved) { nodes { ... on PullRequest { ${SUMMARY} } } }
  merged: search(type: ISSUE, first: 20, query: $merged) { nodes { ... on PullRequest { ${SUMMARY} } } }
}`;

const WORDS = "databaseId body url createdAt author { __typename login }";
const TALK = `__typename number title url updatedAt createdAt body author { __typename login } repository { name owner { login } }`;
/** Issues the user is part of, pull requests that name them, and issues that were given to them. */
export const NAMED_QUERY = `query Named($issues: String!, $pulls: String!) {
  issues: search(type: ISSUE, first: 30, query: $issues) { nodes { ... on Issue { ${TALK}
    comments(last: 30) { nodes { ${WORDS} } }
    timelineItems(last: 5, itemTypes: [ASSIGNED_EVENT]) { nodes { ... on AssignedEvent { createdAt actor { login } assignee { ... on User { login } } } } }
  } } }
  pulls: search(type: ISSUE, first: 30, query: $pulls) { nodes { ... on PullRequest { ${TALK}
    comments(last: 30) { nodes { ${WORDS} } }
    reviews(last: 15) { nodes { ${WORDS} } }
    reviewThreads(last: 15) { nodes { comments(last: 5) { nodes { ${WORDS} } } } }
  } } }
}`;
/** Apart, because an older GitHub of a company has no discussions. */
export const TALKS_QUERY = `query Talks($talks: String!) {
  talks: search(type: DISCUSSION, first: 20, query: $talks) { nodes { ... on Discussion { ${TALK}
    comments(last: 20) { nodes { ${WORDS} replies(last: 10) { nodes { ${WORDS} } } } }
  } } }
}`;

interface WordsNode {
  databaseId: number;
  body: string;
  url: string;
  createdAt: string;
  author: { __typename: string; login: string } | null;
}
type Many<T> = { nodes: (T | null)[] };
export interface TalkNode extends Omit<WordsNode, "databaseId"> {
  __typename: "Issue" | "PullRequest" | "Discussion";
  number: number;
  title: string;
  updatedAt: string;
  repository: { name: string; owner: { login: string } };
  comments: Many<WordsNode & { replies?: Many<WordsNode> }>;
  reviews?: Many<WordsNode>;
  reviewThreads?: Many<{ comments: Many<WordsNode> }>;
  timelineItems?: Many<{ createdAt?: string; actor?: { login: string } | null; assignee?: { login?: string } | null }>;
}

const full = <T>(list: Many<T> | undefined): T[] => (list?.nodes ?? []).filter((n): n is Awaited<T> & T => n !== null && n !== undefined);
export function talkOf(host: string, n: TalkNode): Talk {
  const words = (kind: PullComment["kind"] | "text", w: WordsNode | Omit<WordsNode, "databaseId">): TalkWords => ({ id: "databaseId" in w ? `${kind}:${w.databaseId}` : kind, who: w.author?.login ?? "ghost", bot: w.author?.__typename === "Bot", text: w.body ?? "", url: w.url, at: w.createdAt });
  return {
    host,
    owner: n.repository.owner.login,
    name: n.repository.name,
    number: n.number,
    kind: n.__typename === "Issue" ? "issue" : n.__typename === "PullRequest" ? "pull" : "talk",
    title: n.title,
    url: n.url,
    words: [
      words("text", n),
      ...full(n.comments).flatMap((c) => [words("talk", c), ...full(c.replies).map((r) => words("talk", r))]),
      ...full(n.reviews).map((c) => words("review", c)),
      ...full(n.reviewThreads).flatMap((t) => full(t.comments).map((c) => words("line", c))),
    ].filter((w) => w.text.trim() !== ""),
    given: full(n.timelineItems).flatMap((e) => (e.createdAt && e.assignee?.login ? [{ at: e.createdAt, by: e.actor?.login ?? "GitHub", to: e.assignee.login }] : [])),
  };
}

export const LOOK_QUERY = `query Look($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed viewerDefaultMergeMethod viewerPermission
    pullRequest(number: $number) {
      id number title url isDraft state updatedAt headRefName headRefOid reviewDecision mergeable mergeStateStatus author { login }
      repository { name owner { login } }
      body baseRefName mergedAt isCrossRepository
      commits(last: 1) { nodes { commit { author { name user { login } } statusCheckRollup { state contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status conclusion startedAt completedAt detailsUrl isRequired(pullRequestNumber: $number) checkSuite { workflowRun { databaseId } } }
        ... on StatusContext { context state targetUrl isRequired(pullRequestNumber: $number) }
      } } } } } }
    }
  }
}`;

/** Those of a repo in one state, the last changed first, fifty at a time. */
export const OPEN_QUERY = `query Open($owner: String!, $name: String!, $states: [PullRequestState!]!, $after: String) {
  repository(owner: $owner, name: $name) {
    viewerPermission
    pullRequests(states: $states, first: 50, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount pageInfo { endCursor hasNextPage } nodes { ${SUMMARY} baseRefName isCrossRepository } }
  }
}`;
/** `repository` = an account that may not see it gets a no, and not an empty list. */
export const FIND_QUERY = `query Find($owner: String!, $name: String!, $q: String!, $after: String) {
  repository(owner: $owner, name: $name) { id }
  search(type: ISSUE, first: 50, query: $q, after: $after) { pageInfo { endCursor hasNextPage } nodes { ... on PullRequest { ${SUMMARY} baseRefName isCrossRepository } } }
}`;

const COMMITS = "totalCount pageInfo { startCursor hasPreviousPage } nodes { commit { oid messageHeadline messageBody committedDate additions deletions author { name user { login } } parents(first: 2) { nodes { oid } } } }";
/** Its commits, and when they were replaced. */
export const STORY_QUERY = `query Story($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      createdAt headRefOid headRefName baseRefOid isCrossRepository author { login }
      commits(last: 100) { ${COMMITS} }
      timelineItems(last: 100, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) { nodes { ... on HeadRefForcePushedEvent { createdAt actor { login } beforeCommit { oid } afterCommit { oid } } } }
    }
  }
}`;

/** The commits before those. */
export const OLDER_QUERY = `query Older($owner: String!, $name: String!, $number: Int!, $before: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { commits(last: 100, before: $before) { ${COMMITS} } } }
}`;

/** Stands in a change in place of its lines. */
export const TOO_BIG = "(too big for GitHub to show)";

export const READY_QUERY = `mutation Ready($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`;

export interface Node {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  state: "OPEN" | "CLOSED" | "MERGED";
  updatedAt: string;
  mergedAt: string | null;
  headRefName: string;
  headRefOid: string;
  reviewDecision: string | null;
  mergeable: string;
  mergeStateStatus: string;
  author: { login: string } | null;
  repository: { name: string; owner: { login: string } };
  commits: { nodes: { commit: { author?: { name: string | null; user: { login: string } | null } | null; statusCheckRollup: { state: string; contexts?: { nodes: Context[] } } | null } }[] };
}
interface Context {
  __typename: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  detailsUrl?: string | null;
  isRequired?: boolean;
  checkSuite?: { workflowRun: { databaseId: number } | null } | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
}
interface Forward {
  endCursor: string | null;
  hasNextPage: boolean;
}
export type OpenNode = Node & { baseRefName: string; isCrossRepository: boolean };
export interface OpenList {
  repository: { viewerPermission: string | null; pullRequests: { totalCount: number; pageInfo: Forward; nodes: OpenNode[] } } | null;
}
export interface FoundList {
  search: { pageInfo: Forward; nodes: OpenNode[] };
}
/** Where the next page begins. Null = this was the last. */
export const nextOf = ({ endCursor, hasNextPage }: Forward): string | null => (hasNextPage ? endCursor : null);
interface Oid {
  oid: string;
}
export interface CommitNodes {
  totalCount: number;
  pageInfo: { startCursor: string | null; hasPreviousPage: boolean };
  nodes: { commit: Oid & { messageHeadline: string; messageBody: string; committedDate: string; additions: number; deletions: number; author: { name: string | null; user: { login: string } | null } | null; parents: { nodes: Oid[] } } }[];
}
export interface StoryNode {
  createdAt: string;
  headRefOid: string;
  headRefName: string;
  baseRefOid: string;
  isCrossRepository: boolean;
  author: { login: string } | null;
  commits: CommitNodes;
  timelineItems: { nodes: { createdAt: string; actor: { login: string } | null; beforeCommit: Oid | null; afterCommit: Oid | null }[] };
}
export interface Look {
  repository: {
    squashMergeAllowed: boolean;
    mergeCommitAllowed: boolean;
    rebaseMergeAllowed: boolean;
    viewerDefaultMergeMethod: string;
    viewerPermission: string | null;
    pullRequest: (Node & { id: string; body: string; baseRefName: string; isCrossRepository: boolean }) | null;
  } | null;
}

const ALL: Record<string, CheckState> = { SUCCESS: "ok", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "running" };
const REVIEW: Record<string, PullSummary["review"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "needed" };

export const openOf = (host: string, n: OpenNode) => ({ ...summaryOf(host, n), base: n.baseRefName, fork: n.isCrossRepository });

export function summaryOf(host: string, n: Node): PullSummary {
  const newest = n.commits.nodes[0]?.commit.author;
  const all = n.commits.nodes[0]?.commit.statusCheckRollup?.state;
  return {
    host,
    owner: n.repository.owner.login,
    name: n.repository.name,
    number: n.number,
    title: n.title,
    url: n.url,
    // An account that was removed.
    author: n.author?.login ?? "ghost",
    state: n.state === "MERGED" ? "merged" : n.state === "CLOSED" ? "closed" : "open",
    draft: n.isDraft,
    branch: n.headRefName,
    headSha: n.headRefOid,
    headBy: newest?.user?.login ?? newest?.name ?? null,
    checks: all === undefined ? null : (ALL[all] ?? "running"),
    review: REVIEW[n.reviewDecision ?? ""] ?? null,
    mergeable: n.mergeable === "CONFLICTING" || n.mergeStateStatus === "DIRTY" ? "conflict" : n.mergeable === "UNKNOWN" ? "checking" : n.mergeStateStatus === "BEHIND" ? "behind" : n.mergeStateStatus === "BLOCKED" || n.mergeStateStatus === "DRAFT" ? "no" : "yes",
    updatedAt: n.updatedAt,
    mergedAt: n.mergedAt,
  };
}

export function pullOf(host: string, { repository: r }: Look): Pull {
  const p = r!.pullRequest!;
  const allowed: [MergeStyle, boolean][] = [["squash", r!.squashMergeAllowed], ["merge", r!.mergeCommitAllowed], ["rebase", r!.rebaseMergeAllowed]];
  const usual = r!.viewerDefaultMergeMethod.toLowerCase();
  return {
    ...summaryOf(host, p),
    text: p.body,
    base: p.baseRefName,
    fork: p.isCrossRepository,
    mergedAt: p.mergedAt,
    nodeId: p.id,
    checkList: (p.commits.nodes[0]?.commit.statusCheckRollup?.contexts?.nodes ?? []).map(checkOf),
    styles: allowed.filter(([, on]) => on).map(([style]) => style).sort((a, b) => Number(b === usual) - Number(a === usual)),
    mayMerge: mayWrite(r!.viewerPermission),
  };
}

export const mayWrite = (permission: string | null): boolean => ["ADMIN", "MAINTAIN", "WRITE"].includes(permission ?? "");

export const commitsOf = ({ nodes, pageInfo }: CommitNodes): Pick<PullStory, "commits" | "older"> => ({
  commits: nodes.map(({ commit: c }) => ({ sha: c.oid, subject: c.messageHeadline, body: c.messageBody.trim(), author: c.author?.user?.login ?? c.author?.name ?? "somebody", at: c.committedDate, plus: c.additions, minus: c.deletions, parents: c.parents.nodes.map((p) => p.oid) })),
  older: pageInfo.hasPreviousPage ? pageInfo.startCursor : null,
});

/** Oldest first, as the author sent them. */
export function storyOf(n: StoryNode): PullStory {
  return {
    openedAt: n.createdAt,
    author: n.author?.login ?? "ghost",
    headSha: n.headRefOid,
    branch: n.headRefName,
    baseSha: n.baseRefOid,
    fork: n.isCrossRepository,
    total: n.commits.totalCount,
    ...commitsOf(n.commits),
    replaced: n.timelineItems.nodes.filter((e) => e?.createdAt !== undefined).map((e) => ({ at: e.createdAt, by: e.actor?.login ?? null, before: e.beforeCommit?.oid ?? null, after: e.afterCommit?.oid ?? null })),
  };
}

function checkOf(c: Context): PullCheck {
  const required = c.isRequired === true;
  if (c.__typename === "StatusContext") return { name: c.context ?? "Check", state: ALL[c.state ?? ""] ?? "running", required, took: null, url: c.targetUrl ?? null, runId: null };
  const took = c.startedAt && c.completedAt ? Math.max(0, Date.parse(c.completedAt) - Date.parse(c.startedAt)) : null;
  const state = c.status !== "COMPLETED" ? "running" : c.conclusion === "SUCCESS" || c.conclusion === "NEUTRAL" ? "ok" : c.conclusion === "SKIPPED" ? "skipped" : "failed";
  return { name: c.name ?? "Check", state, required, took, url: c.detailsUrl ?? null, runId: c.checkSuite?.workflowRun?.databaseId ?? null };
}
