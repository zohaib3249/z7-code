// Types only: the frontend reads them through shared/.
import type { RepoName } from "../../../shared/work.ts";

export interface PullRef extends RepoName {
  number: number;
}
export type CheckState = "ok" | "failed" | "running" | "skipped";
export interface PullCheck {
  name: string;
  state: CheckState;
  /** The pull request can't be merged without it. */
  required: boolean;
  /** Milliseconds; null = not finished, or not said. */
  took: number | null;
  url: string | null;
  /** The run of GitHub Actions it is part of. Null = another service: it can't be run again or read from here. */
  runId: number | null;
}
export type MergeStyle = "squash" | "merge" | "rebase";

export interface PullSummary extends PullRef {
  title: string;
  url: string;
  author: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  branch: string;
  headSha: string;
  /** Who made the newest commit: their name on GitHub, else what Git says. */
  headBy: string | null;
  /** All checks together. Null = there are none. */
  checks: CheckState | null;
  review: "approved" | "changes" | "needed" | null;
  /** `conflict` = GitHub can't put it together with the other branch; `behind` = that one must be brought in first. */
  mergeable: "yes" | "no" | "conflict" | "behind" | "checking";
  updatedAt: string;
  /** Missing: written down before it was asked for. */
  mergedAt?: string | null;
}
export interface Pull extends PullSummary {
  text: string;
  base: string;
  /** The branch is in somebody's copy of the repo. */
  fork: boolean;
  mergedAt: string | null;
  /** What GitHub calls it in one kind of question. */
  nodeId: string;
  checkList: PullCheck[];
  /** What the repo allows, the usual one first. */
  styles: MergeStyle[];
  /** The account that asks may merge. */
  mayMerge: boolean;
}

export interface PullComment {
  /** Unique over all kinds. */
  id: string;
  /** `talk` = under the pull request, `line` = on a line, `review` = the text of a review. */
  kind: "talk" | "line" | "review";
  author: string;
  bot: boolean;
  /** May change this repo, or belongs to its team. Everybody else is a stranger. */
  trusted: boolean;
  text: string;
  path: string | null;
  line: number | null;
  /** Of a comment on a line: which side the number counts on, and where several lines begin. */
  side?: "old" | "now";
  from?: { side: "old" | "now"; line: number } | null;
  /** The line is not in the changes any more; `line` is where it was. */
  past?: boolean;
  /** The comment on a line that this one answers. */
  replyTo: string | null;
  verdict: "approved" | "changes" | "comment" | null;
  url: string;
  at: string;
  updatedAt: string;
}

export interface NewPull {
  branch: string;
  base: string;
  title: string;
  text: string;
  draft: boolean;
}
export interface ReviewDraft {
  verdict: "approve" | "changes" | "comment";
  text: string;
  comments: LineWords[];
}
export interface LineWords {
  path: string;
  line: number;
  /** Left out = the file as it is now. */
  side?: "old" | "now";
  /** The first of several lines. */
  from?: { side: "old" | "now"; line: number } | null;
  text: string;
}

/** The commits of a pull request, and how they came. */
export interface PullStory {
  openedAt: string;
  author: string;
  headSha: string;
  branch: string;
  /** The commit of the other branch it is compared with. */
  baseSha: string;
  fork: boolean;
  /** More than are in `commits`: only the newest hundred are. */
  total: number;
  /** Oldest first. */
  commits: { sha: string; subject: string; body: string; author: string; at: string; plus: number; minus: number; parents: string[] }[];
  /** Where the commits before these are asked for. Null = there are none. */
  older: string | null;
  /** The branch was put on other commits. Null = GitHub forgot which. */
  replaced: { at: string; by: string | null; before: string | null; after: string | null }[];
}
/** Something was sent to a branch. `before` null = it was new. */
export interface Push {
  at: string;
  by: string | null;
  before: string | null;
  after: string;
  forced: boolean;
}

/** One thing somebody wrote, wherever it stands. */
export interface TalkWords {
  /** As in `PullComment`; "text" = the text at the top. */
  id: string;
  who: string;
  bot: boolean;
  text: string;
  url: string;
  at: string;
}
/** An issue, a discussion or a pull request, with what was said there last. */
export interface Talk extends PullRef {
  kind: "issue" | "pull" | "talk";
  title: string;
  url: string;
  words: TalkWords[];
  /** Who was made responsible for it. */
  given: { at: string; by: string; to: string }[];
}
