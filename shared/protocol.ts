// WebSocket protocol shared by backend and frontend. Types plus one constant; no other runtime code,
// so neither side pulls in the other's code. Backend: `import type … from "../../shared/protocol.ts"`.

import type { AccountMethods } from "./accounts.ts";
import type { ApiModelMethods } from "./apiModels.ts";
import type { LanguageMethods } from "./language.ts";
import type { ModelOption, ProviderId, ProviderView, SetUpWhat } from "./providers.ts";
import type { ChatEvent, FolderList, OpenThreadSnapshot, Project, RepoSettingsView, ShellSnapshot } from "../backend/src/chats/types.ts";
import type { Allowance } from "../backend/src/runs/asks.ts";
import type { DispatchResult } from "../backend/src/runs/types.ts";
import type { AutoMethods } from "./auto.ts";
import type { ChecklistMethods } from "./checklist.ts";
import type { DoMethods } from "./doing.ts";
import type { HelperMethods } from "./helpers.ts";
import type { LaterMethods, ProgramMethods } from "./later.ts";
import type { ComputerMethods } from "./computer.ts";
import type { ContextMethods } from "./context.ts";
import type { LimitMethods } from "./limits.ts";
import type { DeviceMethods } from "./link.ts";
import type { BackupMethods } from "./backups.ts";
import type { ServerMethods } from "./servers.ts";
import type { TeamChanged, TeamMethods } from "./team.ts";
import type { ExtensionMethods } from "./extensions.ts";
import type { VersionMethods } from "./version.ts";
import type { CodeMapMethods } from "./codemap.ts";
import type { MemoryMethods } from "./memory.ts";
import type { WorkChanged, WorkMethods } from "./work.ts";
import type { WorkflowMethods } from "./workflows.ts";

/** The computer Z7 Code runs on, as the backend knows it. */
export interface HostSystem {
  id: "mac" | "windows" | "linux";
  /** "macOS", "Windows", "Linux". */
  name: string;
  /** "Finder", "File Explorer", "the file manager". */
  fileManager: string;
}

export type * from "./apiModels.ts";
export type * from "./auto.ts";
export type * from "./backups.ts";
export type * from "./checklist.ts";
export type * from "./doing.ts";
export type * from "./helpers.ts";
export type * from "./later.ts";
export type * from "./limits.ts";
export type * from "./link.ts";
export type * from "./team.ts";
export type * from "./extensions.ts";
export type * from "./version.ts";
export type * from "./work.ts";
export type * from "./workflows.ts";
export type {
  ApprovalPayload,
  ChatEvent as DomainEvent,
  Checkpoint,
  FolderList,
  HelperPayload,
  HistoryPage,
  Item,
  ItemDelta,
  OpenThreadSnapshot,
  Project,
  QuestionPayload,
  RepoSettingsView,
  Run,
  PageThread as Thread,
  ShellSnapshot,
  StreamingText,
  ThreadSnapshot,
  TodoListPayload,
  ToolPayload,
} from "../backend/src/chats/types.ts";
import type { MessageHit } from "../backend/src/chats/search.ts";
export type { MemoryFact, MemoryLevel, MemoryPriority } from "./memory.ts";
export type { MessageHit } from "../backend/src/chats/search.ts";
export type { Allowance } from "../backend/src/runs/asks.ts";
export type { DispatchResult } from "../backend/src/runs/types.ts";

/** Bump on any breaking change. The client sends it as `/ws?v=<n>`; a mismatch closes with 4426. */
export const PROTOCOL_VERSION = 1;

/** Close code for a tab that runs an older/newer app than the server. */
export const CLOSE_PROTOCOL_MISMATCH = 4426;

// ---------- ids ----------
export type ReqId = string; // client-made, unique per socket
export type SubId = string; // client-made, unique per socket
export type Seq = number; // event log row id, global, strictly increasing

// ---------- client → server ----------
export type ClientMsg =
  | { t: "req"; id: ReqId; method: MethodName; params: unknown }
  | { t: "sub"; id: SubId; topic: "thread"; threadId: string; afterSeq?: Seq }
  | { t: "sub"; id: SubId; topic: "shell"; afterSeq?: Seq }
  | { t: "unsub"; id: SubId }
  | { t: "ping"; at: number };

export type SubMsg = Extract<ClientMsg, { t: "sub" }>;

// ---------- server → client ----------
export type SubEndReason = "overflow" | "error" | "not-found";

export type ServerMsg =
  | { t: "hello"; protocol: number; bootId: string; serverTime: string; /** The computer shows 7:35 pm, not 19:35. */ twelve?: boolean; /** The computer Z7 Code runs on: "Windows", "File Explorer". */ system?: HostSystem }
  | { t: "res"; id: ReqId; ok: true; result: unknown }
  | { t: "res"; id: ReqId; ok: false; error: WireError }
  // subscription stream
  | { t: "snapshot"; sub: SubId; seq: Seq; data: OpenThreadSnapshot | ShellSnapshot }
  | { t: "event"; sub: SubId; seq: Seq; event: ChatEvent }
  | { t: "delta"; sub: SubId; target: "item"; id: string; offset: number; chunk: string }
  | { t: "synced"; sub: SubId; seq: Seq } // catch-up finished
  | { t: "sub-end"; sub: SubId; reason: SubEndReason; message?: string }
  /** Something outside the chats changed; ask for it again if the page shows it. */
  | { t: "changed"; what: ChangedWhat; /** Only what is shown of these chats is different now. Left out = anything may be. */ chats?: readonly string[] }
  // liveness
  | { t: "pong"; at: number }
  | { t: "hb" }; // server idle heartbeat

export type ChangedWhat = TeamChanged | WorkChanged | "auto" | "checklist" | "helpers" | "later" | "limits" | "computer" | "providers" | "devices" | "backups" | "version" | "workflows" | "servers" | "memory" | "codemap" | "problems" | "extensions";

export interface WireError {
  /** `disconnected` is made by the client when the socket drops before a reply. */
  code: "bad_request" | "not_found" | "conflict" | "busy" | "internal" | "disconnected";
  message: string; // plain words, shown to the user
}

export type { ModelOption, ProviderId, ProviderView };

// ---------- methods: one map, both sides typed from it ----------
// Other areas add entries here when their handlers land; the socket layer does not care what they mean.
// A method whose params have a `commandId` is safe to repeat: the client sends it again after a lost
// connection and the server handles it once. The others fail with `disconnected`.
export interface Methods extends AccountMethods, ApiModelMethods, AutoMethods, BackupMethods, ChecklistMethods, CodeMapMethods, ComputerMethods, ContextMethods, DeviceMethods, DoMethods, ExtensionMethods, HelperMethods, LanguageMethods, LimitMethods, LaterMethods, MemoryMethods, ProgramMethods, ServerMethods, TeamMethods, VersionMethods, WorkMethods, WorkflowMethods {
  /** Round-trip check for the socket layer (sockets-plan step 4). */
  "debug.echo": { params: { text: string }; result: { text: string } };
  /** Send a message to a chat. It is answered now or waits behind the current answer; the reply comes over the chat's subscription. */
  "thread.send": { params: { commandId: string; threadId: string; text: string; /** Ids. */ attachments?: string[]; /** Ids of comments on lines, sent along. */ comments?: string[]; /** What is picked in the card of Claude's question; the text then is the answer in own words. */ picked?: Record<string, string[]> }; result: DispatchResult | { /** Claude had asked something, and this was the answer. */ kind: "answered" } };
  /** Stop the answer. Messages that wait behind it stay, until the user sends or removes them. */
  "thread.stop": { params: { threadId: string }; result: Record<string, never> };
  /** End one command that an agent started in the background. `itemId` is the id of the command item in the chat. `stopped` = it was running and is being ended; false = it was already over, or the chat's program is not open. */
  "command.stop": { params: { threadId: string; itemId: string }; result: { stopped: boolean } };
  /** Every background command that is still running, across all chats the user has open. For the panel that shows and stops them. */
  "commands.beside": { params: Record<string, never>; result: { commands: { threadId: string; threadTitle: string; itemId: string; command: string; description: string; canStop: boolean; startedAt: string; runId: string | null }[] } };
  /** A message that waits (a `queued` run). Fails when Claude has it already. */
  "waiting.change": { params: { threadId: string; runId: string; text: string }; result: Record<string, never> };
  "waiting.remove": { params: { threadId: string; runId: string }; result: Record<string, never> };
  /** `chat` = works in the same folder; `most` = so many chats work already, and no more may. */
  "waiting.why": { params: { threadId: string }; result: { chat: { id: string; title: string } | null; most: number | null } };
  /** Stops the answer in progress and sends it. When it waits for another chat, it starts beside that one. */
  "waiting.now": { params: { threadId: string; runId: string }; result: Record<string, never> };
  /** What the user allowed for good in this chat. */
  "allowances.list": { params: { threadId: string }; result: { allowances: Allowance[] } };
  "allowances.remove": { params: { threadId: string; id: number }; result: Record<string, never> };
  /** The models an agent of the team can have as its own: Claude's, in the order to show them. */
  "models.list": { params: Record<string, never>; result: ModelOption[] };
  /** The programs a chat can work with, Claude first. `again` = look anew at what is installed and signed in. */
  "providers.list": { params: { again?: boolean }; result: { providers: ProviderView[] } };
  /** Offer a program in chats, or not. */
  "providers.turn": { params: { id: ProviderId; on: boolean }; result: Record<string, never> };
  /** Runs its maker's command in a terminal of the user, which is then read like one of a chat with `setUpKey(id)`. */
  "providers.setUp": { params: { id: ProviderId; what: SetUpWhat; /** Signs in to this one of its accounts; the terminal is then `setUpKey(id, account)`. */ account?: string; cols: number; rows: number }; result: { id: string } };
  /** Which models can be picked in chats. */
  "providers.show": { params: { models: string[]; on: boolean }; result: Record<string, never> };
  /** Adds a model by the name its program knows it by, or takes it away again. */
  "providers.ownModel": { params: { id: ProviderId; model: string; on: boolean }; result: Record<string, never> };
  /** Add a repo to the list, or get it when it is already there. */
  "project.open": { params: { path: string }; result: Project };
  "project.settings": { params: { projectId: string }; result: RepoSettingsView };
  /** `hash` = what the user was shown. */
  "project.useSettings": { params: { projectId: string; use: boolean; hash: string | null }; result: RepoSettingsView };
  /** In what was said, in all chats. */
  "chats.search": { params: { text: string }; result: { hits: MessageHit[] } };
  /** null = the home folder. */
  "folders.list": { params: { path: string | null }; result: FolderList };
}
export type MethodName = keyof Methods;
export type MethodParams<M extends MethodName> = Methods[M]["params"];
export type MethodResult<M extends MethodName> = Methods[M]["result"];
