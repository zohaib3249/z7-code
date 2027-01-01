// What the rest of the app knows about a provider. Types only, and no Node or SDK types: the frontend
// reads part of this file through chats/types.ts.

import type { ContextSaid } from "../../../shared/context.ts";
import type { ProviderId } from "../../../shared/providers.ts";
import type { ChatMode } from "../../../shared/work.ts";
import type { Closed } from "../lib/lock.ts";
import type { AgentUse } from "../skills/types.ts";
import type { SessionPlugin } from "../plugins/types.ts";
import type { SessionTool } from "../tools/servers/types.ts";

/** Claude's permission level for a chat; stored on the thread. */
export type RuntimeMode = "approval-required" | "auto-accept-edits" | "full-access";
/** Plan sits on top of the runtime mode. */
export type InteractionMode = "default" | "plan";

export interface ModelChoice {
  model: string;
  /** null = the model's own default. */
  effort: string | null;
}

export interface SessionHelper {
  name: string;
  title: string;
  /** When to call it. */
  description: string;
  prompt: string;
  /** null = the chat's model. */
  model: string | null;
  uses: AgentUse[];
  /** Names of the user's own tool servers it may use. */
  tools: string[];
  /** Names of the helpers it may start itself. None = it starts nobody. */
  starts?: string[];
  /** The part of `prompt` about those: one that is a process of its own starts nobody. */
  startsText?: string;
  /** Only while another helper started it: it may run tests, also when it changes no files. */
  tests?: boolean;
  /** Its own guardrails. */
  never: string[];
  ask: string[];
  /** Names of skills it has in view from the start. */
  skills: string[];
  /** The connected repo it works for. */
  repo?: string;
  /** The folder of its own repo, when that is not the chat's: the guardrails there hold for it too. */
  root?: string;
}
/** The agent that answers in a chat: what it may use, and who it may call. */
export interface SessionAgent {
  name: string;
  title: string;
  uses: AgentUse[];
  tools: string[];
  never: string[];
  ask: string[];
  helpers: SessionHelper[];
  /** Its helpers may put folders on the chat's list too. */
  addsFolders?: boolean;
  /** It may use the user's servers although it runs no commands: a chat without a repo. */
  servers?: boolean;
  /** Tools of plugins that change things: not for a helper that another helper started. */
  changing?: string[];
  /** Repos it may look in from a chat that has none: their guardrails count there. */
  repos?: string[];
}
/** What the chat's agent, the rules and the settings add. Made again before every message, so a change counts from the next one. */
export interface SessionSkills {
  /** null = no agent picked: everything Claude Code can do, under the chat's permission mode. */
  agent: SessionAgent | null;
  /** Told to Claude on top of its own prompt. */
  instructions: string;
  /** The folder Claude loads the user's skills from. Another one for every change. Null = no skills here. */
  plugin: string | null;
  /** Folders outside the repo it may read without asking. */
  readFolders: string[];
  /** Another program than Claude: the other folders on the chat's list, where it works too. Its process reaches only those it started with. */
  workFolders?: string[];
  /** Where scripts of this repo lie that stay. It writes there without asking. */
  scripts?: string;
  /** How each skill is opened, by the name the user knows: for a `/name` in a message. */
  openSkill?: Record<string, string>;
  /** The chat's way of working: which of our own tools it gets. */
  mode?: ChatMode | null;
  /** Also load the user's own ~/.claude settings and tools. */
  ownSettings: boolean;
  /** The user's own tool servers that are on here. */
  tools: SessionTool[];
  /** Programs of the plugins that are on: as tools, and at moments of the chat. */
  plugins?: SessionPlugin[];
  /** Jira is connected, so it can be read. */
  jira: boolean;
  /** It may write down what the next agent should know. */
  notes?: boolean;
  /** It may give connected repos their part of the work. */
  worksIn?: boolean;
  /** It can ask how the repos hang together, and get one that is not here to read it. */
  map?: boolean;
  fetches?: boolean;
  /** What the guardrails never allow anybody in this chat, for the lock around its process. Another one needs a new process. */
  closed?: Closed;
  /** Make the chat shorter by itself at so many tokens. Left out = when it is nearly full. */
  shortenAt?: number;
  /** What the user opened for all agents: files with passwords, or everything. Left out = neither. */
  free?: "secrets" | "all";
  /** The chat has no repo. */
  noRepo?: boolean;
  /** It has none, and may change things all the same: the user lets agents do everything. */
  opens?: boolean;
  /** Nobody waits for it: an automation or another chat started it. */
  alone?: boolean;
  /** Another agent started it: none of the tools for the chat's own agent. */
  started?: true;
}

/** An agent that the one of a chat started, as a process of its own (`providers/agents/`). */
export interface StartedAs {
  name: string;
  title: string;
  /** Our name for it, the same each time it goes on. */
  id: string;
  /** The call that started it. */
  call: string;
  /** The chat's own agent, with this one on its list: what may be done hangs on both. */
  main: SessionAgent;
}

export interface SessionOptions {
  threadId: string;
  /** Claude's session id. We pick a uuid for a new conversation. */
  nativeSessionId: string;
  /** True once Claude has started this session before (`threads.claude_session_ready`). */
  resume: boolean;
  /** Not started yet: it begins as a copy of this session. */
  copyOf?: string;
  /** Go on from this entry of its history: what came after was taken out of the chat. */
  resumeAt?: string;
  cwd: string;
  /** The chat's name; giving one saves Claude a naming request. */
  title: string;
  model: ModelChoice;
  mode: RuntimeMode;
  interactionMode: InteractionMode;
  /** The user lets Claude use this repo's own `.claude` settings (or it has none). */
  repoSettings: boolean;
  skills?: SessionSkills;
  /** It is not the chat itself but an agent it started. */
  as?: StartedAs;
}

export interface TurnInput {
  /** = runs.id, a uuid. Claude echoes it on the reply. */
  turnId: string;
  text: string;
  /** First the talk so far is made shorter, in the program's own way. */
  shortenFirst?: true;
  images?: { mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string }[];
}

/** Tokens by what they were: new input, what Claude wrote, and what was put in or read from its memory of the talk so far. */
export interface Tokens {
  input: number;
  output: number;
  cacheWritten: number;
  cacheRead: number;
}
/** What one model used. */
export interface ModelTokens extends Tokens {
  model: string;
  dollars: number;
}

export type FailureKind = "usage_limit" | "auth" | "overloaded" | "conversation_not_found" | "startup" | "unreachable" | "provider_error" | "money_limit" | "flagged";

export interface TurnFailure {
  kind: FailureKind;
  /** Plain words for the user. */
  message: string;
  /** When a usage limit ends (ISO), if Claude said so. */
  resetAt?: string;
}

/** One that a tool gave back. */
export interface ToolPicture {
  /** As base64. */
  data: string;
}

/** `itemId` is stable within the turn; `*.done` carries the full text and ends the item. */
export type ProviderEvent =
  | { type: "session.ready"; nativeSessionId: string; model: string; permissionMode: string }
  | { type: "text.delta"; itemId: string; text: string }
  | { type: "thinking.delta"; itemId: string; text: string }
  /** `parent` = the call that started the helper that says or does it; null = the chat itself. */
  | { type: "message.done"; itemId: string; text: string; parent?: string | null }
  | { type: "thinking.done"; itemId: string; text: string }
  /** The request broke off and Claude started this reply again; its text is void. */
  | { type: "item.abandoned"; itemId: string }
  /** Claude's safety check stopped this part of the answer, and Claude went on after it. `model` = another one went on, by its name. */
  | { type: "reply.flagged"; itemIds: string[]; model?: string }
  /** Something the user should know about this chat; nothing stopped. */
  | { type: "notice"; id: string; text: string }
  /** For our own tools: what Claude has written of the call so far. Null = it broke off and starts again. */
  | { type: "tool.writing"; toolUseId: string; name: string; json: string | null }
  | { type: "tool.started"; toolUseId: string; name: string; input: Record<string, unknown>; parent?: string | null }
  /** `data` = the result in parts, for the tools that have one. */
  | { type: "tool.done"; toolUseId: string; output: string; isError: boolean; data?: unknown; /** In `output` each is a line "[image]". */ pictures?: ToolPicture[]; /** A helper that was ended before it was done. */ stopped?: true }
  /** What the main agent wrote with this call to a helper that works (`SendMessage`) is with that one now. */
  | { type: "message.arrived"; toolUseId: string }
  /** The main agent had its say. Until it says or does something again, only the helpers it started work. */
  | { type: "main.rests" }
  /** Claude Code's name for the helper that this call started. */
  | { type: "helper.named"; toolUseId: string; agentId: string; /** Its conversation, for one that is a process of its own. */ session?: string }
  /** What a helper cost, an estimate from what Claude Code counted. Comes when the whole turn is over. */
  | { type: "helper.cost"; toolUseId: string; dollars: number; tokens?: ModelTokens[] }
  /** Claude waits for a yes or no before it does this. `blockedPath` = it is about something outside the chat's folder. */
  | { type: "approval.requested"; requestId: string; tool: string; input: Record<string, unknown>; blockedPath: string | null; /** Where, and by which helper. */ cwd: string; helper: string | null; above?: readonly string[] | null }
  /** Claude no longer needs the answer. */
  | { type: "approval.closed"; requestId: string }
  | { type: "turn.done"; turnId: string; status: "completed" | "interrupted" | "failed"; failure?: TurnFailure; /** What the whole conversation has cost so far, in dollars; an estimate. */ totalCostUsd?: number; /** What each model used so far in the whole session, its helpers included. */ totalUsage?: ModelTokens[] };

/** Something handed to an answer that is going on. */
export interface Addition {
  text: string;
  images?: NonNullable<TurnInput["images"]>;
  /** Only the user's own words count as theirs. */
  from: "user" | "app";
  /** Claude keeps it under this id. */
  id?: string;
}

/** One live Claude process for one chat. */
export interface ProviderSession {
  readonly threadId: string;
  /** Options this process was started with; another key means close and reopen with resume. */
  readonly key: string;
  /** Hand over one user message. The reply arrives as events and ends with `turn.done`. */
  send(turn: TurnInput): void;
  /** While helpers work: the main agent gets this right away, or between two steps. False = no answer is going on, or none of them works. */
  add(what: Addition): boolean;
  /** Answer an `approval.requested`. `text` = what the user said with a no, or the answer to a helper's question. False when it is no longer open. */
  answer(requestId: string, allow: boolean, text?: string, /** What the call goes on with, when it is not what Claude wrote. */ input?: Record<string, unknown>): boolean;
  /** What it has in view now. Null = it can't say right now. */
  context?(): Promise<ContextSaid | null>;
  /** It has a way of its own to make the talk shorter. Left out = as Claude, always. */
  canShorten?(): boolean;
  /** Ask Claude to stop this turn; it still ends with `turn.done`. The process stays. */
  interrupt(): Promise<void>;
  /** End one command that was started with `run_in_background`, by the call id of the chat item. `false` = it was not known or already over. */
  stopBackground?(toolUseId: string): Promise<boolean>;
  /** Stop the process and wait until it is gone. Safe to call twice. */
  close(): Promise<void>;
  on(event: "event", listener: (event: ProviderEvent) => void): unknown;
  /** The process ended, for any reason. */
  on(event: "exit", listener: () => void): unknown;
  off(event: "event", listener: (event: ProviderEvent) => void): unknown;
  off(event: "exit", listener: () => void): unknown;
}

/** One thing Claude is about to do. `helper` = the type of the helper that does it, null = the chat itself. */
export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
  cwd: string;
  helper: string | null;
  /** Tells two helpers of one type apart. */
  helperId?: string;
  /** The helpers above it, the nearest first: [] = the chat's own agent started it, null = nobody can say. Left out = as []. */
  above?: readonly string[] | null;
  /** The call that started it. */
  startedBy?: string;
  /** For a helper that starts one: how many it, and all helpers in this answer, started before. */
  before?: { mine: number; inAnswer: number };
  /** Claude's id of this call. */
  callId?: string;
  /** Its program doesn't always tell what it reads. */
  readsUnseen?: true;
}
export interface ToolVerdict {
  decision: "allow" | "ask" | "block";
  /** For Claude, and for the step in the chat. */
  reason?: string;
  /** Only the time of the chat is up; the guardrails have nothing against it. */
  limit?: true;
  /** Told to Claude together with the result. */
  note?: string;
}
/** Asked before every tool call, in every mode. If it throws, the call is refused. */
export type ToolCheck = (opts: SessionOptions, call: ToolCall) => ToolVerdict | Promise<ToolVerdict>;

/** When a helper is back: what the main agent has to know that the helper can't vouch for. `callId` = the call that started or woke it. */
export type HelperBack = (threadId: string, callId: string) => string | null;

/** A helper of the chat, by Claude Code's name for it: what kind it is, and the call that started it first. Null = there is none. */
export type HelperOf = (threadId: string, agentId: string) => { name: string; firstCall: string } | null;

/** What is settled in the chat, in one line, when Claude can't have it in view: a long chat was just shortened, or a helper starts. Null = nothing is. */
export type Reminder = (threadId: string, why: "shortened" | "helper", /** Which one starts. */ helper?: string) => string | null;

/** The answer is about to end with `text`. What is returned is told to Claude, and it goes on; null = it ends. Asked once in an answer; `working` = the main agent only pauses, helpers still work for it. */
export type Ending = (threadId: string, text: string, working?: boolean) => string | null;

export interface Provider {
  readonly id: ProviderId;
  sessionKey(opts: SessionOptions): string;
  /**
   * Resolves when the process is up. Rejects with `ProviderStartError` when it can't start, or when
   * `signal` aborts first; no process is left behind then.
   */
  openSession(opts: SessionOptions, signal?: AbortSignal): Promise<ProviderSession>;
}
