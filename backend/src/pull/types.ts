// Types only: the frontend reads them through shared/team.ts.
import type { CopyLeftover } from "../../../shared/work.ts";
import type { Pull, PullComment, PullSummary } from "../github/pullTypes.ts";
import type { RepoName } from "../../../shared/work.ts";
import type { PullChanges } from "../automations/types.ts";
import type { DecisionRow } from "../inbox/types.ts";

/** The chat's branch in its folder on this computer. */
export interface BranchState {
  /** Commits that the branch it goes into doesn't have. */
  commits: number;
  /** Commits that are not on GitHub, newest first; `more` = how many are not listed. */
  toPush: string[];
  more: number;
  /** Changed files that are in no commit. */
  unsaved: number;
  /** Commits somebody else pushed to this branch that are not here. */
  others: { count: number; by: string[] };
  /** The branch it goes into has changes of the same lines. */
  conflict: boolean;
  /** In a repo inside: commits of the user from before the chat that are not on GitHub and would go along. */
  own: string[];
}

/** What Claude does or did about a comment, when no reply waits for the user. */
export interface CommentWork {
  state: "working" | "change" | "failed";
  /** What has to change, or what went wrong. */
  text: string;
}
export interface PullTalk extends PullComment {
  mine: boolean;
  /** A drafted reply to it. */
  reply: DecisionRow | null;
  work: CommentWork | null;
}

/** What Claude can be asked to do about a pull request. */
/** `accepted` = commit only what the user accepted in the Changes tab. */
export type PullTask = "checks" | "main" | "commit" | "accepted" | "others";

export interface PullView {
  /** Where the repo is on GitHub, also when this chat can't have a pull request. */
  on?: RepoName | null;
  /** Why this chat can't have a pull request, for the user. */
  not: string | null;
  branch: string | null;
  /** A repo inside is on GitHub, but the work there is on no branch of its own. */
  needsBranch?: boolean;
  /** The branch it goes into. */
  base: string;
  /** Null = its folder is not there (any more). */
  here: BranchState | null;
  pull: Pull | null;
  comments: PullTalk[];
  /** One of this branch that was merged and is not about what the chat does. */
  earlier: { number: number; url: string; mergedAt: string } | null;
  /** GitHub could not be asked; what is shown may be old. */
  problem: string | null;
  /** Repos inside the repo. Each has pull requests of its own; asked for with its `path`. */
  inner: InnerPull[];
  /** For a new one. */
  title: string;
  text: string;
}

export interface InnerPull {
  path: string;
  /** It can have a pull request. */
  can: boolean;
  commits: number;
  unsaved: number;
  pull: Pick<Pull, "number" | "state"> | null;
}
/** Nothing was sent yet: these commits of the user would go along, and nobody asked them. */
export interface OwnGoAlong {
  own: string[];
}

/** What is left of a merged branch on this computer. */
export type PutAway = { gone: true } | ({ gone: false } & Pick<CopyLeftover, "files" | "commits" | "own">);

// ---------- all of a repo ----------

/** An open pull request of the repo, whoever made it. */
export interface OpenPull extends PullSummary {
  base: string;
  fork: boolean;
  /** Made by one of the user's accounts. */
  mine: boolean;
}
/** A branch no open pull request is about. */
export interface FreeBranch {
  name: string;
  where: "here" | "github" | "both";
  /** Of its newest commit. */
  by: string;
  at: string;
  subject: string;
}
export interface RepoPulls {
  repo: RepoName;
  /** The branch everything goes back into. */
  main: string;
  open: OpenPull[];
  /** Open ones that are not listed. */
  more: number;
  /** Where the next page begins. Null = these are all. */
  next: string | null;
  /** False = this account can only read. Null = not known. */
  mayPush: boolean | null;
  branches: FreeBranch[];
  moreBranches: number;
  /** What could not be asked; the rest is shown all the same. */
  problem: string | null;
}

/** More of the open ones, or those that fit `find`. */
export interface MorePulls {
  find: string;
  /** In the state that was asked for. */
  open: OpenPull[];
  next: string | null;
}

export interface CommitLine {
  sha: string;
  subject: string;
}
/** What a new pull request from a branch would send. */
export interface NewFrom {
  branch: string;
  base: string;
  /** Branches it can go into. */
  bases: string[];
  /** The commit it would end with. What the user saw is what is sent. */
  head: string;
  /** Newest first. */
  commits: CommitLine[];
  more: number;
  /** Not on GitHub: they are pushed with the click. */
  toPush: number;
  /** The branch itself is not there either. */
  onlyHere: boolean;
  /** Changed files in the folder where it is open, in no commit. */
  unsaved: number;
  /** The branch it goes into changed the same lines. */
  conflict: boolean;
  /** One that is open already. */
  existing: { number: number; title: string } | null;
  /** Why it can't be made, and what to do. */
  not: string | null;
  title: string;
  text: string;
}
export interface PullWords {
  title: string;
  text: string;
}

/** One that is not of this chat. */
export interface OnePull {
  pull: Pull;
  mine: boolean;
  comments: PullTalk[];
}

export interface PullCommit {
  sha: string;
  subject: string;
  body: string;
  author: string;
  at: string;
  plus: number;
  minus: number;
  /** It brings another branch in. */
  merge: boolean;
}
/** What the author sent at one time. */
export interface Revision {
  n: number;
  /** The state before. Null = the first one: all that was there when it was opened. */
  from: string | null;
  /** Null = GitHub no longer says which commit it was. */
  to: string | null;
  at: string;
  by: string | null;
  /** The commits from before were replaced. */
  forced: boolean;
  /** Oldest first. Null = they were replaced later. */
  commits: CommitLine[] | null;
}
export interface Revisions {
  /** Oldest first. */
  revisions: Revision[];
  /** GitHub does not say when they were sent, so they stand together by when they were made. */
  guessed: boolean;
}
/** A part of a pull request. Null = all of it. */
export type PullPart = { commit: string } | { from: string | null; to: string } | null;
export interface PartChanges extends PullChanges {
  /** The newest state of the other branch came in too; it is left out. `rough` = that was not possible, so some of it may be among the lines. */
  brought: { base: string; rough: boolean } | null;
}
