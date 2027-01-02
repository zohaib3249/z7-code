// Methods for repos, chats and what is done in them. Types only; `protocol.ts` adds them to its map.

import type { HistoryPage, Item } from "../backend/src/chats/types.ts";
import type { ThreadUsage } from "../backend/src/chats/usage.ts";

export type { AgentUsed, SessionUsage, ThreadUsage, Used } from "../backend/src/chats/usage.ts";
export type { SkillsRepoLook } from "../backend/src/settings/findRules.ts";
import type { SkillsRepoLook } from "../backend/src/settings/findRules.ts";
import type { ContextAbout } from "../backend/src/context/types.ts";
import type { Touch } from "../backend/src/rules/types.ts";
import type { AutoStop } from "./auto.ts";
import type { Plan, Plans, PlanSaved } from "./plan.ts";

/** A repo on GitHub, by its address. */
export interface RepoName {
  host: string;
  owner: string;
  name: string;
}

export interface GitHubAccount {
  host: string;
  login: string;
  /** `signed-out` = it has to sign in again. `unreachable` = GitHub did not answer; what is shown is from before. */
  state: "ok" | "signed-out" | "unreachable";
  repos: number;
  /** The user chose not to show it. */
  hidden: boolean;
}

export interface GitHubRepo extends RepoName {
  /** The accounts that can open it. */
  accounts: string[];
  private: boolean;
  archived: boolean;
  fork: boolean;
  /** Whether one of the accounts may send branches there. Null = not known yet. */
  push: boolean | null;
  pushedAt: string | null;
}

/** What the list of chats does not say about a repo on this computer. */
export interface LocalRepo {
  projectId: string;
  /** Null: it is not on GitHub. */
  github: RepoName | null;
  /** The accounts that can open it there. */
  accounts: string[];
  /** The folder is gone, or no longer a repo. */
  missing: boolean;
  /** Only a folder, without git: no branches, no list of changes. */
  plain?: true;
  /** Its first chat gets it from GitHub; there is no folder yet. */
  coming: boolean;
}

export interface RepoList {
  local: LocalRepo[];
  /** On GitHub and not on this computer, last changed first. */
  remote: GitHubRepo[];
  accounts: GitHubAccount[];
  /** GitHub's own program is not on this computer, so there are no accounts. */
  ghMissing: boolean;
  /** When GitHub last answered for an account. */
  checkedAt: string | null;
  refreshing: boolean;
}

/** `plan` is called Detail on the page. Kept from before are `code` and `ui`: see `modeNow`. */
export type ChatMode = "auto" | "brainstorm" | "plan" | "investigate" | "debug";

export interface BranchRow {
  name: string;
  /**
   * `open` = has a separate copy that chats work in. `here` = on this computer. `github` = only there.
   * `folder` = open in a folder of the user, so a new branch has to start from it.
   */
  where: "open" | "here" | "github" | "folder";
  /** Chats in its copy. */
  chats: number;
}
export interface BranchList {
  /** The user's own folder. `branch` null = on none. `chats` = those that work in it. Null = the repo is not on this computer yet. */
  own: { folder: string; branch: string | null; chats: number } | null;
  /** New branches start from this one. Null = the repo has no commits yet. */
  main: string | null;
  rows: BranchRow[];
  /** How many fit the search but are not in `rows`. */
  more: number;
  /** The user's own folder has changes that are in no commit. */
  unsaved: boolean;
  /** Why the list may be old. */
  problem: string | null;
  onGitHub: RepoName | null;
  /** The account that pushes. Null = none can. */
  account: string | null;
  /** Only a folder, without git. */
  plain?: true;
}

/** Where a new chat works. `here`: in the user's own folder of the repo, no copy. `new`: null = named from the message. `base`: null = the main branch. */
export type ChatFrom = { here: true } | { branch: string } | { new: string | null; base?: string | null };

export interface ChatStart {
  /** The same one is started once. */
  commandId: string;
  mode: ChatMode;
  agent: string | null;
  /** What the user picked. Left out = the one of the agent, or the usual one. */
  model?: string;
  /** Null = as the model does it by itself. Only with `model`. */
  effort?: string | null;
  /** Which account of its program. Left out = the usual one. */
  account?: string | null;
  from: ChatFrom;
  text: string;
  /** Ids of files sent before. */
  attachments: string[];
  /** The number of the Jira ticket it is about. With one, `text` may be empty. */
  ticket?: string | null;
  /** On Auto: when it waits for the user although nothing is open. */
  stop?: AutoStop;
}

/** What is in a chat's folder and nowhere else. */
export interface CopyLeftover {
  path: string;
  branch: string;
  /** Changed files that are in no commit. */
  files: number;
  /** Commits that are not on GitHub (or not in the main branch, when there is no GitHub). */
  commits: number;
  /** Files git leaves out that are only here: data, or settings that were changed here. `files` = the first ones. */
  own: { count: number; files: string[] };
}

/** Why a copy of a repo stays when the app tidies up by itself. */
export type CopyStay =
  /** In no commit. `files` = the first ones. */
  | { what: "changes"; count: number; files: string[] }
  /** Not on GitHub and not in the main branch. They stay in the branch. */
  | { what: "commits"; count: number }
  /** On no branch, so they would go with the copy. */
  | { what: "loose"; count: number }
  /** Files git leaves out that are only here, like settings the user put there. */
  | { what: "own"; count: number; files: string[] }
  /** Git is in the middle of a merge or a rebase, or can't tell what is in it. */
  | { what: "halfway" | "unknown" }
  | { what: "working" | "question" | "plan" | "auto" | "preview" | "terminal" };

/** A branch in a folder of its own. */
export interface CopyRow {
  path: string;
  projectId: string;
  repo: string;
  branch: string | null;
  chats: { id: string; title: string; archived: boolean }[];
  lastUsed: string | null;
  /** Null = not measured yet. */
  bytes: number | null;
  /** Its packages are those of the user's folder and are not counted. */
  shares: boolean;
  /** The folder was deleted; only git still knows of it. */
  gone: boolean;
  stays: CopyStay[];
  /** An agent is at work or waits in it: it can't be removed now. */
  busy: boolean;
  /** What removing it would lose, to be sent back with "yes". Empty = nothing. */
  seen: string;
}
export interface CopiesView {
  copies: CopyRow[];
  /** Sizes are still being measured; `changed` "copies" follows. */
  measuring: boolean;
}

/** A file that goes along with a message. Its content is at `/api/attachments/<id>`. */
export interface Attachment {
  id: string;
  name: string;
  kind: "image" | "text";
  mimeType: string;
  sizeBytes: number;
  /** What it is when the app made it: from Slack or a meeting. */
  context?: ContextAbout;
}

/** A file, a Slack thread or a meeting that went to a chat with one of its messages. */
export interface AddedFile extends Attachment {
  addedAt: string;
}

/** One file that is different from where the branch began. */
export interface ChangedFile {
  path: string;
  /** Its name before, when it was moved. */
  from: string | null;
  kind: "new" | "deleted" | "moved" | "changed";
  additions: number;
  deletions: number;
  binary: boolean;
  /** May hold passwords or keys: its content is not shown. */
  secret: boolean;
}
export interface ChangeList {
  /** `none` = the chat has no folder yet. `missing` = it was deleted. `plain` = it has no git, so nobody knows how it was. */
  state: "ready" | "none" | "missing" | "plain";
  /** The branch it is compared with. */
  base: string | null;
  /** Stands for exactly these contents. */
  version: string;
  files: ChangedFile[];
  /** How many are not in `files`. */
  more: number;
  additions: number;
  deletions: number;
  /** Other chats that work in the same files. */
  others: { id: string; title: string; working: boolean }[];
  /** Repos inside the repo; their files are in `files` under their folder. */
  inner: { path: string; branch: string | null }[];
}
export interface DiffLine {
  kind: "same" | "add" | "del" | "gap";
  old: number | null;
  now: number | null;
  text: string;
}
export type FileDiff =
  | { state: "lines"; lines: DiffLine[]; /** Lines that are not shown because there are too many. */ more: number }
  | { state: "binary" | "secret" | "huge" | "same" };

export interface UndoResult {
  done: boolean;
  /** Files changed again in the same places since then. Set when it asks first. */
  overlaps: string[];
  files: number;
}

/** One question to the user, with answers to pick from. */
export interface Question {
  id: string;
  question: string;
  options: { label: string; note: string | null }[];
  /** More than one may be picked. */
  multiple: boolean;
}

/** Something that is settled in a chat, or waits for the user (`answer` null). */
export interface AgreedRow {
  itemId: string;
  /** Null = noted by Claude, not asked with a card. */
  questionId: string | null;
  question: string;
  options: Question["options"];
  multiple: boolean;
  answer: string | null;
  /** The user left it to Claude, and Claude has not said yet what it picked. */
  left: boolean;
  /** Who decided it. Null = noted before that was kept. */
  by: "user" | "agent" | null;
  why: string | null;
}
export interface Agreed {
  rows: AgreedRow[];
  /** What is not part of the work. */
  leftOut: string[];
}

export type { Plan, PlanFile, Plans, PlanSaved, PlanStep, PlanVersion } from "./plan.ts";

/** How a repo's own page is started. */
export interface PreviewCommand {
  /** "" = there is nothing to start: the app shows the files as they are, or what runs at `port`. */
  command: string;
  /** Where it runs, from the top folder of the repo; "" = there. */
  folder: string;
  /** The one it always has, on this computer. Null = it is given a free one. Without a command the page runs already and is only shown. */
  port: number | null;
  /** Files with settings that are not in git, like .env.local, come along from the user's own folder. */
  withFiles: boolean;
  /** One of `PreviewOffer.id` in place of a command: an entry of the launch file, all apps together, or several of them (`shared/previewSet.ts`). What it starts is read anew each time. */
  entry?: string;
}
/** A Python that can be used in a folder of a repo. */
export interface PythonChoice {
  /** Where it is, from the top folder; "-" = the computer's own. */
  id: string;
  /** Whose it is, like the folder of a service. */
  name: string;
  folder: string;
}
/** One program of what can be started. */
export interface PreviewProgram {
  name: string;
  folder: string;
  /** For the user to read. */
  command: string;
  page: boolean;
  /** Where it is outside of the preview, when that is known. */
  port: number | null;
  /** The packages it uses, like "ecom-be/.venv" or "node_modules". Null = it needs none, or they are missing. */
  uses: string | null;
  /** What has to be installed first, in words, and the commands for it. */
  needs: { text: string; command: string } | null;
}
/** Something the repo offers to start: an app that was found, an entry of a launch file, or all apps. */
export interface PreviewOffer {
  id: string;
  kind: "app" | "launch" | "all";
  name: string;
  /** Of an app, to be saved as it is. */
  command: PreviewCommand;
  programs: PreviewProgram[];
  page: boolean;
  /** A step the launch file wants before: it runs first. Such a start is only made by the user, never by itself. */
  step: string | null;
  /** One line each about what "All apps" leaves out. */
  without: string[];
}
/** A program that runs, or ran. */
export interface PreviewPart {
  id: string;
  name: string;
  folder: string;
  /** `running` = it has no page. `ended` = it was done by itself, or the user stopped it. */
  state: "starting" | "ready" | "running" | "ended" | "failed";
  page: boolean;
  /** The step from before the start (id "step"), or a page of something it left running. */
  step: boolean;
  port: number | null;
  address: string | null;
  lines: string[];
  problem: string | null;
  /** What it lacks, and what puts it there. */
  needs: { text: string; command: string } | null;
}
export interface PreviewSide {
  /** `copying` = packages and files of this computer. */
  state: "off" | "copying" | "installing" | "starting" | "ready" | "failed";
  /** Once it is ready. Always on this computer. */
  port: number | null;
  /** What its program writes itself, for the user to read. */
  address: string | null;
  /** What it wrote last. */
  lines: string[];
  /** Why it is not there, in words. */
  problem: string | null;
  startedAt: string | null;
  /** All programs of it, the one whose page is shown first. What stands above is about that one. */
  parts: PreviewPart[];
  /** What the user should know: a port that was taken, a window that was held back. */
  notes: string[];
  /** It was not started because this is missing. Null = nothing is. */
  needs: { text: string; command: string } | null;
}
/** A folder with a repo, and what of its setup is in there, in the user's words. */
export interface SetupFolder {
  path: string;
  has: string[];
}
export interface SetupFoldersView {
  /** The repo's own folder. */
  own: SetupFolder;
  /** The other one that is used. */
  from: string | null;
  /** More folders on this computer with the same repo. */
  found: SetupFolder[];
}

export interface PreviewView {
  /** None = the chat has no folder yet. */
  folder: "none" | "missing" | "ready";
  /** What the user said for this repo. */
  command: PreviewCommand | null;
  /** The best one first. */
  offers: PreviewOffer[];
  /** What was left out, or is not here, in short sentences. */
  aside: string[];
  /** The Python of a folder has to be picked before `command`, or the best offer, can start: there are several and none is the nearest. */
  asks: { folder: string; choices: PythonChoice[] } | null;
  /** Folders whose Python the user picked. */
  pythons: { folder: string; picked: string; choices: PythonChoice[] }[];
  /** The step that runs before what is picked. */
  step: string | null;
  /** It may start without a click: the user started it before, and it shows a page. */
  auto: boolean;
  /** False = nothing in the repo looks like a page. */
  hasPage: boolean;
  /** Files that `withFiles` is about. */
  files: string[];
  /** Where a copy gets its `.env`, packages and launch file. `from` = the folder beside the user's own one. Null = the chat works in the user's own folder. */
  setup: { projectId: string; own: string; from: string | null } | null;
  now: PreviewSide;
  before: PreviewSide;
  /** What "Before" is. Null = nothing is different yet. */
  beforeIs: "answer" | "branch" | null;
  /** The user stopped it: it starts again only by a click. */
  stopped: boolean;
}

export interface LineComment {
  id: string;
  path: string;
  /** Which side of the changes the line number counts on. */
  side: "old" | "now";
  line: number;
  /** The line itself, to find it again when lines move. */
  code: string;
  text: string;
}

/** Something a play button of an open file starts. */
export interface Play {
  id: string;
  /** What the button says. */
  text: string;
  /** Where in the file it stands; null = it is for the whole file. */
  line: number | null;
  /** The command, to read. */
  about: string;
}
/** A program of the computer that can open a file. */
export interface OutsideApp {
  /** Where it is. */
  app: string;
  name: string;
  /** The one a double-click takes. */
  usual: boolean;
}

export interface FileRow {
  name: string;
  path: string;
  kind: "folder" | "file";
  /** Ignored by git. Only listed when asked for. */
  ignored: boolean;
  secret: boolean;
}
export interface FolderView {
  state: "ready" | "none" | "missing";
  rows: FileRow[];
  /** There are ignored ones that are not listed. */
  hidden: number;
  /** How many are not in `rows`. */
  more: number;
}
export type FileView =
  | { state: "text"; text: string; version: string; sizeBytes: number; /** It is not UTF-8, so some letters may look wrong. */ guessed: boolean; /** Only the beginning is shown. */ cut: boolean }
  | { state: "image"; url: string; version: string; sizeBytes: number }
  /** No text. The page may still know how to show it: its bytes are at `/api/raw-file`. */
  | { state: "binary"; version: string; sizeBytes: number }
  | { state: "secret" | "outside" | "gone" | "folder"; sizeBytes: number };
/** As on Mac and Linux, or as on Windows. */
export type LineEnds = "lf" | "crlf";
/** A file in the editor. Lines end with "\n" here, however they do in the file. */
export type OpenedFile =
  | { state: "text"; text: string; version: string; sizeBytes: number; /** It is not UTF-8; it is saved as it was. */ older: boolean; /** How most lines end in the file. */ ends: LineEnds; /** Why it can't be changed. `cut` = only its beginning is here. */ readOnly: "cut" | "rights" | "archived" | null; secret: boolean }
  | { state: "image"; url: string; version: string; sizeBytes: number }
  /** No text. The page may still know how to show it: its bytes are at `/api/raw-file`. */
  | { state: "binary"; version: string; sizeBytes: number }
  | { state: "secret" | "outside" | "gone" | "folder"; sizeBytes: number };
export type SavedFile =
  | { state: "saved"; version: string }
  /** Somebody else changed it since: what is in it now. */
  | { state: "changed"; version: string; text: string }
  | { state: "gone" };

/** One file or folder in a zip, rar, 7z or the like. */
export interface ArchiveEntry {
  path: string;
  folder: boolean;
  /** Null = the archive doesn't say. */
  sizeBytes: number | null;
}

export interface FileHit {
  path: string;
  /** Null = found by its name. */
  line: number | null;
  text: string | null;
}

/** A file that is different from the last commit. */
export interface WorkFile {
  path: string;
  /** Its name before, when it was moved. */
  from: string | null;
  /** What of it goes into the next commit; null = nothing. */
  staged: ChangedFile["kind"] | null;
  /** What does not. */
  now: ChangedFile["kind"] | null;
  /** Git never had it. */
  unknown: boolean;
  /** Changed on both sides of a merge. */
  clash: boolean;
  secret: boolean;
}
export interface CommitState {
  /** The last commit; null = there is none yet. */
  head: string | null;
  /** The branch the folder is on now; null = on none. */
  branch: string | null;
  /** The one the chat belongs to; null = the repo's own folder. */
  chatBranch: string | null;
  files: WorkFile[];
  more: number;
  /** Commits that are not on GitHub yet; null = the repo is not there. */
  unsent: number | null;
  /** Something that was begun and is not finished. */
  going: "merge" | "rebase" | "other" | null;
  /** Repos inside the repo. Each has commits of its own; their files are in `files` under their folder. */
  inner: InnerState[];
}
export interface InnerState {
  /** Its folder. */
  path: string;
  head: string | null;
  branch: string | null;
  unsent: number | null;
  going: CommitState["going"];
}
export type CommitResult =
  /** `left` = new files that may hold passwords and were not committed. */
  | { state: "done"; sha: string; left: number }
  /** Git does not know who the user is. */
  | { state: "who" }
  /** The repo's own checks said no; their last words. */
  | { state: "refused"; words: string };
/** A file in the Changes tab, on one side: still to review, or accepted. */
export interface ReviewFile extends ChangedFile {
  /** Stands for exactly these changes. */
  version: string;
  /** Changed on both sides of a merge. */
  clash: boolean;
}
export interface Review extends Omit<CommitState, "files" | "more"> {
  /** Not in the next commit: what the user has not accepted. */
  open: ReviewFile[];
  /** In git's index. A file can be on both sides, with different lines. */
  accepted: ReviewFile[];
  /** How many are not in the lists. */
  more: number;
  /** By repo ("" = the chat's own): stands for all that is accepted there. */
  seen: Record<string, string>;
  /** What was rejected last and can be put back. */
  rejected: { id: string; /** The first of them. */ path: string; files: number; /** When, to find the newest over several repos. */ at: number } | null;
}
export interface ReviewLine extends DiffLine {
  /** Its number, to accept or reject it. */
  at: number;
  /** Which block of changed lines it is in, from 0. */
  block: number | null;
  /** Set where only the end of the line is different: no line break there, or the one of Windows or of Mac and Linux. */
  end?: "none" | "crlf" | "lf";
}
export type ReviewDiff = { version: string; /** It can be run as a program now, or no longer. Null = as before. */ runs: boolean | null } & (
  /** `parts` = blocks and lines can be picked; else only the whole file. */
  | { state: "lines"; lines: ReviewLine[]; more: number; blocks: number; parts: boolean }
  /** `inner` = a repo of its own, of which another version is used. */
  | { state: "binary" | "secret" | "huge" | "same" | "inner" | "gone" }
);
/** `left` = files that changed after they were shown, so nothing was done with them. */
export interface ReviewDone {
  files: number;
  left: string[];
  /** What was rejected now, for `code.rejectBack`. */
  back?: string;
}

export interface CommitFile {
  path: string;
  from: string | null;
  kind: ChangedFile["kind"];
  secret: boolean;
}
export interface PastCommit {
  sha: string;
  author: string;
  at: string;
  subject: string;
  body: string;
  /** Not on GitHub yet. */
  unsent: boolean;
  /** In the history of one file: what this commit did to it, under the name it had then. */
  file: CommitFile | null;
}
export interface LogPage {
  commits: PastCommit[];
  more: boolean;
  /** Where the branch began. */
  start: string | null;
}
/** `none` = it was not there then. */
export type TextAt = { state: "text"; text: string } | { state: "none" | "binary" | "secret" | "huge" };

export interface TerminalInfo {
  id: string;
  number: number;
  /** What runs in it, like "zsh" or "node". */
  program: string;
  /** Something other than the shell runs. */
  busy: boolean;
  /** Its shell ended with a problem; what it wrote can still be read. */
  over: boolean;
}
/** On the socket of a terminal, `/ws/terminal?chat=…&id=…`. */
export type ToTerminal =
  | { t: "in"; d: string }
  | { t: "size"; cols: number; rows: number }
  /** So many characters are drawn. A program that writes faster than that has to wait. */
  | { t: "drawn"; n: number };
/** The first `out` is what was there before. */
export type FromTerminal = { t: "out"; d: string } | { t: "size"; cols: number; rows: number } | { t: "end"; code: number | null };

/** What to look for in all files. `only` and `not` = names, folders and patterns, with commas between them. */
export interface TextQuery {
  words: string;
  matchCase: boolean;
  wholeWord: boolean;
  isPattern: boolean;
  only: string;
  not: string;
}
export interface TextMatch {
  line: number;
  column: number;
  length: number;
  /** Its line, in three parts. */
  before: string;
  match: string;
  after: string;
}
export interface TextSearchFile {
  path: string;
  /** Null = found in text that is not saved. */
  version: string | null;
  matches: TextMatch[];
}
export interface TextSearch {
  files: TextSearchFile[];
  count: number;
  /** There is more than is shown. */
  more: boolean;
  /** So many files are too big to be searched. */
  big: number;
}
export interface ReplaceResult {
  count: number;
  files: number;
  left: { path: string; why: string }[];
  /** For `code.replaceBack`. */
  back: string | null;
}

export interface WorkMethods {
  "agreed.get": { params: { threadId: string }; result: Agreed };
  /** Another answer than before. It goes to Claude as a message. */
  "agreed.change": { params: { threadId: string; commandId: string; itemId: string; questionId: string | null; answer: string }; result: Record<string, never> };
  /** Go on in Detail, from what was settled. */
  "agreed.plan": { params: { threadId: string }; result: Record<string, never> };
  "plans.get": { params: { threadId: string }; result: Plans };
  /** The user's own version, made from `itemId`. `newer` = Claude wrote another one meanwhile, so nothing was saved. `over` = save it as the newest anyway. */
  "plans.save": { params: { threadId: string; commandId: string; itemId: string; plan: Plan; over: boolean }; result: PlanSaved };
  /** The chat goes on in Code and carries it out. Twice is once. */
  "plans.start": { params: { threadId: string; itemId: string }; result: Record<string, never> };
  "plans.refuse": { params: { threadId: string; itemId: string }; result: Record<string, never> };
  /** Files changed since: Claude looks whether the plan still fits. */
  "plans.check": { params: { threadId: string; itemId: string }; result: Record<string, never> };
  /** Is there a page to show: the user said how it starts, or the repo has one. Starts nothing. */
  "preview.has": { params: { threadId: string }; result: { page: boolean } };
  "preview.get": { params: { threadId: string }; result: PreviewView };
  /** For the repo, from now on. A running one ends. */
  "preview.command": { params: { threadId: string; command: PreviewCommand }; result: Record<string, never> };
  /** `install` = the user pressed the button that says what is installed. Without it nothing is installed into their own folder. */
  "preview.start": { params: { threadId: string; side: "now" | "before"; install?: boolean }; result: Record<string, never> };
  /** The step the launch file wants before the start. Only by a click: it can reach out of this computer. */
  "preview.step": { params: { threadId: string }; result: Record<string, never> };
  /** Which Python a folder of the repo uses from now on, everywhere in the app. Null = the nearest again. */
  /** One more beside what runs; from then on they start together. `offer` = `PreviewOffer.id`. */
  "preview.add": { params: { threadId: string; offer: string }; result: Record<string, never> };
  /** One of several, by itself. */
  "preview.part": { params: { threadId: string; part: string; what: "stop" | "start"; install?: boolean }; result: Record<string, never> };
  "preview.python": { params: { threadId: string; folder: string; choice: string | null }; result: Record<string, never> };
  "preview.stop": { params: { threadId: string }; result: Record<string, never> };
  /** Somebody looks at it. One that nobody looks at ends after a while. */
  "preview.seen": { params: { threadId: string }; result: Record<string, never> };
  /** How the chat works from its next message on. */
  "thread.set": { params: { threadId: string; mode: ChatMode; agent: string | null }; result: Record<string, never> };
  /** Which model answers from the next message on, in a chat without a repo too. */
  "thread.model": { params: { threadId: string; model: string; effort: string | null }; result: Record<string, never> };
  /** Older messages, before a `historyCursor`. */
  /** One step with all its tool gave back. */
  "thread.step": { params: { threadId: string; itemId: string }; result: { item: Item } };
  "thread.history": { params: { threadId: string; cursor: string }; result: HistoryPage };
  /** What was talked about with Claude on this computer outside of the app, newest first. `projectId` = the repo to look for; null = none. `here` = only those of that repo. */
  "sessions.list": { params: { projectId: string | null; here: boolean }; result: ClaudeSessions };
  /**
   * Makes a chat of one, or finds the one it is already. `place` = where to go on when its folder is gone.
   * `projectId` null = in the repo it belongs to, which comes into the list, or without a repo.
   */
  "sessions.open": { params: { projectId: string | null; sessionId: string; place: "copy" | "own" | null }; result: { threadId: string } };
  /** Makes chats of many, one after the other. "sessions" tells how far it is. */
  "sessions.bring": { params: { projectId: string | null; sessionIds: string[] }; result: Bringing };
  /** Null: nothing is brought in, and nothing was lately. */
  "sessions.bringing": { params: Record<string, never>; result: { bringing: Bringing | null } };
  /** Ends it after the one it is at; what is here stays. Over already: nobody needs to hear of it again. */
  "sessions.stop": { params: Record<string, never>; result: Record<string, never> };
  /** Brings what was said in the terminal meanwhile. `openIn` = who has the session open now, so the next message waits. */
  "sessions.look": { params: { threadId: string }; result: { openIn: OpenIn | null } };
  /** A second chat that knows everything up to this answer (null = all of it). The first one stays as it is. */
  "thread.fork": { params: { threadId: string; runId: string | null }; result: { threadId: string } };
  /** Don't wait: from the next message on the chat goes on in a copy of its session. */
  "sessions.copy": { params: { threadId: string }; result: Record<string, never> };
  /** What it cost so far, in dollars. */
  "thread.money": { params: { threadId: string }; result: { used: number } };
  /** The tokens of the whole chat, of each session of Claude in it, and of each helper. */
  "thread.usage": { params: { threadId: string }; result: ThreadUsage };
  /** What went along with the messages of the whole chat, newest first. */
  "thread.added": { params: { threadId: string }; result: { files: AddedFile[] } };
  /** What there is to show beside the chat, without what it is. */
  "thread.has": { params: { threadId: string }; result: { plan: boolean; decisions: boolean; checklist: boolean; artifacts: boolean; resources: boolean } };
  "changes.get": { params: { threadId: string }; result: ChangeList };
  /** `version` = from the list. */
  "changes.file": { params: { threadId: string; version: string; path: string; from: string | null; /** All lines of the file, not only those around the changes. */ whole?: boolean }; result: FileDiff };
  /** What in these changes other repos use too. */
  "changes.touches": { params: { threadId: string; version: string }; result: { touches: Touch[] } };
  /** Take back what one answer changed, or (`back`) put it there again. `overlap`: what to do where the files changed since then; `ask` changes nothing if there is any. */
  "changes.undo": { params: { threadId: string; runId: string; back: boolean; overlap: "ask" | "keep" | "undo" }; result: UndoResult };
  /** The ones not sent yet. `beside` = on the folders of the chat's list, with full paths; they go with its next message too. */
  "comments.list": { params: { threadId: string }; result: { comments: LineComment[]; beside: LineComment[] } };
  /** The same `id` again changes it. */
  "comments.save": { params: { threadId: string; comment: LineComment }; result: Record<string, never> };
  "comments.remove": { params: { threadId: string; id: string }; result: Record<string, never> };
  /** Where the chat's files are on the computer, and what its file manager is asked for ("Show in Finder"); null = it has none. */
  "outside.where": { params: { threadId: string }; result: { root: string | null; show: string | null } };
  "outside.apps": { params: { threadId: string; path: string }; result: { apps: OutsideApp[] } };
  "outside.open": { params: { threadId: string; paths: string[]; how: "show" | { app: string } }; result: Record<string, never> };
  /** One folder of the chat's copy; "" = the top. */
  "files.list": { params: { threadId: string; path: string; ignored: boolean; /** Else a very long one is cut. */ all?: boolean }; result: FolderView };
  /** What is in an archive. `more` = how many are not in `entries`. */
  "files.archive": { params: { threadId: string; path: string }; result: { entries: ArchiveEntry[]; more: number } };
  "files.read": { params: { threadId: string; path: string }; result: FileView };
  /** Files and folders for an `@name` in a message, best first; without a query what lies at the top. Before a chat is there it goes by its repo. */
  "files.find": { params: { of: { threadId: string } | { projectId: string }; query: string }; result: { found: { path: string; folder: boolean }[] } };
  "files.search": { params: { threadId: string; query: string; in: "name" | "text" }; result: { hits: FileHit[]; more: boolean } };
  /** The `code.` ones are the user's own hands, so only our page may ask for them. `secret` = the user wants to see it all the same. */
  "code.open": { params: { threadId: string; path: string; secret: boolean }; result: OpenedFile };
  /** `base` = the version the text was made from; null = there is no such file. Nothing is written when that is no longer so. */
  "code.save": { params: { threadId: string; path: string; text: string; base: string | null; /** The user wants all lines to end like this from now on. */ ends?: LineEnds }; result: SavedFile };
  /** Null = not there. */
  "code.versions": { params: { threadId: string; paths: string[] }; result: { versions: Record<string, string | null> } };
  /** Folders on the way are made too. */
  "code.create": { params: { threadId: string; path: string; kind: "file" | "folder" }; result: Record<string, never> };
  "code.move": { params: { threadId: string; from: string; to: string }; result: Record<string, never> };
  "code.duplicate": { params: { threadId: string; path: string }; result: { path: string } };
  /** A copy in the folder `into` ("" = the top one); `from` = the chat it is in. `path` = what it is called now. */
  "code.copy": { params: { threadId: string; from: string; path: string; into: string }; result: { path: string } };
  /** Names under which these can be added to a folder without replacing anything. The files follow at /api/code-file. */
  "code.room": { params: { threadId: string; into: string; names: string[] }; result: { names: string[] } };
  /** `own` = into a new folder with its name; else beside it. `path` = where it is now. `skipped` = left out, as it was not safe. */
  "code.unpack": { params: { threadId: string; path: string; own: boolean }; result: { path: string; folder: boolean; skipped: number } };
  "code.trash": { params: { threadId: string; paths: string[] }; result: Record<string, never> };
  "code.state": { params: { threadId: string }; result: CommitState };
  "code.stage": { params: { threadId: string; paths: string[]; on: boolean }; result: Record<string, never> };
  "code.discard": { params: { threadId: string; paths: string[] }; result: Record<string, never> };
  /** `head` = as in `code.state`; nothing is committed when it is another one by now. */
  "code.commit": { params: { threadId: string; message: string; all: boolean; head: string | null; /** A repo inside, by its folder. */ repo?: string; /** From `Review.seen`: nothing is committed when something else is accepted by now. */ seen?: string }; result: CommitResult };
  /** What is not committed, split into what the user has accepted and what not. */
  "code.review": { params: { threadId: string }; result: Review };
  "code.reviewFile": { params: { threadId: string; accepted: boolean; path: string; from: string | null; whole?: boolean }; result: ReviewDiff };
  /** Accept, take back what was accepted, or reject. `lines` = only these of one file. `back` = for `code.rejectBack`. */
  "code.decide": { params: { threadId: string; what: "accept" | "takeBack" | "reject"; files: { path: string; from: string | null; version: string }[]; lines: number[] | null }; result: ReviewDone };
  "code.rejectBack": { params: { threadId: string; id: string }; result: ReviewDone };
  /** Claude writes it from what is accepted. */
  "code.message": { params: { threadId: string; repo: string }; result: { text: string } };
  "code.who": { params: { threadId: string; name: string; email: string; repo?: string }; result: Record<string, never> };
  "code.log": { params: { threadId: string; path: string | null; skip: number; repo?: string }; result: LogPage };
  "code.commitFiles": { params: { threadId: string; sha: string; repo?: string }; result: { files: CommitFile[] } };
  /** `at` = "head", "staged", "start" of the branch, a commit, or a commit and "^" for the one before it. */
  "code.textAt": { params: { threadId: string; path: string; at: string }; result: TextAt };
  "terminal.list": { params: { threadId: string }; result: { terminals: TerminalInfo[] } };
  /** `preview` = in the folder of one of the preview's programs (null = the first page), with its settings and its command: `run` it, or only have it stand there. */
  "terminal.open": { params: { threadId: string; cols: number; rows: number; preview?: { part: string | null; run: boolean }; /** One of `code.plays`. */ play?: { path: string; id: string } }; result: { id: string } };
  /** What can be run from this file, as it is saved. */
  "code.plays": { params: { threadId: string; path: string }; result: { plays: Play[] } };
  "terminal.close": { params: { threadId: string; id: string }; result: Record<string, never> };
  /** `by` = the page that asks; its next search ends this one. `unsaved` = text by path that is searched in place of the file. */
  "code.search": { params: { threadId: string; by: string; query: TextQuery; unsaved: Record<string, string> }; result: TextSearch };
  /** `skip` = matches to leave, by their number in the file from 0. */
  "code.replace": { params: { threadId: string; by: string; query: TextQuery; text: string; files: { path: string; version: string; skip: number[] }[] }; result: ReplaceResult };
  "code.replaceBack": { params: { threadId: string; back: string }; result: { files: number; left: { path: string; why: string }[] } };
  /** This and the next two also take `notHere(repo)` for a repo that is not on this computer. */
  "branches.list": { params: { projectId: string; search: string }; result: BranchList };
  /** Ask GitHub what is new. `changed` "branches" follows. */
  "branches.refresh": { params: { projectId: string }; result: Record<string, never> };
  /** A new chat with its first message. */
  "chat.start": { params: ChatStart & { projectId: string }; result: { threadId: string } };
  /**
   * The chat works in this repo from the next message on; also takes `notHere(repo)`. One that has a repo gets it
   * on its list, or this `folder` as it is: `threadId` is then what stands for it.
   */
  "chat.connect": { params: { threadId: string } & ({ projectId: string; from: ChatFrom } | { folder: string }); result: { threadId: string } };
  /** What is on the list goes off it, and its files stay. The chat's own repo: refused with the reason once something was changed there. */
  "chat.disconnect": { params: { threadId: string }; result: Record<string, never> };
  /** Null = deleting the chat takes nothing with it that is not somewhere else. */
  "thread.leftover": { params: { threadId: string }; result: CopyLeftover | null };
  /** Every copy of a repo the app made, and what is in the way of removing it. */
  "copies.list": { params: Record<string, never>; result: CopiesView };
  /** The branch and the chats stay. `seen` = as the page showed it: with something else in it, or an agent at work, a copy stays and `stayed` says why. */
  "copies.remove": { params: { copies: { path: string; seen: string }[] }; result: { removed: number; stayed: { path: string; why: string }[] } };
  "repos.list": { params: Record<string, never>; result: RepoList };
  /** Ask GitHub again. Answers when that is done. */
  "repos.refresh": { params: Record<string, never>; result: RepoList };
  /** Take a repo out of the list. Its folder and chats stay; opening the folder again brings them back. */
  "project.remove": { params: { projectId: string }; result: Record<string, never> };
  /** The folder of a repo was moved: this is where it is now. */
  /** Looks through the home folder for the same repo. */
  "project.setupFolders": { params: { projectId: string }; result: SetupFoldersView };
  "project.setupFrom": { params: { projectId: string; path: string | null }; result: Record<string, never> };
  "project.moved": { params: { projectId: string; path: string }; result: Record<string, never> };
  "setup.get": { params: Record<string, never>; result: SetupView };
  /** Sign in with GitHub in the browser; a second call while one is open shows the same code. */
  "signIn.start": { params: { host: string }; result: SignInState };
  "signIn.cancel": { params: Record<string, never>; result: SignInState };
  /** How GitHub's program is installed on this computer. `shown` null = by hand, from `page`. */
  "signIn.ghHow": { params: Record<string, never>; result: { missing: boolean; /** The ways Install tries, in order; empty = none is here, and `note` says what to do. */ tries: string[]; note: string | null; page: string } };
  /** Installs it, then starts the sign-in. */
  "signIn.ghInstall": { params: Record<string, never>; result: Record<string, never> };
  /** The SSH key git uses; `publicKey` null = none yet. */
  "sshKey.get": { params: Record<string, never>; result: { publicKey: string | null; path: string } };
  "sshKey.make": { params: Record<string, never>; result: { publicKey: string | null; path: string } };
  "sshKey.check": { params: Record<string, never>; result: { login: string | null; message: string } };
  /** A folder, or "owner/name" on GitHub, which is cloned if it is not here yet. Null or "" = none. Answers when it is in use. */
  "setup.rulesRepo": { params: { repo: string | null }; result: Record<string, never> };
  /** What a folder holds, as a skills repo. Null = the one in use. The answer is null when none is set. */
  "skillsRepo.look": { params: { path: string | null }; result: SkillsRepoLook | null };
  /** Null = the repo is on this computer. */
  "clone.get": { params: { projectId: string }; result: { clone: CloneView | null } };
  /** Only while its repo is not here yet: the chat goes away and what was written comes back. */
  "thread.takeBack": { params: { threadId: string }; result: TakenBack };
  /** The last message never got to Claude: once more. */
  "thread.tryAgain": { params: { threadId: string }; result: Record<string, never> };
  "thread.rename": { params: { threadId: string; title: string }; result: Record<string, never> };
  /** Stops it first. */
  "thread.settle": { params: { threadId: string; settled: boolean }; result: Record<string, never> };
  "thread.archive": { params: { threadId: string; archived: boolean }; result: Record<string, never> };
  /** Stops it first. `kept` = its folder is still there, because of what is in it. */
  "thread.delete": { params: { threadId: string }; result: { kept: CopyLeftover | null } };
}

export type SignInState =
  | { state: "none" }
  /** GitHub's page asks for this code. */
  | { state: "waiting"; code: string | null; url: string }
  | { state: "failed"; message: string }
  | { state: "done"; login: string | null };

/** How a missing program is installed by hand on the computer Z7 Code runs on. */
export interface InstallHelp {
  /** Lines that each install it, the first that works is enough. Empty = none is here: `note` says what to do. */
  tries: string[];
  note: string | null;
  /** Where they are typed: PowerShell on Windows, a terminal elsewhere. */
  shell: "terminal" | "powershell";
}

export interface SetupView {
  gitMissing: boolean;
  ghMissing: boolean;
  /** How to install each missing one here. Left out = not missing (or an older backend). */
  gitInstall?: InstallHelp;
  ghInstall?: InstallHelp;
  signIn: SignInState;
  claude: { state: "ok"; name: string | null } | { state: "signed-out" | "missing" | "unknown"; /** What to type in a terminal. */ command: string | null };
  /** A good place for repos, when none is chosen yet. */
  suggestedFolder: string;
}

/** A repo that is cloned as the first step of a chat. */
export interface CloneView {
  repo: RepoName;
  /** `waiting` = no chat has got to it yet. */
  state: "waiting" | "cloning" | "failed";
  /** In words, with how far it is; null = just started. */
  step: string | null;
  percent: number | null;
  /** Why it failed, for the user. */
  problem: { kind: "space" | "denied" | "network" | "folder" | "other"; message: string } | null;
  /** Where it goes. */
  folder: string;
  /** The account it is cloned with, once known. */
  account: string | null;
}

export interface TakenBack {
  repo: RepoName;
  text: string;
  files: Attachment[];
  mode: ChatMode;
  agent: string | null;
  from: ChatFrom;
  /** The number of its Jira ticket. */
  ticket: string | null;
}

/** What a `changed` frame can be about. */
/** `terminal` = in the terminal, `program` = in another program that works with Claude Code, `writing` = somewhere we can't see. */
export type OpenIn = "terminal" | "program" | "writing";
export interface ClaudeSessions {
  /** The folder of the repo that was asked for, in short. */
  root: string | null;
  sessions: ClaudeSessionLine[];
  /** How many there are of other repos and folders, when only those of the repo were asked for. */
  elsewhere: number;
  /** Those of all sessions, by their `folder`. */
  places: SessionPlace[];
  /** How many ran in folders for temporary files, and are not in the list. */
  temporary: number;
}
/** A folder with sessions: a repo with its inner folders and worktrees, or just a folder. */
export interface SessionPlace {
  folder: string;
  /** The repo in the list its chats go to. */
  repo: string | null;
  /** `new` = it comes into the list with the first one, `none` = its chats have no repo. */
  goes: "repo" | "new" | "none";
}
export interface Bringing {
  total: number;
  done: number;
  failed: { id: string; title: string; why: string }[];
  running: boolean;
  /** The user stopped it. */
  stopped: boolean;
}
/** A session of Claude Code. */
export interface ClaudeSessionLine {
  id: string;
  title: string;
  lastUsedAt: string;
  /** Where it ran, in short. */
  folder: string;
  /** What it stands under: a `SessionPlace`. */
  place: string;
  /** It belongs to the repo that was asked for. */
  here: boolean;
  /** That folder is not there any more. */
  gone: boolean;
  branch: string | null;
  /** How many messages the user wrote. Null: from a version that did not count them. */
  messages: number | null;
  /** The chat it is already. */
  threadId: string | null;
}

export type WorkChanged = "preview" | "plans" | "repos" | "setup" | "clones" | "branches" | "allowances" | "files" | "comments" | "copies"
  /** How far bringing in sessions of Claude is. */
  | "sessions"
  /** One was opened or closed, or another program runs in it. */
  | "terminals";
