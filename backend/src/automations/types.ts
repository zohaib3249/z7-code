import type { Pull, PullRef } from "../github/pullTypes.ts";
import type { BoardPlace } from "../jira/types.ts";
// Types only: the frontend reads them through shared/team.ts.
import type { FileDiff, RepoName } from "../../../shared/work.ts";

/** When it stops for the user. */
export type StopAt = "needed" | "change" | "push";

export type Trigger =
  /** A ticket is given to the user. */
  | { kind: "ticket" }
  | { kind: "label"; label: string }
  /** On the user's own pull requests. */
  | { kind: "check" }
  | { kind: "comment" }
  | { kind: "merged" }
  /** GitHub can't put it together with the branch it goes into. */
  | { kind: "conflict" }
  /** Somebody else pushed to it. */
  | { kind: "commits" }
  | { kind: "approved" }
  /** Without a merge. */
  | { kind: "closed" }
  | { kind: "waiting"; days: number }
  /** Somebody asks for the user's review. */
  | { kind: "review" }
  /** Somebody names the user, anywhere else than on their own pull request. */
  | { kind: "mention" }
  /** 0 = Sunday. `at` = "09:00", in the time of this computer. */
  | { kind: "time"; days: number[]; at: string };

export interface AutomationFields {
  title: string;
  /** What it does, in the user's words; the agent gets it too. */
  what: string;
  /** The agent's name. Null = no agent, it only reminds. */
  agent: string | null;
  /** Null = every repo. */
  repo: RepoName | null;
  stop: StopAt;
  trigger: Trigger;
  /** Opens a pull request when there is something in it. */
  opensPull: boolean;
}

export interface Automation extends AutomationFields {
  id: string;
  /** Made by the user; can be deleted. */
  own: boolean;
  on: boolean;
  agentTitle: string | null;
  /** It can only prepare something, whatever `stop` says. */
  onlyDrafts: boolean;
  last: { said: string; at: string } | null;
  nextAt: string | null;
}

/** `waiting` = in line; `needs` = the user has to do something. */
export type RunState = "waiting" | "working" | "needs" | "done" | "failed" | "stopped";
export interface AutomationRun {
  id: string;
  automationId: string;
  automation: string;
  /** Null = not about one repo. */
  repo: RepoName | null;
  state: RunState;
  /** What it does or did, in one line. */
  said: string;
  at: string;
  endedAt: string | null;
  threadId: string | null;
  /** What it waits for. */
  decisionId: string | null;
  /** A page of the app about it. */
  href: string | null;
}

/** One ticket or pull request in the tree. */
export interface WatchedRow {
  key: string;
  kind: "ticket" | "pull";
  title: string;
  /** Its number: "APP-133" or "324". */
  number: string;
  repo: RepoName | null;
  account: string | null;
  url: string;
  state: { text: string; tone: "ask" | "good" | "bad" | "quiet" };
  /** How far the user's review of it is. Null = nobody asked for one. */
  review: ReviewRow["state"] | null;
}
export interface Connected {
  jira: {
    state: "none" | "ok" | "signed-out" | "unreachable";
    /** Open ones that are the user's or name them, wherever they stand. */
    tickets: WatchedRow[];
    problem: string | null;
    boards: BoardPlace[];
    /** Why there are no boards, for the user. */
    noBoards: string | null;
    /** It is being looked up which ticket is on which board. */
    placing: boolean;
  };
  github: { host: string; login: string; problem: string | null; repos: { repo: RepoName; open: number; pulls: WatchedRow[] }[] }[];
  /** Pull requests the user opened by a link, to have them reviewed. */
  opened: WatchedRow[];
  /** How many wait for the user, see `NeedsView.count`. */
  needYou: number;
  readAt: string | null;
  reading: boolean;
}
/** A pull request that waits for the user's review. */
export interface ReviewRow {
  key: string;
  ref: PullRef;
  title: string;
  author: string;
  url: string;
  updatedAt: string;
  state: "new" | "waiting" | "reading" | "ready" | "sent" | "failed";
  said: string;
  /** The review that waits for an answer. */
  decisionId: string | null;
}
export interface NeedsView {
  /** On the page of the automations. */
  count: number;
  /** Everything, without what the user put away. */
  inbox: number;
  /** Asked for, and not read by anybody. */
  reviews: ReviewRow[];
}
export interface ReviewList {
  asked: ReviewRow[];
  /** Read because the user gave a link. */
  others: ReviewRow[];
}
export type PullAbout = Pick<Pull, "title" | "author" | "url" | "state" | "draft" | "branch" | "base" | "checks" | "text" | "fork" | "headSha" | "headBy"> & { ref: PullRef; own: boolean };
/** A line of the changes, or some: the last one, and where they begin. Lines are counted in the file as it was ("old") or as it is now. */
export interface CodePlace {
  side: "old" | "now";
  line: number;
  /** Null = only one line. */
  from: { side: "old" | "now"; line: number } | null;
}
export interface PullFile {
  path: string;
  /** Its name before. */
  from: string | null;
  kind: "new" | "deleted" | "moved" | "changed";
  plus: number;
  minus: number;
  /** Anything but `lines`: why they are not shown. */
  state: FileDiff["state"];
  /** About how many lines there are to show. */
  rows: number;
}
/** What a pull request changes, as it is now on GitHub. */
export interface PullChanges {
  headSha: string;
  /** Who pushed last. */
  headBy: string | null;
  files: PullFile[];
  plus: number;
  minus: number;
}
/** A comment of the user that is not on GitHub yet. */
export interface PullDraft {
  id: string;
  path: string;
  text: string;
  /** What it was written about. */
  code: string;
  was: CodePlace;
  /** Where it stands in the changes that are looked at. Null = these lines are gone. */
  place: CodePlace | null;
}
/** A comment on a line that stands on GitHub. */
export interface PullRemark {
  id: string;
  author: string;
  /** Written by one of the user's own accounts. */
  mine: boolean;
  text: string;
  path: string;
  /** Null = these lines are not in the changes any more. */
  place: CodePlace | null;
  /** The comment it answers. */
  replyTo: string | null;
  url: string;
  at: string;
}
/** The chat that changes what a review found. */
export interface ReviewFix {
  threadId: string;
  commentIds: string[];
  /** `ready` = there is something to send. `nothing` = it ended and changed nothing. */
  state: "working" | "needs" | "ready" | "nothing" | "gone";
  /** First lines of the commits that are not on GitHub yet. */
  commits: string[];
  /** Files that are not committed. */
  unsaved: number;
}
export interface WatchedEvent {
  key: string;
  who: string;
  text: string;
  at: string;
  tone: "person" | "agent" | "bad" | "quiet";
  url: string | null;
}
export interface WatchedView {
  row: WatchedRow;
  events: WatchedEvent[];
  /** The one that waits: a drafted reply, a plan, a question. A review stands below. */
  decisionId: string | null;
  threadId: string | null;
  /** The review of it: asked for by somebody, or by the user. */
  review: ReviewRow | null;
  /** The app can write a reply when the user asks for it. */
  canDraft: boolean;
}

export interface AutomationsView {
  automations: Automation[];
  /** Draft a reply when somebody names the user; its switch stands above the tree. */
  mention: Automation;
  runs: AutomationRun[];
}

/** Something the next agent should know, written while a branch was worked on. */
export interface RepoNote {
  id: string;
  text: string;
  at: string;
}
/** Notes of a branch that are not in the pages of the skills repo yet. */
export interface WaitingNotes {
  repo: string;
  branch: string;
  count: number;
}
/** A page of the team as it is and as it would be. */
export interface PageChange {
  path: string;
  /** Null = a new page. */
  before: string | null;
  after: string;
}

/** What Claude made of a sentence; nothing is saved until the user says so. */
export interface AutomationDraft {
  /** Null = it can't be done; `said` tells why. */
  fields: AutomationFields | null;
  said: string;
}

export interface TodayView {
  now: { id: string; title: string; said: string; href: string | null }[];
  done: { id: string; said: string; href: string | null }[];
}
