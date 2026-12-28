// Types only: the frontend reads them through shared/team.ts.
import type { PageChange, WaitingNotes } from "../automations/types.ts";
import type { Job } from "../jobs/types.ts";
import type { SkillPlace } from "../skills/types.ts";

/** When agents read a rule file. `files` = when files like `files` change; `needed` = when the task is about it. */
export type RuleWhen = "always" | "ui" | "tests" | "files" | "needed";

export interface RuleRef {
  /** `also` = read by Claude Code itself, only shown here. */
  place: Exclude<SkillPlace, "builtin" | "plugin"> | "also";
  /** Below the folder of its place: `code.md`, `rules/ui.md`, `git.md`. */
  path: string;
}

export interface RuleFields {
  when: RuleWhen;
  /** Which files, for `files`: `migrations/**`, `*.sql`. */
  files: string[];
  /** What it is about, for `needed`. */
  about: string | null;
  text: string;
}

export interface RuleRow extends RuleRef, Omit<RuleFields, "text"> {
  title: string;
  /** Why it is not used, when it can't be. */
  broken: string | null;
  /** Should always be in view but is too long for that: agents are told to open it first. */
  tooLong: boolean;
}

export interface RuleList {
  rules: RuleRow[];
  /** The team rules repo is set but not there. */
  note: string | null;
  /** Where a new file for every repo is written. */
  everyRepo: "computer" | "team";
}

export interface RuleFile extends RuleRef, RuleFields {
  title: string;
  /** Its place on this computer, for the user. */
  file: string;
  version: string;
  problems: string[];
}

/** One thing a chat starts with. */
export interface GivenItem {
  kind: "rule" | "page" | "skill" | "agent" | "repo";
  title: string;
  /** What is in it. */
  about: string | null;
  /** When the agent reads it. */
  when: string | null;
  /** Its page in the app. */
  href: string | null;
  /** Why it is not used, or not as it should be. */
  warning: string | null;
}
/** What a chat knows from the start: exactly what Claude is told, by name. */
export interface Given {
  items: GivenItem[];
  /** Something about all of it, like a rules repo that is gone. */
  warning: string | null;
}

/** A change that another repo may feel. */
export interface Touch {
  repo: string;
  /** "stream tweets-{env}". */
  what: string;
  path: string;
  /** In the new file. Null = the whole file. */
  line: number | null;
  /** False = only a part of its name is there, or the file that uses it changed: say "may". */
  sure: boolean;
  /** For the user. */
  text: string;
}

/** What the rule writer was asked. `learn` = from the last pull requests, `disagree` = look for rules that don't fit together. */
export interface RuleAsked {
  kind: "say" | "learn" | "disagree";
  text: string;
  /** For every repo instead of this one. */
  everyRepo?: boolean;
  /** Write this one again, with `change`. */
  before?: RuleIdea;
  change?: string;
}
/** Lines for one file. */
export interface RuleAdd extends Pick<RuleFields, "when" | "files" | "about"> {
  place: Exclude<RuleRef["place"], "also">;
  path: string;
  title: string;
  /** For the user. */
  file: string;
  isNew: boolean;
  lines: string;
  added: boolean;
}
/** Really checked against the last changes of the repo. */
export interface RuleTried {
  changes: number;
  /** They were UI changes, or changes of tests. */
  of: "ui" | "tests" | null;
  /** The ones that break the rule, with the line that does. */
  broken: { change: string; line: string }[];
}
export interface RuleQuote extends RuleRef {
  title: string;
  line: string;
}
export interface Disagreement {
  weaker: RuleQuote;
  /** The one that holds: it is more special, or it comes later. */
  stronger: RuleQuote;
  sameFile: boolean;
  why: string;
}
export interface RuleIdea {
  said: string;
  adds: RuleAdd[];
  tried: RuleTried | null;
  /** Null = it was not asked. */
  disagree: Disagreement[] | null;
  /** Counted by the app, not said by Claude. */
  filesRead: number;
  pullsRead: number;
}

/** `theirs` = the file changed since it was opened (null = it is gone); nothing was written. */
export type RuleSaved = { saved: true; rule: RuleFile; notes: string[] } | { saved: false; theirs: RuleFile | null };

export interface DocsPage {
  /** Below the repo's folder in the rules repo. */
  path: string;
  text: string;
}
/** First pages about a repo, for the user to read. */
export interface DocsDraft {
  repo: string;
  said: string;
  /** Of the code they describe. */
  commit: string;
  pages: DocsPage[];
  /** What was left out or is not as the team wants it. */
  problems: string[];
  filesRead: number;
  /** The pull request, once it was opened. */
  pull: string | null;
}
export interface DocsView {
  /** There is a rules repo, and it says nothing about this repo. */
  missing: boolean;
  job: Job<null, DocsDraft> | null;
}

/** How the user's folder of the team rules repo stands against GitHub. `none` = no such repo, or it is not on GitHub. */
export interface RulesNews {
  /** Null = not looked yet. */
  at: string | null;
  state: "none" | "current" | "updated" | "behind" | "failed";
  said: string | null;
}

/** How old the pages about a repo are, against its code on this computer. */
export interface RepoAge {
  name: string;
  /** The branch it was compared with: the one that is released. */
  line: string;
  /** The day of the code the pages were written from. */
  from: string | null;
  /** Since then. 0 = the pages are from the newest code here. */
  commits: number;
  /** Of these, the ones that touch `files`. */
  touching: number;
  /** Changed since, and named in repo.yml. `proves` = the connections and deploys it is named for. */
  files: { path: string; gone: boolean; proves: string[] }[];
  /** Why it can't be said. */
  unknown: string | null;
}
/** The pages of a repo with what changed since, for the user to read. */
export interface RepoUpdate {
  said: string;
  pages: PageChange[];
  /** Commits. `to` is what the pages are from then. */
  from: string;
  to: string;
  commits: number;
  /** Newer ones that did not fit: for the next time. */
  left: number;
  /** Files whose change was too long to read whole. */
  partly: string[];
  /** Branches whose notes are in it. */
  notes: string[];
  /** Files of the inbox that go with it. */
  used: string[];
  pull: string | null;
}
export interface RepoState {
  ages: RepoAge[];
  /** The last one of each repo, until its pull request is in the user's folder. */
  updates: { name: string; job: Job<null, RepoUpdate> }[];
  waiting: WaitingNotes[];
}
