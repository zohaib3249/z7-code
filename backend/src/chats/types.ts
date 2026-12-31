// Chats & sessions domain types. Types only: imported by the backend and, through
// shared/protocol.ts, by the frontend. Keep this file free of runtime imports.

import type { SaidResult } from "../../../shared/checkResult.ts";
import type { Attachment, ChatMode, Question } from "../../../shared/work.ts";
import type { InteractionMode, ModelTokens, RuntimeMode } from "../providers/types.ts";
export type { InteractionMode, RuntimeMode };

export type RunStatus =
  | "queued" | "starting" | "running" | "waiting"
  | "completed" | "interrupted" | "failed" | "cancelled" | "rolled_back";

export type RunSource =
  | "user" | "restart_continue" | "limit_resume" | "pr_watch"
  | "schedule" | "idle_compact" | "delegated_result" | "auto"
  /** Said to Claude in the terminal, in the session of this chat. */
  | "terminal";

export type RunErrorClass =
  | "usage_limit" | "auth" | "overloaded" | "unreachable" | "conversation_not_found"
  | "startup" | "provider_error" | "transport_error" | "money_limit" | "flagged";

export type ItemType =
  | "user_message" | "assistant_message" | "reasoning" | "tool_call" | "command" | "file_change"
  | "todo_list" | "proposed_plan" | "approval_request" | "user_input_request" | "subagent"
  | "notice" | "error" | "checkpoint";

export type ItemStatus = "pending" | "running" | "completed" | "failed" | "cancelled" | "resolved";

/** `queued` = its next message is in line: other agents are working. */
export type ThreadRunState = "idle" | "queued" | "running" | "waiting" | "finished" | "failed" | "limited";
/** What waits for the user in a chat: `question` = Claude asked something, `plan` = a plan nobody said yes or no to. `auto` = work goes on by itself, also between two answers. */
export type ThreadBadge = "question" | "plan" | "auto" | "fixing" | "ready" | "merged";
export type WorkspaceKind = "new" | "existing";
export type WorktreeState = "none" | "creating" | "ready" | "missing" | "failed" | "removed";

export interface Project {
  id: string;
  title: string;
  rootPath: string;
  defaultModel: string | null;
  /** The user's answer about the repo's own `.claude` settings; null = not asked yet. */
  settingsUse: "on" | "off" | null;
  /** What those files were when the user said yes. */
  settingsHash: string | null;
  /** Another folder with the same repo, for what `rootPath` was never set up with. */
  setupFrom: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  model: string;
  effort: string | null;
  /** Which account of its program it uses. Null = the usual one. */
  account: string | null;
  runtimeMode: RuntimeMode;
  interactionMode: InteractionMode;
  /** Null: a chat from before there were modes. */
  mode: ChatMode | null;
  runState: ThreadRunState;
  badge: ThreadBadge | null;
  /** Its main agent does nothing until one of these is done: the agents it started, by name. Left out = it works itself. */
  waitsFor?: string[];
  agentType: string | null;
  agentSnapshot: unknown | null;
  claudePid: number | null;
  workspaceKind: WorkspaceKind;
  branchIsTemporary: boolean;
  baseRef: string | null;
  branch: string | null;
  worktreePath: string | null;
  worktreeState: WorktreeState;
  claudeSessionId: string | null;
  claudeSessionReady: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** The user is done with it for now. The next message takes that back. */
  settledAt: string | null;
  deletedAt: string | null;
  /** The chat that gave it its work and that it belongs to. */
  partOf: string | null;
}
/** A chat as the page gets it: of its agent only the name. All that agent was told is long, and goes along with every change. */
export interface PageThread extends Omit<Thread, "agentSnapshot"> {
  agentSnapshot: { title: string } | null;
}

export interface RunUsage {
  used: ModelTokens[];
  reported: ModelTokens[];
}

export interface Run {
  id: string;
  threadId: string;
  ordinal: number;
  userItemId: string;
  source: RunSource;
  /** The way of working it was given in. Null: from before there were any. */
  mode: ChatMode | null;
  status: RunStatus;
  model: string;
  claudeSessionId: string | null;
  queuePosition: number | null;
  queueHeld: boolean;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  stopRequestedAt: string | null;
  errorClass: RunErrorClass | null;
  errorText: string | null;
  usageLimitResetAt: string | null;
  continuationOfRunId: string | null;
  /** `used` = in this answer, helpers included; `reported` = the counter of the session at its end. Null = Claude did not say. */
  usage: RunUsage | null;
  reportedCostUsd: number | null;
  costUsd: number | null;
  checkpointBefore: string | null;
  checkpointAfter: string | null;
  /** The user took its changes back. */
  undoneAt: string | null;
  /** The user said that it goes on after the limit, whatever is set for all. */
  goesOn?: boolean;
}

export interface Item<P = unknown> {
  id: string;
  threadId: string;
  runId: string | null;
  position: number;
  type: ItemType;
  status: ItemStatus;
  nativeId: string | null;
  parentItemId: string | null;
  text: string | null;
  payload: P;
  createdAt: string;
  updatedAt: string;
}

/** Payload of `tool_call`, `command` and `file_change` items. */
export interface ToolPayload {
  /** Claude's name for the tool, e.g. "Bash". */
  tool: string;
  input: Record<string, unknown>;
  /** null until the tool is done. */
  output: string | null;
  /** The output was longer than we keep. */
  truncated: boolean;
  /** Only the beginning of `output`, or of what was written into a file, is here. `thread.step` has all of it. */
  more?: true;
  /** With `more`: what all of the output of a command says about how a check went. */
  said?: SaidResult;
  /** "Ledger of web-shop": it reads one of the team's rules or pages. */
  page?: string;
  /** Rules, pages and skills the app put in front of the agent with it. */
  rules?: string[];
  /** What was written to another agent (`SendMessage`) is with that one. */
  arrived?: true;
  /** Pictures that came back. In `output` each is a line "[image]". */
  pictures?: Attachment[];
}

/** Payload of `approval_request` items. The item is `pending` until answered, `cancelled` when no longer needed. */
export interface ApprovalPayload {
  tool: string;
  input: Record<string, unknown>;
  /** Set when it is about something outside the chat's folder. */
  blockedPath: string | null;
  /** null until answered. */
  allowed: boolean | null;
  /** All below: missing in chats from before there was an Inbox. What it is about to do, in plain words. */
  words?: string;
  /** "Install papaparse?" */
  title?: string;
  /** Why, as Claude or the guardrail says it. */
  why?: string | null;
  guardrail?: string | null;
  /** What "Always in this chat" would allow. */
  always?: string | null;
  /** Asked because the chat reached one of its limits. */
  limit?: LimitReached | null;
  /** The helper that asks, by its title. */
  helper?: string | null;
  /** The record in the Inbox; the answer goes there. */
  decisionId?: string;
  answer?: ApprovalChoice;
}
export interface LimitReached {
  what: "time";
  limit: number;
  used: number;
}
export type ApprovalChoice = "once" | "chat" | "no" | "more" | "stop";

/** Payload of `user_input_request` items: something only the user knows. Own words always count as an answer. */
export interface QuestionPayload {
  questions: Question[];
  /** The helper that asks, by its title. */
  helper: string | null;
  /** The record in the Inbox; the answer goes there. */
  decisionId: string;
  /** What was picked, by question. Null until answered. */
  answers: Record<string, string[]> | null;
  text: string | null;
  /** The user switched questions off, so nobody was asked: `text` says so. */
  notAsked?: true;
}

/** Payload of `subagent` items: a helper Claude called. What it says and does are the items with it as their parent. */
export interface HelperPayload {
  name: string;
  title: string;
  /** Its own name in this chat, "Maya". The same each time it is woken. Missing: from before they had one. */
  who?: string;
  task: string;
  /** Which model does it, as a chat keeps it: "opus", "codex:gpt-5.5". Missing: from before that was kept. */
  model?: string;
  /** What it was told, in full. */
  prompt: string;
  /** Its answer; null until it is done. */
  result: string | null;
  /** What it does right now, in plain words. */
  lastAction: string | null;
  /** When it was over, however it ended. Missing: from before that was kept. */
  endedAt?: string;
  /** Claude Code's name for it, to wake it with. The same for each time it was woken. Missing: from before that was kept. */
  agentId?: string;
  /** Its conversation by its program's own name, when it is a process of its own (`providers/agents/`). */
  session?: string;
  /** It was done, and the main agent woke it with `prompt`. */
  woken?: true;
  /** How many things it did. */
  actions: number;
  dollars: number | null;
  /** What it used, by model. Missing: from before that was counted, or it was cut off. */
  tokens?: ModelTokens[];
}

/** Payload of `todo_list` items. */
export interface TodoListPayload {
  todos: {
    /** Claude's own number for it, when it has one. */
    id?: string;
    text: string;
    status: "pending" | "in_progress" | "completed";
    /** Lines changed while it was the current one. */
    lines?: number;
  }[];
}

export interface CheckpointFile {
  path: string;
  kind: string;
  additions: number;
  deletions: number;
}

export interface Checkpoint {
  id: string;
  threadId: string;
  runId: string | null;
  kind: "before" | "after";
  gitRef: string;
  commitSha: string | null;
  status: "ready" | "missing" | "error";
  files: CheckpointFile[];
  capturedAt: string;
}

export interface RepoSettingsView {
  /** `none` = the repo has no Claude settings; `ask` = the user has to decide (new, or changed since the yes). */
  state: "none" | "ask" | "on" | "off";
  files: string[];
  hash: string | null;
}

/** One level of folders, for picking a repo. */
export interface FolderList {
  path: string;
  parent: string | null;
  isRepo: boolean;
  folders: { name: string; path: string; isRepo: boolean }[];
}

/** One committed change. `seq` is the global, strictly increasing event-log cursor. */
export type ChatEvent =
  | { seq: number; type: "project.upserted"; projectId: string; payload: Project }
  | { seq: number; type: "thread.upserted"; threadId: string; payload: PageThread }
  | { seq: number; type: "thread.deleted"; threadId: string; payload: PageThread }
  | { seq: number; type: "run.upserted"; threadId: string; payload: Run }
  | { seq: number; type: "item.upserted"; threadId: string; payload: Item }
  /** Taken out of the chat, and out of the database. */
  | { seq: number; type: "item.removed"; threadId: string; payload: { id: string } }
  | { seq: number; type: "checkpoint.upserted"; threadId: string; payload: Checkpoint };

export type ChatEventType = ChatEvent["type"];

type WithoutSeq<E> = E extends unknown ? Omit<E, "seq"> : never;
/** An event before it is written; the store assigns `seq`. */
export type NewChatEvent = WithoutSeq<Exclude<ChatEvent, { payload: PageThread }>> | { type: "thread.upserted" | "thread.deleted"; threadId: string; payload: Thread };

/** Not stored, no seq: streaming text between flushes. */
export interface ItemDelta {
  threadId: string;
  itemId: string;
  offset: number;
  text: string;
}

/** What a client needs to draw one chat. The stream cursor (`seq`) travels in the frame, not here. */
export interface ThreadSnapshot {
  thread: Thread;
  runs: Run[];
  items: Item[];
  checkpoints: Checkpoint[];
  /** True when older items exist before `items` (bounded window). */
  hasMoreHistory: boolean;
  /** Pass to `getOlderItems` / `thread.history` for the page before this one. */
  historyCursor: string | null;
}

/** Text Claude is writing right now; ahead of the item's saved `text` by up to 2 s. */
export interface StreamingText {
  id: string;
  text: string;
}

/** What a thread subscription sends when it opens. */
export interface OpenThreadSnapshot extends Omit<ThreadSnapshot, "thread"> {
  thread: PageThread;
  streaming: StreamingText[];
  /** Only its newest messages came along; the others come with `thread.history`, from `historyCursor` on. */
  rest: boolean;
  /** Where the newest messages begin. What stands before that is only here because it is not finished. */
  from: number;
  /** The agents that did not come along, without what they were told and what they answered: letters name them. */
  agents: Item[];
}

/** One page of older items, before a `historyCursor`. */
export interface HistoryPage {
  items: Item[];
  runs: Run[];
  hasMoreHistory: boolean;
  historyCursor: string | null;
  /** What is older is stored here too, so it comes without reading Claude's own file. */
  rest: boolean;
}

/** Sidebar rows: live projects and live (not deleted) threads, archived ones included. */
export interface ShellSnapshot {
  projects: Project[];
  threads: PageThread[];
}
