// Types only: the frontend reads them through shared/team.ts.
import type { DoStep } from "../../../shared/doing.ts";
import type { ChatMode, RepoName } from "../../../shared/work.ts";
import type { PageChange } from "../automations/types.ts";
import type { PullComment, PullRef } from "../github/pullTypes.ts";

/** Where a drafted answer goes. */
export type ReplyTo = { kind: "ticket"; key: string; commentId: string } | { kind: "pull"; ref: PullRef; comment: Pick<PullComment, "id" | "kind" | "replyTo"> };

/** Something that waits for the user. One record, wherever it is shown (chat or Inbox). */
/** A pull request explained to the one who has to say yes. */
export interface ReviewExplain {
  /** What it does and why. */
  what: string;
  /** The core of it, in the order it happens. */
  logic: { title: string; text: string; path: string | null; line: number | null }[];
  /** `main` = read these; the others only follow from them. */
  files: { path: string; text: string; main: boolean; plus: number; minus: number }[];
  /** What could go wrong once it is merged. */
  risks: string[];
}
export interface DecisionKinds {
  /** An agent wants to do something. */
  allow: {
    details: {
      tool: string;
      input: Record<string, unknown>;
      /** What it wants to do, in plain words. */
      words: string;
      /** The agent's own reason, if it gave one. */
      why: string | null;
      /** The guardrail that asks, by its title. */
      guardrail: string | null;
      /** What "Always in this chat" would allow. Null = it can't be allowed for good. */
      always: string | null;
    };
    answer: { choice: "once" | "chat" | "no"; text?: string };
  };
  question: {
    details: { questions: { id: string; question: string; options: { label: string; note: string | null }[]; multiple: boolean }[] };
    answer: { answers: Record<string, string[]>; text?: string };
  };
  plan: {
    details: {
      itemId: string;
      /** What is not known is null or empty. */
      problem?: string | null;
      steps?: string[];
      files?: number | null;
      minutes?: number | null;
      dollars?: number | null;
    };
    answer: { choice: "start" | "change" | "no"; text?: string };
  };
  /** A chat reached its time limit. */
  limit: {
    details: { what: "time"; limit: number; used: number };
    answer: { choice: "more" | "stop" };
  };
  /** A drafted answer to a comment. */
  reply: {
    details: {
      from: string;
      message: string;
      draft: string;
      because: string | null;
      url: string | null;
      /** "APP-142 in Jira" */
      place: string;
      /** The ticket or pull request it is about, by name. */
      about: string;
      /** Who wrote the draft. */
      by: string;
      to: ReplyTo;
    };
    answer: { choice: "send" | "skip"; text?: string };
  };
  /** A drafted review of a pull request. */
  review: {
    details: {
      verdict: string;
      comments: { id: string; path: string; line: number; text: string; /** The line and its neighbours, to find it again when something is pushed. */ code?: string; before?: string | null; after?: string | null }[];
      url: string | null;
      ref: PullRef;
      title: string;
      /** Who asked for it. */
      author: string;
      headSha: string;
      files: number;
      /** What it changes, in plain words. Not there in reviews from before this was asked. */
      explain?: ReviewExplain;
      plus?: number;
      minus?: number;
      branch?: string;
      /** The branch is in somebody's copy of the repo: it can't be changed from here. */
      fork?: boolean;
      /** The user made it: GitHub lets nobody approve their own. */
      own?: boolean;
      /** What other repos use too. */
      touches?: { repo: string; text: string; sure: boolean }[];
      /** Files that were too long to read whole. */
      partly?: string[];
    };
    /** `text` = what stands above the comments. `withFix` = first push what was changed for it here. `draftIds` = comments of the user. `headSha` = the newest commit the user saw. */
    answer: { choice: "approve" | "changes" | "comment" | "skip"; commentIds: string[]; draftIds?: string[]; headSha?: string; text?: string; withFix?: boolean };
  };
  ticket: {
    details: {
      key: string;
      title: string;
      asked: string;
      /** Null = it has no date; then the app only doesn't know in which repo to start. */
      due: string | null;
      repo: RepoName | null;
      branch: string;
      mode: ChatMode;
      agent: string | null;
      url: string | null;
    };
    answer: { choice: "start" | "skip"; repo?: RepoName };
  };
  /** An automation needs the user: it gave up, it reminds, or it wants to push. */
  note: {
    details: { text: string; yes: string | null; no: string; url: string | null; href: string | null; /** Pages that would change. */ files?: PageChange[] };
    answer: { choice: "yes" | "no" };
  };
  /** Work that goes on by itself wants to open its pull request, or can't go on. Own words go to the chat. */
  auto: {
    details: { what: "pull" | "held"; text: string; yes: string; no: string; pull: { title: string; text: string } | null };
    answer: { choice: "yes" | "no"; text?: string };
  };
  /** Something in the app that Claude was asked to do. `runs` = what a yes runs, as looked up when the card was made. */
  do: {
    details: { steps: DoStep[]; why: string; then: string | null; runs: { name: string; given: Record<string, unknown>; with: Record<string, unknown> }[] };
    answer: { choice: "yes" | "no"; text?: string };
  };
}
export type DecisionKind = keyof DecisionKinds;

/** `answering` = the answer is being carried out; `gone` = no longer needed. */
export type DecisionStatus = "open" | "answering" | "answered" | "gone";

interface DecisionOf<K extends DecisionKind> {
  id: string;
  kind: K;
  /** What it belongs to, unique; for example the chat item it is about. */
  key: string;
  threadId: string | null;
  projectId: string | null;
  title: string;
  details: DecisionKinds[K]["details"];
  status: DecisionStatus;
  answer: DecisionKinds[K]["answer"] | null;
  /** Why it is `gone`, for the user. */
  goneReason: string | null;
  createdAt: string;
  answeredAt: string | null;
}
export type Decision<K extends DecisionKind = DecisionKind> = { [P in K]: DecisionOf<P> }[K];
export type DecisionAnswer = DecisionKinds[DecisionKind]["answer"];

/** One line of the Inbox: a ticket, a pull request, an issue, or a question of an agent, with the last thing that happened there. */
export interface FeedRow {
  /** "pull:…", "ticket:…", "issue:…", "talk:…" or "decision:<id>". */
  key: string;
  from: "github" | "jira" | "agent";
  title: string;
  /** Where it is, in words. */
  place: string;
  who: string | null;
  text: string;
  at: string;
  /** Somebody names the user there. */
  named: boolean;
  /** Only the user can go on with it. */
  needs: boolean;
  decisionId: string | null;
  /** The app has a page about it. */
  watched: boolean;
  url: string | null;
  unread: boolean;
  /** Put away by the user, until something new happens. */
  archived: boolean;
}
export interface FeedView {
  /** Newest first. */
  rows: FeedRow[];
  readAt: string | null;
  reading: boolean;
}
export type FeedMark = "seen" | "unseen" | "archive" | "back";

/** With the names of its repo and chat, for a list. */
export type DecisionRow = Decision & { repo: string | null; chat: string | null };
