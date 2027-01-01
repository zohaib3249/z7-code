import { providerOf, type ProviderId } from "../../../shared/providers.ts";
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { modeNow } from "../../../shared/modes.ts";
import type { LaterMark } from "../../../shared/later.ts";
import type { ChatMode } from "../../../shared/work.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { AppError } from "../lib/errors.ts";
import { type MessageHit, searchMessages } from "./search.ts";
import { emitSafely, type ChatBus } from "./bus.ts";
import {
  decodeHistoryCursor,
  encodeHistoryCursor,
  HISTORY_MAX_BYTES,
  HISTORY_MAX_USER_TURNS,
  OPEN_FIRST,
  OPEN_WHOLE,
  REST_STEPS,
  REPLAY_MAX_EVENTS,
  type ReplayStats,
} from "./history.ts";
import type {
  ChatEvent,
  Checkpoint,
  CheckpointFile,
  HelperPayload,
  HistoryPage,
  InteractionMode,
  Item,
  ItemStatus,
  ItemType,
  NewChatEvent,
  OpenThreadSnapshot,
  PageThread,
  Project,
  Run,
  RunErrorClass,
  RunSource,
  RunStatus,
  RuntimeMode,
  Thread,
  ThreadRunState,
  ShellSnapshot,
  ThreadSnapshot,
  WorkspaceKind,
  WorktreeState,
} from "./types.ts";
import type { ModelTokens } from "../providers/types.ts";

type Row = Record<string, unknown>;

export interface NewProject {
  title: string;
  rootPath: string;
  defaultModel?: string | null;
}

/**
 * Thread fields at creation. The workspace fields are stored as given; choosing the branch and
 * folder (and creating the worktree) is the worktree module's job (chats-plan §6.6).
 */
export interface NewThread {
  projectId: string;
  title?: string;
  model: string;
  effort?: string | null;
  account?: string | null;
  runtimeMode: RuntimeMode;
  interactionMode?: InteractionMode;
  mode?: ChatMode | null;
  agentType?: string | null;
  agentSnapshot?: unknown;
  workspaceKind: WorkspaceKind;
  baseRef?: string | null;
  branch?: string | null;
  branchIsTemporary?: boolean;
  worktreePath?: string | null;
  partOf?: string | null;
}

export const DEFAULT_THREAD_TITLE = "New chat";

/** Items of run N sit at N * POSITION_STRIDE + n; the user message is + 0. */
export const POSITION_STRIDE = 1_000_000;

export interface SendMessageInput {
  /** Client-made idempotency key; a repeat returns the first result and writes nothing. */
  commandId: string;
  threadId: string;
  text: string;
  /** Stored as given in the user_message payload (chats-plan §6.6b fills the shape). */
  attachments?: unknown[];
  /** On lines of the changes. */
  comments?: unknown[];
  /** The message starts this version of the plan. */
  plan?: { itemId: string; version: number };
  /** It was planned before. */
  later?: LaterMark;
  source?: RunSource;
  /** `starting` when nothing else is active (the caller decides, under its thread lock), else `queued`. */
  status: "queued" | "starting";
  continuationOfRunId?: string | null;
}

export interface SendMessageResult {
  run: Run;
  userItem: Item;
  /** True when this commandId was already handled; nothing was written. */
  duplicate: boolean;
}

export interface ItemInput {
  /** Omit to create; give an existing id to update it in place (position is kept). */
  id?: string;
  threadId: string;
  runId: string;
  type: ItemType;
  status: ItemStatus;
  /** For these three: omitted keeps the stored value on update, `null` clears it. */
  nativeId?: string | null;
  parentItemId?: string | null;
  text?: string | null;
  payload: unknown;
}

/** Extra fields to write with a run's status; times and queue position follow from the status itself. */
export interface RunPatch {
  /** The one Claude was started with. */
  mode?: ChatMode | null;
  model?: string;
  claudeSessionId?: string;
  errorClass?: RunErrorClass | null;
  errorText?: string | null;
  usageLimitResetAt?: string | null;
  /** Of the whole Claude conversation; what this run alone cost is worked out from it. */
  totalCostUsd?: number;
  totalUsage?: ModelTokens[];
}

export const ACTIVE_RUN_STATUSES = ["starting", "running", "waiting"] as const satisfies readonly RunStatus[];
const isActive = (s: RunStatus) => (ACTIVE_RUN_STATUSES as readonly RunStatus[]).includes(s);
const isEnded = (s: RunStatus) => s !== "queued" && !isActive(s);

/** What the sidebar shows for a chat whose newest run has this status. */
function threadRunState(status: RunStatus, errorClass: RunErrorClass | null): ThreadRunState {
  if (status === "waiting") return "waiting";
  if (isActive(status)) return "running";
  if (status === "completed") return "finished";
  if (status === "failed") return errorClass === "usage_limit" ? "limited" : "failed";
  return "idle";
}

const SEND_COMMAND = "thread.send";
/** What a chat says once nothing is asked in the answer itself. The question of Auto first, then the plan, then work that goes on by itself. */
const RESTS = `CASE
  WHEN EXISTS (SELECT 1 FROM decisions WHERE thread_id = threads.id AND kind IN ('auto', 'do') AND status = 'open') THEN 'question'
  WHEN EXISTS (SELECT 1 FROM decisions WHERE thread_id = threads.id AND kind = 'plan' AND status = 'open') THEN 'plan'
  WHEN EXISTS (SELECT 1 FROM auto_rounds WHERE thread_id = threads.id AND state = 'running') THEN 'auto' END`;

/** Events that change a sidebar row; the shell subscription sends only these. */
export const SHELL_EVENT_TYPES = ["project.upserted", "thread.upserted", "thread.deleted"] as const;
const SHELL_TYPES_SQL = SHELL_EVENT_TYPES.map((t) => `'${t}'`).join(", ");

/** meta key written by event pruning (chats step 13); 0 until anything is pruned. */
export const META_PRUNED_THROUGH = "events_pruned_through";

let lastStamp = 0;
/** Strictly increasing ISO time, so "newest first" by updated_at is stable within one millisecond. */
function now(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const json = (v: unknown) => (v === null || v === undefined ? null : JSON.parse(String(v)));

export function projectFromRow(r: Row): Project {
  return {
    id: String(r.id),
    title: String(r.title),
    rootPath: String(r.root_path),
    defaultModel: str(r.default_model),
    settingsUse: str(r.settings_use) as Project["settingsUse"],
    settingsHash: str(r.settings_hash),
    setupFrom: str(r.setup_from),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    deletedAt: str(r.deleted_at),
  };
}

export function threadFromRow(r: Row): Thread {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    title: String(r.title),
    model: String(r.model),
    effort: str(r.effort),
    account: str(r.account),
    runtimeMode: String(r.runtime_mode) as RuntimeMode,
    interactionMode: String(r.interaction_mode) as InteractionMode,
    mode: modeNow(r.mode),
    runState: String(r.run_state) as ThreadRunState,
    badge: str(r.badge) as Thread["badge"],
    ...(r.run_state === "running" && r.waits_json ? { waitsFor: json(r.waits_json) as string[] } : {}),
    agentType: str(r.agent_type),
    agentSnapshot: json(r.agent_snapshot_json),
    claudePid: num(r.claude_pid),
    workspaceKind: String(r.workspace_kind) as WorkspaceKind,
    branchIsTemporary: Number(r.branch_is_temporary) === 1,
    baseRef: str(r.base_ref),
    branch: str(r.branch),
    worktreePath: str(r.worktree_path),
    worktreeState: String(r.worktree_state) as WorktreeState,
    claudeSessionId: str(r.claude_session_id),
    claudeSessionReady: Number(r.claude_session_ready) === 1,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    archivedAt: str(r.archived_at),
    settledAt: str(r.settled_at),
    deletedAt: str(r.deleted_at),
    partOf: str(r.part_of),
  };
}

/** Also for events from before, which still have all of it. */
export function forPage(thread: Thread | PageThread): PageThread {
  const title = (thread.agentSnapshot as { title?: unknown } | null)?.title;
  return { ...thread, agentSnapshot: typeof title === "string" ? { title } : null };
}

export interface TxOutput<T> {
  result: T;
  events: NewChatEvent[];
}

/** What came on top of `before`. A counter below the one before: Claude began counting again. */
function usageOf(reported: ModelTokens[], before: readonly ModelTokens[]): NonNullable<Run["usage"]> {
  const kinds = ["input", "output", "cacheWritten", "cacheRead", "dollars"] as const;
  const used = reported.map((now) => {
    const was = before.find((b) => b.model === now.model);
    if (!was || kinds.some((k) => was[k] > now[k] + 1e-9)) return now;
    return { model: now.model, input: now.input - was.input, output: now.output - was.output, cacheWritten: now.cacheWritten - was.cacheWritten, cacheRead: now.cacheRead - was.cacheRead, dollars: now.dollars - was.dollars };
  });
  return { used: used.filter((u) => u.input + u.output + u.cacheWritten + u.cacheRead > 0), reported };
}

const LATEST_SQL = "SELECT MAX(seq) FROM events WHERE thread_id = ? AND seq > ? AND seq <= ? GROUP BY entity_id";

/**
 * All chat writes. Each write is one SQLite transaction that changes state rows and appends one
 * `events` row per change; the events are emitted on the bus after COMMIT, in the same tick.
 * Never `await` inside `tx`: node:sqlite is synchronous, which is what keeps commit + publish ordered.
 */
export class ChatStore {
  readonly db: DatabaseSync;
  private readonly bus: ChatBus;
  /** Committed events not yet emitted; drained in seq order by the outermost emitter. */
  private readonly outbox: ChatEvent[] = [];
  private draining = false;

  constructor(db: DatabaseSync, bus: ChatBus) {
    this.db = db;
    this.bus = bus;
  }

  tx<T>(fn: () => TxOutput<T>, commandId?: string): T {
    if (this.db.isTransaction) {
      throw new Error("ChatStore.tx cannot be nested; compose the writes inside one tx instead.");
    }
    this.db.exec("BEGIN IMMEDIATE");
    let out: TxOutput<T>;
    const stored: ChatEvent[] = [];
    try {
      out = fn();
      for (const e of out.events) stored.push(this.insertEvent(e, commandId));
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    this.outbox.push(...stored);
    this.drain();
    return out.result;
  }

  /**
   * Emit committed events in seq order. A listener may write (another `tx`) while we emit; its
   * events join the queue behind the ones still waiting instead of jumping ahead of them, because
   * a subscriber that saw a newer seq drops every older one.
   */
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      for (let e = this.outbox.shift(); e !== undefined; e = this.outbox.shift()) emitSafely(this.bus, "event", e);
    } finally {
      this.draining = false;
    }
  }

  // ---------- projects ----------

  createProject(input: NewProject): Project {
    const title = input.title.trim();
    const given = input.rootPath.trim();
    if (!title) throw new AppError("bad_request", "Give the project a name.");
    if (!given) throw new AppError("bad_request", "Pick the project's folder.");
    if (!isAbsolute(given)) {
      throw new AppError("bad_request", `Pick the project's folder by its full path, starting with "/" (for example /Users/you/code/shop).`);
    }
    const rootPath = resolve(given);
    return this.tx(() => {
      const taken = this.db
        .prepare("SELECT title FROM projects WHERE root_path = ? AND deleted_at IS NULL")
        .get(rootPath) as { title: string } | undefined;
      if (taken) {
        throw new AppError("conflict", `The folder ${rootPath} is already the project "${taken.title}". Open that project instead.`);
      }
      const at = now();
      const row = this.db
        .prepare(
          `INSERT INTO projects (id, title, root_path, default_model, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(randomUUID(), title, rootPath, input.defaultModel ?? null, at, at) as Row;
      const project = projectFromRow(row);
      return { result: project, events: [{ type: "project.upserted", projectId: project.id, payload: project }] };
    });
  }

  getProject(projectId: string): Project | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL").get(projectId) as Row | undefined;
    return row ? projectFromRow(row) : null;
  }

  listProjects(): Project[] {
    return (this.db.prepare("SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY title COLLATE NOCASE, created_at").all() as Row[]).map(projectFromRow);
  }

  /** Opened again after it was taken out of the list: the same repo, with its chats. Null = never seen this folder. */
  reviveProject(rootPath: string): Project | null {
    const row = this.db.prepare("SELECT id FROM projects WHERE root_path = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 1").get(rootPath) as { id: string } | undefined;
    if (!row) return null;
    return this.writeProject("deleted_at = NULL", [], row.id, "deleted_at IS NOT NULL");
  }

  /** Out of the list. The folder and the chats stay. */
  removeProject(projectId: string): Project {
    return this.updateProject(projectId, "deleted_at = ?", [now()]);
  }

  /** The folder is somewhere else now; chats that worked in it follow. */
  moveProject(projectId: string, rootPath: string): Project {
    const before = this.getProject(projectId);
    if (!before) throw projectNotFound();
    const project = this.updateProject(projectId, "root_path = ?", [rootPath]);
    const chats = this.db.prepare("SELECT id FROM threads WHERE project_id = ? AND worktree_path = ? AND deleted_at IS NULL").all(projectId, before.rootPath) as { id: string }[];
    for (const { id } of chats) this.updateThread(id, "worktree_path = ?", [rootPath]);
    return project;
  }

  setSetupFrom(projectId: string, path: string | null): Project {
    return this.updateProject(projectId, "setup_from = ?", [path]);
  }

  renameProject(projectId: string, title: string): Project {
    const clean = title.trim();
    if (!clean) throw new AppError("bad_request", "Give the project a name.");
    return this.updateProject(projectId, "title = ?", [clean]);
  }

  /** The user's answer about the repo's `.claude` files; `hash` = what they said yes to. */
  setRepoSettings(projectId: string, use: "on" | "off", hash: string | null): Project {
    return this.updateProject(projectId, "settings_use = ?, settings_hash = ?", [use, hash]);
  }

  private updateProject(projectId: string, set: string, args: Array<string | null>): Project {
    return this.writeProject(set, args, projectId, "deleted_at IS NULL");
  }

  private writeProject(set: string, args: Array<string | null>, projectId: string, where: string): Project {
    return this.tx(() => {
      const row = this.db
        .prepare(`UPDATE projects SET ${set}, updated_at = ? WHERE id = ? AND ${where} RETURNING *`)
        .get(...args, now(), projectId) as Row | undefined;
      if (!row) throw projectNotFound();
      const project = projectFromRow(row);
      return { result: project, events: [{ type: "project.upserted", projectId: project.id, payload: project }] };
    });
  }

  // ---------- threads ----------

  createThread(input: NewThread): Thread {
    if (!input.model.trim()) throw new AppError("bad_request", "Pick a model for this chat.");
    return this.tx(() => {
      const at = now();
      // Every chat belongs to a row in there. This one counts as removed from the start, so nothing takes it for a repo.
      if (input.projectId === WITHOUT_REPO) this.db.prepare("INSERT OR IGNORE INTO projects (id, title, root_path, created_at, updated_at, deleted_at) VALUES (?, 'Without a repo', '', ?, ?, ?)").run(WITHOUT_REPO, at, at, at);
      else if (!this.getProject(input.projectId)) throw projectNotFound();
      const row = this.db
        .prepare(
          `INSERT INTO threads (id, project_id, title, model, effort, runtime_mode, interaction_mode,
             agent_type, agent_snapshot_json, workspace_kind, branch_is_temporary, base_ref, branch,
             worktree_path, mode, part_of, account, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          randomUUID(),
          input.projectId,
          input.title?.trim() || DEFAULT_THREAD_TITLE,
          input.model,
          input.effort ?? null,
          input.runtimeMode,
          input.interactionMode ?? "default",
          input.agentType ?? null,
          input.agentSnapshot === undefined || input.agentSnapshot === null ? null : JSON.stringify(input.agentSnapshot),
          input.workspaceKind,
          input.branchIsTemporary ? 1 : 0,
          input.baseRef ?? null,
          input.branch ?? null,
          input.worktreePath ?? null,
          input.mode ?? null,
          input.partOf ?? null,
          input.account ?? null,
          at,
          at,
        ) as Row;
      const thread = threadFromRow(row);
      return { result: thread, events: [{ type: "thread.upserted", threadId: thread.id, payload: thread }] };
    });
  }

  /** A live (not deleted) thread, archived or not. */
  getThread(threadId: string): Thread | null {
    const row = this.db.prepare("SELECT * FROM threads WHERE id = ? AND deleted_at IS NULL").get(threadId) as Row | undefined;
    return row ? threadFromRow(row) : null;
  }

  /** Live threads, newest activity first. Archived ones only when asked. */
  listThreads(opts: { projectId?: string; includeArchived?: boolean } = {}): Thread[] {
    const where = ["deleted_at IS NULL"];
    const args: string[] = [];
    if (opts.projectId !== undefined) {
      where.push("project_id = ?");
      args.push(opts.projectId);
    }
    if (!opts.includeArchived) where.push("archived_at IS NULL");
    return (this.db.prepare(`SELECT * FROM threads WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id`).all(...args) as Row[]).map(threadFromRow);
  }

  searchMessages(text: string): MessageHit[] {
    return searchMessages(this.db, text);
  }

  /** Titles the app wrote from the user's words, by chat: they go when those words have to. */
  readonly titled = new Map<string, string>();

  renameThread(threadId: string, title: string): Thread {
    const clean = title.trim();
    if (!clean) throw new AppError("bad_request", "Give the chat a name.");
    return this.updateThread(threadId, "title = ?", [clean]);
  }

  /** Archive (true) or bring back (false). Archiving does not touch runs; the run manager decides that. */
  setThreadArchived(threadId: string, archived: boolean): Thread {
    return this.updateThread(threadId, "archived_at = ?", [archived ? now() : null]);
  }

  /** Done with for now (true), which is no news in the chat, or wanted again (false), which puts it on top. */
  setThreadSettled(threadId: string, settled: boolean): Thread {
    return this.tx(() => {
      const at = now();
      const row = this.db.prepare("UPDATE threads SET settled_at = ?, updated_at = CASE WHEN ? THEN updated_at ELSE ? END WHERE id = ? AND deleted_at IS NULL RETURNING *").get(settled ? at : null, settled ? 1 : 0, at, threadId) as Row | undefined;
      if (!row) throw threadNotFound();
      const thread = threadFromRow(row);
      return { result: thread, events: [{ type: "thread.upserted", threadId: thread.id, payload: thread }] };
    });
  }

  /** Its messages stay in the database but no page shows them. Stop its run first. */
  deleteThread(threadId: string): void {
    this.tx(() => {
      const at = now();
      const row = this.db.prepare("UPDATE threads SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING *").get(at, at, threadId) as Row | undefined;
      if (!row) throw threadNotFound();
      const thread = threadFromRow(row);
      return { result: thread, events: [{ type: "thread.deleted", threadId: thread.id, payload: thread }] };
    });
  }

  /**
   * The Claude conversation behind this chat. `ready` = Claude has started it, so the next process must
   * resume it; false = the id was never used.
   */
  setClaudeSession(threadId: string, sessionId: string | null, ready: boolean): Thread {
    return this.updateThread(threadId, "claude_session_id = ?, claude_session_ready = ?", [sessionId, ready ? 1 : 0]);
  }

  /** When something was last said in it, for a chat that was brought in: the left bar puts it where it belongs. */
  setLastUsed(threadId: string, at: string): void {
    this.tx(() => {
      const row = this.db.prepare("UPDATE threads SET updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING *").get(at, threadId) as Row | undefined;
      return { result: undefined, events: row ? [{ type: "thread.upserted", threadId, payload: threadFromRow(row) }] : [] };
    });
  }

  /** The next message goes on in a copy of this session; null = no longer. */
  setCopyOf(threadId: string, sessionId: string | null): void {
    this.db.prepare("INSERT INTO claude_sessions (thread_id, copy_of) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET copy_of = excluded.copy_of").run(threadId, sessionId);
  }
  copyOf(threadId: string): string | null {
    const row = this.db.prepare("SELECT copy_of AS id FROM claude_sessions WHERE thread_id = ?").get(threadId) as { id: string | null } | undefined;
    return row?.id ?? null;
  }

  /** Where the chat works. Only what is given changes. */
  setWorkspace(threadId: string, patch: { branch?: string | null; worktreePath?: string; worktreeState?: WorktreeState; baseRef?: string | null }): Thread {
    const columns = { branch: "branch", worktreePath: "worktree_path", worktreeState: "worktree_state", baseRef: "base_ref" } as const;
    const given = (Object.keys(columns) as (keyof typeof columns)[]).filter((k) => patch[k] !== undefined);
    return this.updateThread(threadId, given.map((k) => `${columns[k]} = ?`).join(", "), given.map((k) => patch[k] ?? null));
  }

  /** Its repo is another one from now on, or none. What was said and made in it stays. */
  moveThread(threadId: string, to: Pick<Thread, "projectId" | "workspaceKind" | "branch" | "worktreePath" | "baseRef" | "mode" | "runtimeMode" | "interactionMode" | "agentType" | "agentSnapshot" | "model" | "effort">): Thread {
    this.db.prepare("UPDATE artifacts SET project_id = ? WHERE thread_id = ?").run(to.projectId, threadId);
    return this.updateThread(
      threadId,
      "project_id = ?, workspace_kind = ?, branch = ?, worktree_path = ?, worktree_state = 'none', base_ref = ?, mode = ?, runtime_mode = ?, interaction_mode = ?, agent_type = ?, agent_snapshot_json = ?, model = ?, effort = ?",
      [to.projectId, to.workspaceKind, to.branch, to.worktreePath, to.baseRef, to.mode, to.runtimeMode, to.interactionMode, to.agentType, to.agentSnapshot == null ? null : JSON.stringify(to.agentSnapshot), to.model, to.effort],
    );
  }

  private updateThread(threadId: string, set: string, args: Array<string | number | null>): Thread {
    return this.tx(() => {
      const row = this.db
        .prepare(`UPDATE threads SET ${set}, updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING *`)
        .get(...args, now(), threadId) as Row | undefined;
      if (!row) throw threadNotFound();
      const thread = threadFromRow(row);
      return { result: thread, events: [{ type: "thread.upserted", threadId: thread.id, payload: thread }] };
    });
  }

  // ---------- runs + items ----------

  /**
   * Receipt check → new run (ordinal = next_run_ordinal) + user item at ordinal * 1e6 + receipt,
   * all in one transaction. Called only by the run manager, under its thread lock.
   */
  sendMessage(input: SendMessageInput): SendMessageResult {
    const attachments = input.attachments ?? [];
    const comments = input.comments ?? [];
    if (!input.text.trim() && attachments.length === 0 && comments.length === 0) {
      throw new AppError("bad_request", "Type a message before sending.");
    }
    return this.tx(() => {
      const prior = this.db.prepare("SELECT * FROM command_receipts WHERE command_id = ?").get(input.commandId) as Row | undefined;
      if (prior) return { result: this.replaySend(prior, input), events: [] };

      const thread = this.getThread(input.threadId);
      if (!thread) throw threadNotFound();
      const at = now();
      const ordinal = (this.db.prepare("SELECT next_run_ordinal AS n FROM threads WHERE id = ?").get(thread.id) as { n: number }).n;
      const queuePosition =
        input.status === "queued"
          ? (this.db
              .prepare("SELECT COALESCE(MAX(queue_position), 0) + 1 AS p FROM runs WHERE thread_id = ? AND status = 'queued'")
              .get(thread.id) as { p: number }).p
          : null;
      const runId = randomUUID();
      const itemId = randomUUID();

      let runRow: Row;
      try {
        runRow = this.db
          .prepare(
            `INSERT INTO runs (id, thread_id, ordinal, user_item_id, source, status, model, queue_position,
               requested_at, continuation_of_run_id, mode)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
          )
          .get(runId, thread.id, ordinal, itemId, input.source ?? "user", input.status, thread.model, queuePosition, at, input.continuationOfRunId ?? null, thread.mode) as Row;
      } catch (err) {
        if (isOneActiveViolation(err)) {
          throw new AppError("busy", "This chat is still answering. Wait until it is done or stop it, then send again.");
        }
        throw err;
      }
      const itemRow = this.db
        .prepare(
          `INSERT INTO items (id, thread_id, run_id, position, type, status, text, payload_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'user_message', 'completed', ?, ?, ?, ?) RETURNING *`,
        )
        .get(itemId, thread.id, runId, ordinal * POSITION_STRIDE, input.text, JSON.stringify({ text: input.text, attachments, ...(comments.length === 0 ? {} : { comments }), ...(input.plan === undefined ? {} : { plan: input.plan }), ...(input.later === undefined ? {} : { later: input.later }) }), at, at) as Row;
      const threadRow = this.db
        .prepare(
          `UPDATE threads SET next_run_ordinal = next_run_ordinal + 1, updated_at = ?, settled_at = NULL,
             badge = CASE WHEN badge = 'question' AND ? = 'starting' THEN ${RESTS} ELSE badge END,
             run_state = CASE WHEN ? = 'starting' THEN 'running' WHEN run_state IN ('running', 'waiting') THEN run_state ELSE 'queued' END
           WHERE id = ? RETURNING *`,
        )
        .get(at, input.status, input.status, thread.id) as Row;
      this.db
        .prepare(
          `INSERT INTO command_receipts (command_id, thread_id, type, status, result_json, created_at)
           VALUES (?, ?, ?, 'accepted', ?, ?)`,
        )
        .run(input.commandId, thread.id, SEND_COMMAND, JSON.stringify({ runId, userItemId: itemId }), at);

      const moved = input.status === "starting" ? this.beforeWaiting(thread.id, runId) : [];
      const run = moved.length > 0 ? this.getRun(runId)! : runFromRow(runRow);
      const userItem = moved.length > 0 ? this.getItem(itemId)! : itemFromRow(itemRow);
      const updated = threadFromRow(threadRow);
      return {
        result: { run, userItem, duplicate: false },
        events: [
          ...moved,
          { type: "run.upserted", threadId: thread.id, payload: run },
          { type: "item.upserted", threadId: thread.id, payload: userItem },
          { type: "thread.upserted", threadId: thread.id, payload: updated },
        ],
      };
    }, input.commandId);
  }

  /** A message that goes into the answer which is going on: it stands in the middle of it. */
  joinRun(input: Omit<SendMessageInput, "status">, runId: string, nativeId: string): Item {
    const { commandId, threadId, text, attachments = [], comments = [] } = input;
    return this.tx(() => {
      const run = this.getRun(runId);
      if (!run || run.threadId !== threadId) throw threadNotFound();
      const [id, at] = [randomUUID(), now()];
      const { p } = this.db.prepare("SELECT MAX(position) + 1 AS p FROM items WHERE run_id = ?").get(runId) as { p: number };
      const item = itemFromRow(
        this.db
          .prepare("INSERT INTO items (id, thread_id, run_id, position, type, status, native_id, text, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'user_message', 'completed', ?, ?, ?, ?, ?) RETURNING *")
          .get(id, threadId, runId, p, nativeId, text, JSON.stringify({ text, attachments, ...(comments.length === 0 ? {} : { comments }) }), at, at) as Row,
      );
      this.db.prepare("INSERT INTO command_receipts (command_id, thread_id, type, status, result_json, created_at) VALUES (?, ?, ?, 'accepted', ?, ?)").run(commandId, threadId, SEND_COMMAND, JSON.stringify({ runId, userItemId: id }), at);
      return { result: item, events: [{ type: "item.upserted", threadId, payload: item }] };
    }, commandId);
  }

  /** The same for one that waited: it moves there, and its own answer is never given. */
  joinQueued(queuedId: string, runId: string, nativeId: string): void {
    this.tx(() => {
      const at = now();
      const run = runFromRow(this.db.prepare("UPDATE runs SET status = 'cancelled', queue_position = NULL, queue_held = 0, completed_at = ? WHERE id = ? RETURNING *").get(at, queuedId) as Row);
      const { p } = this.db.prepare("SELECT MAX(position) + 1 AS p FROM items WHERE run_id = ?").get(runId) as { p: number };
      const item = itemFromRow(this.db.prepare("UPDATE items SET run_id = ?, position = ?, native_id = ?, created_at = ?, updated_at = ? WHERE id = ? RETURNING *").get(runId, p, nativeId, at, at, run.userItemId) as Row);
      this.db.prepare("UPDATE command_receipts SET result_json = ? WHERE thread_id = ? AND json_extract(result_json, '$.runId') = ?").run(JSON.stringify({ runId, userItemId: item.id }), run.threadId, queuedId);
      return { result: undefined, events: [{ type: "item.upserted", threadId: run.threadId, payload: item }, { type: "run.upserted", threadId: run.threadId, payload: run }] };
    });
  }

  /** The chat reads in the order Claude got the messages: one that starts now stands before those that still wait. */
  private beforeWaiting(threadId: string, runId: string): NewChatEvent[] {
    const rows = this.db.prepare("SELECT id, ordinal FROM runs WHERE thread_id = ? AND (status = 'queued' OR id = ?) ORDER BY ordinal").all(threadId, runId) as { id: string; ordinal: number }[];
    const at = rows.findIndex((r) => r.id === runId);
    if (at < 1) return [];
    const order = [rows[at]!, ...rows.slice(0, at)];
    // Below zero first: two may never have the same number.
    order.forEach(({ id, ordinal }, i) => {
      const next = rows[i]!.ordinal;
      this.db.prepare("UPDATE items SET position = -(position + ?) WHERE run_id = ?").run((next - ordinal) * POSITION_STRIDE, id);
      this.db.prepare("UPDATE runs SET ordinal = ? WHERE id = ?").run(-next, id);
    });
    return order.flatMap(({ id }): NewChatEvent[] => {
      const items = this.db.prepare("UPDATE items SET position = -position WHERE run_id = ? RETURNING *").all(id) as Row[];
      const run = this.db.prepare("UPDATE runs SET ordinal = -ordinal WHERE id = ? RETURNING *").get(id) as Row;
      return [{ type: "run.upserted", threadId, payload: runFromRow(run) }, ...items.map((i): NewChatEvent => ({ type: "item.upserted", threadId, payload: itemFromRow(i) }))];
    });
  }

  private replaySend(receipt: Row, input: SendMessageInput): SendMessageResult {
    if (receipt.type !== SEND_COMMAND || receipt.thread_id !== input.threadId) {
      throw new AppError("conflict", "This message was already used for something else. Reload the page and send it again.");
    }
    const { runId, userItemId } = JSON.parse(String(receipt.result_json)) as { runId: string; userItemId: string };
    const run = this.getRun(runId);
    const userItem = this.getItem(userItemId);
    if (!run || !userItem) throw threadNotFound();
    return { run, userItem, duplicate: true };
  }

  /** The chat a message with this id went to. */
  threadOfCommand(commandId: string): string | null {
    const row = this.db.prepare("SELECT thread_id FROM command_receipts WHERE command_id = ?").get(commandId) as { thread_id: string | null } | undefined;
    return row?.thread_id ?? null;
  }

  runsOf(threadId: string): Run[] {
    return (this.db.prepare("SELECT * FROM runs WHERE thread_id = ? ORDER BY ordinal").all(threadId) as Row[]).map(runFromRow);
  }

  getRun(runId: string): Run | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as Row | undefined;
    return row ? runFromRow(row) : null;
  }

  /** The answer that is being written. */
  runNow(threadId: string): Run | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE thread_id = ? AND status IN ('starting', 'running', 'waiting') ORDER BY ordinal DESC LIMIT 1").get(threadId) as Row | undefined;
    return row ? runFromRow(row) : null;
  }

  /** The answer before this one that Claude gave in the same conversation of its own. One that was taken out (`flagged.ts`) is not in it any more. */
  lastAnswerIn(sessionId: string, { threadId, ordinal }: Pick<Run, "threadId" | "ordinal">): Run | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE thread_id = ? AND claude_session_id = ? AND ordinal < ? AND started_at IS NOT NULL AND source <> 'terminal' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.id = runs.user_item_id AND i.type = 'notice') ORDER BY ordinal DESC LIMIT 1").get(threadId, sessionId, ordinal) as Row | undefined;
    return row ? runFromRow(row) : null;
  }

  /**
   * Move a run to another status, with the chat's `run_state` in the same transaction. An ended run
   * stays as it ended: a late write (a Stop that was faster) changes nothing and returns the stored run.
   */
  setRunStatus(runId: string, status: RunStatus, patch: RunPatch = {}): Run {
    return this.tx(() => {
      const current = this.getRun(runId);
      if (!current) throw threadNotFound();
      if (isEnded(current.status)) return { result: current, events: [] };
      const moved = current.status === "queued" && status === "starting" ? this.beforeWaiting(current.threadId, runId) : [];
      const at = now();
      const errorClass = patch.errorClass ?? null;
      const sessionId = patch.claudeSessionId ?? current.claudeSessionId;
      const total = patch.totalCostUsd ?? null;
      const before = total === null || sessionId === null ? null : (this.db.prepare("SELECT reported_cost_usd AS usd FROM runs WHERE claude_session_id = ? AND reported_cost_usd IS NOT NULL AND id <> ? ORDER BY ordinal DESC LIMIT 1").get(sessionId, runId) as { usd: number } | undefined);
      // A total below the one before: Claude began counting again.
      const cost = total === null ? null : total - (before && before.usd <= total ? before.usd : 0);
      const usage = patch.totalUsage === undefined ? null : usageOf(patch.totalUsage, sessionId === null ? [] : this.countedBefore(sessionId, runId));
      const run = runFromRow(
        this.db
          .prepare(
            `UPDATE runs SET status = ?, queue_position = ?, started_at = ?, completed_at = ?, claude_session_id = ?,
               error_class = ?, error_text = ?, usage_limit_reset_at = ?, reported_cost_usd = ?, cost_usd = ?, usage_json = COALESCE(?, usage_json),
               mode = CASE WHEN ? = 'starting' THEN (SELECT mode FROM threads WHERE id = runs.thread_id) WHEN ? THEN ? ELSE mode END,
               model = CASE WHEN ? = 'starting' THEN (SELECT model FROM threads WHERE id = runs.thread_id) ELSE COALESCE(?, model) END
             WHERE id = ? RETURNING *`,
          )
          .get(
            status,
            // Back in line: Claude never got it, so it goes before all others.
            status === "queued" ? (current.queuePosition ?? 0) : null,
            current.startedAt ?? (status === "running" ? at : null),
            isEnded(status) ? at : null,
            sessionId,
            errorClass,
            patch.errorText ?? null,
            patch.usageLimitResetAt ?? null,
            total,
            cost,
            usage === null ? null : JSON.stringify(usage),
            status,
            // Null is said too: without a repo Auto and Debug have not begun yet.
            patch.mode === undefined ? 0 : 1,
            patch.mode ?? null,
            status,
            patch.model ?? null,
            runId,
          ) as Row,
      );
      const events: NewChatEvent[] = [...moved, { type: "run.upserted", threadId: run.threadId, payload: run }];
      const inLine = isEnded(status) && this.db.prepare("SELECT 1 FROM runs WHERE thread_id = ? AND status = 'queued' AND queue_held = 0 LIMIT 1").get(run.threadId) !== undefined;
      const stateBefore = (this.db.prepare("SELECT run_state FROM threads WHERE id = ?").get(run.threadId) as { run_state: string }).run_state;
      // A waiting message that is dropped says nothing about the answer before it.
      if (current.status === "queued" && isEnded(status) && (inLine || stateBefore !== "queued")) return { result: run, events };
      const state = inLine || status === "queued" ? "queued" : threadRunState(status, errorClass);
      const threadRow = this.db
        .prepare(`UPDATE threads SET run_state = ?, badge = CASE WHEN badge = 'question' AND ? <> 'waiting' THEN ${RESTS} ELSE badge END, waits_json = CASE WHEN ? IN ('running', 'waiting') THEN waits_json END, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND run_state <> ? RETURNING *`)
        .get(state, state, state, at, run.threadId, state) as Row | undefined;
      if (threadRow) events.push({ type: "thread.upserted", threadId: run.threadId, payload: threadFromRow(threadRow) });
      return { result: run, events };
    });
  }

  /** Where the counters of a Claude session stood after the answer before. */
  private countedBefore(sessionId: string, runId: string): ModelTokens[] {
    const row = this.db.prepare("SELECT usage_json FROM runs WHERE claude_session_id = ? AND usage_json IS NOT NULL AND id <> ? ORDER BY ordinal DESC LIMIT 1").get(sessionId, runId) as { usage_json: string } | undefined;
    return row ? ((JSON.parse(row.usage_json) as Run["usage"])?.reported ?? []) : [];
  }

  /** One that failed before Claude got it goes in line again, in front. False = it is not such a one any more. */
  tryAgain(runId: string): boolean {
    return this.tx<boolean>(() => {
      const row = this.db.prepare("UPDATE runs SET status = 'queued', queue_position = 0, queue_held = 0, completed_at = NULL, stop_requested_at = NULL, error_class = NULL, error_text = NULL WHERE id = ? AND status = 'failed' AND error_class = 'startup' RETURNING *").get(runId) as Row | undefined;
      if (!row) return { result: false, events: [] };
      const run = runFromRow(row);
      return { result: true, events: [{ type: "run.upserted", threadId: run.threadId, payload: run }, ...this.lineState(run.threadId, now())] };
    });
  }

  /** The user's changes to a message that waits. `text`: null = it is taken out. False = it is not waiting any more. */
  changeQueued(threadId: string, runId: string, change: { text: string | null } | { first: true }): boolean {
    return this.tx<boolean>(() => {
      const found = this.getRun(runId);
      if (!found || found.threadId !== threadId || found.status !== "queued") return { result: false, events: [] };
      const at = now();
      const events: NewChatEvent[] = [];
      if ("first" in change) {
        const { p } = this.db.prepare("SELECT MIN(queue_position) - 1 AS p FROM runs WHERE thread_id = ? AND status = 'queued'").get(threadId) as { p: number };
        const run = runFromRow(this.db.prepare("UPDATE runs SET queue_position = ?, queue_held = 0 WHERE id = ? RETURNING *").get(p, runId) as Row);
        events.push({ type: "run.upserted", threadId, payload: run });
      } else if (change.text === null) {
        const run = runFromRow(this.db.prepare("UPDATE runs SET status = 'cancelled', queue_position = NULL, completed_at = ? WHERE id = ? RETURNING *").get(at, runId) as Row);
        const item = itemFromRow(this.db.prepare("UPDATE items SET status = 'cancelled', updated_at = ? WHERE id = ? RETURNING *").get(at, found.userItemId) as Row);
        events.push({ type: "run.upserted", threadId, payload: run }, { type: "item.upserted", threadId, payload: item });
      } else {
        const item = itemFromRow(this.db.prepare("UPDATE items SET text = ?, payload_json = json_set(payload_json, '$.text', ?), updated_at = ? WHERE id = ? RETURNING *").get(change.text, change.text, at, found.userItemId) as Row);
        events.push({ type: "item.upserted", threadId, payload: item });
      }
      events.push(...this.lineState(threadId, at));
      return { result: true, events };
    });
  }

  /** Stop: what waits stays, but only goes on when the user says so. */
  holdQueued(threadId: string): void {
    this.tx(() => {
      const rows = this.db.prepare("UPDATE runs SET queue_held = 1 WHERE thread_id = ? AND status = 'queued' AND queue_held = 0 RETURNING *").all(threadId) as Row[];
      return { result: undefined, events: [...rows.map((r): NewChatEvent => ({ type: "run.upserted", threadId, payload: runFromRow(r) })), ...this.lineState(threadId, now())] };
    });
  }

  /** The user pressed Stop on it, or doesn't want it to go on by itself. */
  setStopRequested(runId: string): void {
    this.patchRun(runId, "stop_requested_at = COALESCE(stop_requested_at, ?)", [now()]);
  }

  /** The user wants it to go on after the limit. What Stop held back waits for that too. */
  setGoesOn(threadId: string, runId: string): void {
    this.patchRun(runId, "goes_on = 1, stop_requested_at = NULL", []);
    this.tx(() => {
      const rows = this.db.prepare("UPDATE runs SET queue_held = 0 WHERE thread_id = ? AND status = 'queued' AND queue_held = 1 RETURNING *").all(threadId) as Row[];
      return { result: undefined, events: [...rows.map((r): NewChatEvent => ({ type: "run.upserted", threadId, payload: runFromRow(r) })), ...this.lineState(threadId, now())] };
    });
  }

  /** When it goes on after a limit. Null = not by itself. Only for the one that waits for that. */
  setLimitReset(runId: string, at: string | null): void {
    const run = this.getRun(runId);
    if (run?.status === "failed" && run.errorClass === "usage_limit" && run.usageLimitResetAt !== at) this.patchRun(runId, "usage_limit_reset_at = ?", [at]);
  }

  /** The chat uses another account, so the end of this limit says nothing any more. */
  forgetLimit(threadId: string): void {
    const last = this.db.prepare("SELECT id FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(threadId) as { id: string } | undefined;
    if (last) this.setLimitReset(last.id, null);
  }

  /** Its changes were taken back (`at` null = put there again). */
  setUndone(runId: string, undone: boolean): Run {
    return this.patchRun(runId, "undone_at = ?", [undone ? now() : null]);
  }

  private patchRun(runId: string, set: string, args: Array<string | null>): Run {
    return this.tx(() => {
      const row = this.db.prepare(`UPDATE runs SET ${set} WHERE id = ? RETURNING *`).get(...args, runId) as Row | undefined;
      if (!row) throw threadNotFound();
      const run = runFromRow(row);
      return { result: run, events: [{ type: "run.upserted", threadId: run.threadId, payload: run }] };
    });
  }

  /** The chat's state in the list after its line changed; an answer in progress keeps its own. */
  private lineState(threadId: string, at: string): NewChatEvent[] {
    const active = this.db.prepare("SELECT 1 FROM runs WHERE thread_id = ? AND status IN ('starting', 'running', 'waiting') LIMIT 1").get(threadId);
    if (active) return [];
    const inLine = this.db.prepare("SELECT 1 FROM runs WHERE thread_id = ? AND status = 'queued' AND queue_held = 0 LIMIT 1").get(threadId);
    const last = this.db.prepare("SELECT status, error_class FROM runs WHERE thread_id = ? AND status NOT IN ('queued', 'cancelled') ORDER BY ordinal DESC LIMIT 1").get(threadId) as { status: RunStatus; error_class: RunErrorClass | null } | undefined;
    const state = inLine ? "queued" : last ? threadRunState(last.status, last.error_class) : "idle";
    const row = this.db.prepare("UPDATE threads SET run_state = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND run_state <> ? RETURNING *").get(state, at, threadId, state) as Row | undefined;
    return row ? [{ type: "thread.upserted", threadId, payload: threadFromRow(row) }] : [];
  }

  /** How the files were before or after an answer. */
  addCheckpoint(input: { threadId: string; runId: string; kind: Checkpoint["kind"]; gitRef: string; commitSha: string; files: CheckpointFile[] }): Checkpoint {
    return this.tx(() => {
      const row = this.db
        .prepare("INSERT INTO checkpoints (id, thread_id, run_id, kind, git_ref, commit_sha, status, files_json, captured_at) VALUES (?, ?, ?, ?, ?, ?, 'ready', ?, ?) RETURNING *")
        .get(randomUUID(), input.threadId, input.runId, input.kind, input.gitRef, input.commitSha, JSON.stringify(input.files), now()) as Row;
      this.db.prepare(`UPDATE runs SET ${input.kind === "before" ? "checkpoint_before" : "checkpoint_after"} = ? WHERE id = ?`).run(input.commitSha, input.runId);
      const checkpoint = checkpointFromRow(row);
      return { result: checkpoint, events: [{ type: "checkpoint.upserted", threadId: input.threadId, payload: checkpoint }] };
    });
  }

  /** How a chat works from its next message on. */
  setWay(threadId: string, way: Pick<Thread, "mode" | "runtimeMode" | "interactionMode" | "agentType" | "agentSnapshot" | "model" | "effort">): Thread {
    return this.tx(() => {
      const row = this.db
        .prepare("UPDATE threads SET mode = ?, runtime_mode = ?, interaction_mode = ?, agent_type = ?, agent_snapshot_json = ?, model = ?, effort = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING *")
        .get(way.mode, way.runtimeMode, way.interactionMode, way.agentType, way.agentSnapshot == null ? null : JSON.stringify(way.agentSnapshot), way.model, way.effort, now(), threadId) as Row | undefined;
      if (!row) throw threadNotFound();
      const thread = threadFromRow(row);
      return { result: thread, events: [{ type: "thread.upserted", threadId, payload: thread }] };
    });
  }

  /**
   * The latest conversation this program had of its own in the chat, before this answer: it goes back to it after another
   * program answered. Only one where all answers are of that program (a copy of the chat shares one id), that got going, and
   * that the program did not lose.
   */
  sessionOfProgram(threadId: string, program: ProviderId, ordinal: number): string | null {
    const rows = this.db.prepare("SELECT claude_session_id AS id, model, status, error_class AS error, started_at AS started FROM runs WHERE thread_id = ? AND ordinal < ? AND claude_session_id IS NOT NULL ORDER BY ordinal DESC").all(threadId, ordinal) as { id: string; model: string | null; status: RunStatus; error: RunErrorClass | null; started: string | null }[];
    const broken = new Set(rows.filter((r) => r.error === "conversation_not_found" || providerOf(r.model ?? "") !== program).map((r) => r.id));
    return rows.find((r) => !broken.has(r.id) && r.started !== null && (r.status === "completed" || r.status === "interrupted"))?.id ?? null;
  }

  /** Which program a session belongs to: that of the last answer in it. */
  programOf(sessionId: string): ProviderId {
    const row = this.db.prepare("SELECT model FROM runs WHERE claude_session_id = ? ORDER BY ordinal DESC LIMIT 1").get(sessionId) as { model: string | null } | undefined;
    return providerOf(row?.model ?? "");
  }

  /** Which model answers from the next message on. */
  setModel(threadId: string, model: string, effort: string | null): Thread {
    return this.updateThread(threadId, "model = ?, effort = ?", [model, effort]);
  }

  /** Those a limit stopped, the oldest first. */
  limitedChats(): { id: string; model: string }[] {
    return (this.db.prepare("SELECT id, model FROM threads WHERE run_state = 'limited' AND deleted_at IS NULL AND archived_at IS NULL ORDER BY updated_at").all() as { id: string; model: string }[]).map((t) => ({ ...t }));
  }
  setAccount(threadId: string, account: string | null): Thread {
    return this.updateThread(threadId, "account = ?", [account]);
  }

  /** What the left bar says about a chat that is not working. Null = what else is open in it. */
  setBadge(threadId: string, badge: Thread["badge"]): void {
    const thread = this.getThread(threadId);
    const next = badge ?? (this.db.prepare(`SELECT ${RESTS} AS badge FROM threads WHERE id = ?`).get(threadId) as { badge: Thread["badge"] } | undefined)?.badge ?? null;
    if (thread && thread.badge !== next) this.updateThread(threadId, "badge = ?", [next]);
  }

  /** For whom its main agent only waits now; [] = for nobody. It says nothing about when the chat was used last. */
  setWaits(threadId: string, names: readonly string[]): void {
    const next = names.length === 0 ? null : JSON.stringify(names);
    this.tx(() => {
      const row = this.db.prepare("UPDATE threads SET waits_json = ? WHERE id = ? AND deleted_at IS NULL AND waits_json IS NOT ? RETURNING *").get(next, threadId, next) as Row | undefined;
      return { result: undefined, events: row ? [{ type: "thread.upserted", threadId, payload: threadFromRow(row) }] : [] };
    });
  }

  /** What is settled in a chat, and the plans: questions to the user and the calls of these tools, in order. */
  notedItems(threadId: string, tools: readonly string[]): Item[] {
    return (this.db.prepare(`SELECT * FROM items WHERE thread_id = ? AND type = 'user_input_request' UNION ALL SELECT * FROM items INDEXED BY items_tool WHERE thread_id = ? AND type = 'tool_call' AND json_extract(payload_json, '$.tool') IN (${tools.map(() => "?").join(", ")}) ORDER BY position`).all(threadId, threadId, ...tools) as Row[]).map(itemFromRow);
  }

  /** Who wrote its first message here. */
  startedBy(threadId: string): Run["source"] | null {
    const row = this.db.prepare("SELECT source FROM runs WHERE thread_id = ? AND source <> 'terminal' ORDER BY ordinal LIMIT 1").get(threadId) as { source: Run["source"] } | undefined;
    return row?.source ?? null;
  }

  /** The list of folders of a chat, besides its own (`workspace/folders.ts`). Each is a thread; in older chats some have an agent of their own. */
  partsOf(threadId: string): string[] {
    return (this.db.prepare("SELECT id FROM threads WHERE part_of = ? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY created_at, rowid").all(threadId) as { id: string }[]).map((r) => r.id);
  }
  /** Whose agent works there: a folder on a list has none of its own. */
  agentOf(threadId: string): string {
    return (this.startedBy(threadId) === null && this.getThread(threadId)?.partOf) || threadId;
  }
  /** Where its agents work: its own folder first, then those on its list. */
  foldersOf(threadId: string): string[] {
    return [threadId, ...this.partsOf(threadId)].flatMap((id) => this.getThread(id)?.worktreePath ?? []);
  }

  /** These and the main folders of their repos. */
  allFoldersOf(threadId: string): string[] {
    const main = [threadId, ...this.partsOf(threadId)].flatMap((id) => this.getProject(this.getThread(id)?.projectId ?? "")?.rootPath ?? []);
    return [...new Set([...this.foldersOf(threadId), ...main])];
  }

  latestOfType(threadId: string, type: Item["type"]): Item | null {
    const row = this.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = ? ORDER BY position DESC LIMIT 1").get(threadId, type) as Row | undefined;
    return row ? itemFromRow(row) : null;
  }

  allOfType(threadId: string, type: Item["type"]): Item[] {
    return (this.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = ? ORDER BY position").all(threadId, type) as Row[]).map(itemFromRow);
  }

  /** Background bash commands that say they are still running, across every chat that is not archived or deleted. For the panel that shows them and lets the user stop them. */
  runningBackgroundCommands(): { item: Item; threadId: string; threadTitle: string }[] {
    const rows = this.db.prepare("SELECT i.*, t.id AS t_id, t.title AS t_title FROM items i JOIN threads t ON t.id = i.thread_id WHERE i.type = 'command' AND i.status = 'running' AND t.deleted_at IS NULL AND t.archived_at IS NULL ORDER BY i.created_at").all() as (Row & { t_id: string; t_title: string })[];
    const out: { item: Item; threadId: string; threadTitle: string }[] = [];
    for (const row of rows) {
      const item = itemFromRow(row);
      if ((item.payload as { input?: { run_in_background?: unknown } } | null)?.input?.run_in_background !== true) continue;
      out.push({ item, threadId: row.t_id, threadTitle: row.t_title });
    }
    return out;
  }

  getItem(itemId: string): Item | null {
    const row = this.db.prepare("SELECT * FROM items WHERE id = ?").get(itemId) as Row | undefined;
    return row ? itemFromRow(row) : null;
  }

  /** Items of a run that never got an end. */
  unfinishedItems(runId: string): Item[] {
    return (this.db.prepare("SELECT * FROM items WHERE run_id = ? AND status IN ('pending', 'running') ORDER BY position").all(runId) as Row[]).map(itemFromRow);
  }

  /**
   * Insert a timeline item at the end of its run (max position in the run + 1), or update an existing
   * one in place. An update that changes nothing writes nothing and emits nothing.
   */
  upsertItem(input: ItemInput): Item {
    return this.tx(() => {
      const run = this.db
        .prepare("SELECT r.ordinal FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = ? AND r.thread_id = ? AND t.deleted_at IS NULL")
        .get(input.runId, input.threadId) as { ordinal: number } | undefined;
      if (!run) throw threadNotFound();
      const at = now();
      const existing = input.id
        ? (this.db.prepare("SELECT * FROM items WHERE id = ?").get(input.id) as Row | undefined)
        : undefined;
      // Omitted (undefined) keeps the stored value on update; only an explicit null clears it.
      const keep = (v: string | null | undefined, column: string) =>
        v !== undefined ? v : existing ? ((existing[column] as string | null) ?? null) : null;
      const fields = {
        type: input.type,
        status: input.status,
        native_id: keep(input.nativeId, "native_id"),
        parent_item_id: keep(input.parentItemId, "parent_item_id"),
        text: keep(input.text, "text"),
        payload_json: JSON.stringify(input.payload ?? null),
      };
      let row: Row;
      if (existing) {
        if (existing.thread_id !== input.threadId || existing.run_id !== input.runId) {
          throw new Error(`item ${input.id} belongs to another thread or run`);
        }
        const same = (Object.keys(fields) as Array<keyof typeof fields>).every((k) => (existing[k] ?? null) === fields[k]);
        if (same) return { result: itemFromRow(existing), events: [] };
        row = this.db
          .prepare(
            `UPDATE items SET type = ?, status = ?, native_id = ?, parent_item_id = ?, text = ?, payload_json = ?, updated_at = ?
             WHERE id = ? RETURNING *`,
          )
          .get(fields.type, fields.status, fields.native_id, fields.parent_item_id, fields.text, fields.payload_json, at, input.id!) as Row;
      } else {
        const base = run.ordinal * POSITION_STRIDE;
        const { p } = this.db
          .prepare("SELECT COALESCE(MAX(position), ?) + 1 AS p FROM items WHERE run_id = ?")
          .get(base, input.runId) as { p: number };
        if (p >= base + POSITION_STRIDE) throw new Error(`run ${input.runId} is out of item positions`);
        row = this.db
          .prepare(
            `INSERT INTO items (id, thread_id, run_id, position, type, status, native_id, parent_item_id, text, payload_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
          )
          .get(input.id ?? randomUUID(), input.threadId, input.runId, p, fields.type, fields.status, fields.native_id, fields.parent_item_id, fields.text, fields.payload_json, at, at) as Row;
      }
      const item = itemFromRow(row);
      return { result: item, events: [{ type: "item.upserted", threadId: item.threadId, payload: item }] };
    });
  }

  // ---------- reads: snapshot + history ----------

  /**
   * Everything a client needs to draw a chat, or null if it is gone. With `window` (default) only the
   * last 10 user turns / 1 MiB of items, plus a cursor for older ones. `window: false` = all of it.
   */
  getSnapshot(threadId: string, opts: { window?: boolean } = {}): ThreadSnapshot | null {
    const thread = this.getThread(threadId);
    if (!thread) return null;
    const checkpoints = (this.db.prepare("SELECT * FROM checkpoints WHERE thread_id = ? ORDER BY captured_at, id").all(threadId) as Row[]).map(checkpointFromRow);
    if (opts.window === false) {
      const items = (this.db.prepare("SELECT * FROM items WHERE thread_id = ? ORDER BY position").all(threadId) as Row[]).map(itemFromRow);
      const runs = this.runsOf(threadId);
      const more = items.length > 0 && this.hasUnread(threadId);
      return { thread, runs, items, checkpoints, hasMoreHistory: more, historyCursor: more ? encodeHistoryCursor(items[0]!.position) : null };
    }
    const page = this.pageBefore(threadId, null);
    return { thread, runs: page.runs, items: page.items, checkpoints, hasMoreHistory: page.hasMoreHistory, historyCursor: page.historyCursor };
  }

  /**
   * What an open chat starts with. Of a long one only the newest messages, and whatever is not finished, wherever it stands:
   * a question may wait there and its text may still grow. The steps of helpers are left out, as they can be hundreds in a row
   * with nothing to see. `rest` = the cursor leads through all steps, also those that are here already.
   */
  openSnapshot(threadId: string): Omit<OpenThreadSnapshot, "streaming"> | null {
    const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM items WHERE thread_id = ?").get(threadId) as { n: number };
    const whole = this.getThread(threadId);
    if (!whole) return null;
    const thread = forPage(whole);
    if (n <= OPEN_WHOLE) return { ...this.getSnapshot(threadId, { window: false })!, thread, rest: false, from: 0, agents: [] };
    const items = (this.db
      .prepare(
        `SELECT * FROM items WHERE id IN (
           SELECT id FROM (SELECT id FROM items WHERE thread_id = ? AND parent_item_id IS NULL ORDER BY position DESC LIMIT ${OPEN_FIRST})
           UNION SELECT id FROM items WHERE thread_id = ? AND status IN ('pending', 'running')
         ) ORDER BY position`,
      )
      .all(threadId, threadId) as Row[]).map(itemFromRow);
    const runs = this.runsOf(threadId);
    const checkpoints = (this.db.prepare("SELECT * FROM checkpoints WHERE thread_id = ? ORDER BY captured_at, id").all(threadId) as Row[]).map(checkpointFromRow);
    const { top } = this.db.prepare("SELECT MAX(position) AS top FROM items WHERE thread_id = ?").get(threadId) as { top: number };
    const newest = items.filter((i) => i.parentItemId === null).slice(-OPEN_FIRST)[0]?.position ?? 0;
    // One that waits for the user is shown, and so is all that came after it.
    const waits = items.find((i) => i.status === "pending" && i.parentItemId === null)?.position ?? newest;
    const here = new Set(items.map((i) => i.id));
    const agents = (this.db.prepare("SELECT * FROM items WHERE thread_id = ? AND type = 'subagent' ORDER BY position").all(threadId) as Row[])
      .filter((r) => !here.has(String(r.id)))
      .map(itemFromRow)
      .map((i) => ({ ...i, text: null, payload: { ...(i.payload as HelperPayload), prompt: "", result: null, tokens: [] } }));
    return { thread, runs, items, checkpoints, hasMoreHistory: true, historyCursor: encodeHistoryCursor(top + 1), rest: true, from: Math.min(newest, waits), agents };
  }

  /** The next part of what `openSnapshot` left out. */
  restBefore(threadId: string, cursor: string): HistoryPage {
    const before = decodeHistoryCursor(cursor);
    if (!this.getThread(threadId)) throw threadNotFound();
    const items = (this.db.prepare("SELECT * FROM items WHERE thread_id = ? AND position < ? ORDER BY position DESC LIMIT ?").all(threadId, before, REST_STEPS) as Row[]).map(itemFromRow).reverse();
    if (items.length === 0) return { items, runs: [], hasMoreHistory: false, historyCursor: null, rest: false };
    const oldest = items[0]!.position;
    const rest = this.hasBelow(threadId, oldest);
    const more = rest || this.hasUnread(threadId);
    const runs = (this.db
      .prepare("SELECT * FROM runs WHERE thread_id = ? AND ordinal BETWEEN ? AND ? ORDER BY ordinal")
      .all(threadId, Math.floor(oldest / POSITION_STRIDE), Math.floor(items.at(-1)!.position / POSITION_STRIDE)) as Row[]).map(runFromRow);
    return { items, runs, hasMoreHistory: more, historyCursor: more ? encodeHistoryCursor(oldest) : null, rest };
  }

  private hasBelow(threadId: string, position: number): boolean {
    return this.db.prepare("SELECT 1 FROM items WHERE thread_id = ? AND position < ? LIMIT 1").get(threadId, position) !== undefined;
  }

  /** The page of items just before `cursor` (from a snapshot or an earlier page). */
  getOlderItems(threadId: string, cursor: string): HistoryPage {
    const before = decodeHistoryCursor(cursor);
    if (!this.getThread(threadId)) throw threadNotFound();
    return this.pageBefore(threadId, before);
  }

  /** Claude's own file has older messages than we have. */
  private hasUnread(threadId: string): boolean {
    return this.db.prepare("SELECT 1 FROM claude_sessions WHERE thread_id = ? AND older_json IS NOT NULL").get(threadId) !== undefined;
  }

  /** Newest items below `before` (null = the end): up to 10 user turns and 1 MiB, at least one item. */
  private pageBefore(threadId: string, before: number | null): HistoryPage {
    const below = before ?? Number.MAX_SAFE_INTEGER;
    const ordinals = (this.db
      .prepare(
        `SELECT DISTINCT position / ${POSITION_STRIDE} AS ord FROM items
         WHERE thread_id = ? AND position < ? ORDER BY ord DESC LIMIT ?`,
      )
      .all(threadId, below, HISTORY_MAX_USER_TURNS) as { ord: number }[]).map((r) => r.ord);
    if (ordinals.length === 0) return { items: [], runs: [], hasMoreHistory: false, historyCursor: null, rest: false };
    const minOrd = ordinals[ordinals.length - 1]!;

    const rows = this.db
      .prepare("SELECT * FROM items WHERE thread_id = ? AND position >= ? AND position < ? ORDER BY position DESC")
      .all(threadId, minOrd * POSITION_STRIDE, below) as Row[];
    const kept: Row[] = [];
    let bytes = 0;
    for (const row of rows) {
      const size = Buffer.byteLength(String(row.payload_json)) + (row.text === null ? 0 : Buffer.byteLength(String(row.text)));
      if (kept.length > 0 && bytes + size > HISTORY_MAX_BYTES) break;
      kept.push(row);
      bytes += size;
    }
    kept.reverse();
    const oldest = Number(kept[0]!.position);
    const newestOrd = Math.floor(Number(kept[kept.length - 1]!.position) / POSITION_STRIDE);
    const oldestOrd = Math.floor(oldest / POSITION_STRIDE);
    const rest = this.hasBelow(threadId, oldest);
    const hasMore = rest || this.hasUnread(threadId);
    // The opening page also carries every newer run (queued ones included); older pages only their own.
    const runs = (this.db
      .prepare(`SELECT * FROM runs WHERE thread_id = ? AND ordinal >= ? ${before === null ? "" : "AND ordinal <= ?"} ORDER BY ordinal`)
      .all(...(before === null ? [threadId, oldestOrd] : [threadId, oldestOrd, newestOrd])) as Row[]).map(runFromRow);
    return {
      items: kept.map(itemFromRow),
      runs,
      hasMoreHistory: hasMore,
      historyCursor: hasMore ? encodeHistoryCursor(oldest) : null,
      rest,
    };
  }

  // ---------- reads: event log ----------

  /** Latest seq ever written (survives pruning); 0 for an empty log. */
  highWater(): number {
    const row = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get() as { seq: number } | undefined;
    return row?.seq ?? 0;
  }

  /** Events at or below this seq may have been deleted; replay from below it must resync. */
  prunedThrough(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(META_PRUNED_THROUGH) as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  }

  /** This thread's events with afterSeq < seq <= through, in seq order. */
  eventsSince(threadId: string, afterSeq: number, opts: { through?: number; limit?: number } = {}): ChatEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE thread_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?")
      .all(threadId, afterSeq, opts.through ?? Number.MAX_SAFE_INTEGER, opts.limit ?? REPLAY_MAX_EVENTS + 1) as Row[];
    return rows.map(eventFromRow);
  }

  /** Of each thing that changed in between only its last event: what it is now. */
  latestSince(threadId: string, afterSeq: number, high: number): ChatEvent[] {
    return (this.db.prepare(`SELECT * FROM events WHERE seq IN (${LATEST_SQL}) ORDER BY seq`).all(threadId, afterSeq, high) as Row[]).map(eventFromRow);
  }
  latestStats(threadId: string, afterSeq: number, high: number): Pick<ReplayStats, "count" | "bytes"> {
    return this.db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(payload_json AS BLOB))), 0) AS bytes FROM events WHERE seq IN (${LATEST_SQL})`).get(threadId, afterSeq, high) as { count: number; bytes: number };
  }

  /** Size of a thread replay, measured before reading it (sockets decides replay vs snapshot). */
  replayStats(threadId: string, afterSeq: number, high: number): ReplayStats {
    const agg = this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(payload_json AS BLOB))), 0) AS bytes
         FROM events WHERE thread_id = ? AND seq > ? AND seq <= ?`,
      )
      .get(threadId, afterSeq, high) as { count: number; bytes: number };
    const first = this.db.prepare("SELECT MIN(seq) AS s FROM events WHERE thread_id = ?").get(threadId) as { s: number | null };
    return {
      count: agg.count,
      bytes: agg.bytes,
      prunedThrough: this.prunedThrough(),
      hasCreate: first.s !== null && first.s > afterSeq,
    };
  }

  // ---------- reads: sidebar (shell) ----------

  /** Live projects and live threads (archived included; the UI groups them). Cursor = `highWater()`. */
  getShellSnapshot(): ShellSnapshot {
    const threads = (this.db.prepare("SELECT * FROM threads WHERE deleted_at IS NULL ORDER BY updated_at DESC, id").all() as Row[]).map((r) => forPage(threadFromRow(r)));
    return { projects: this.listProjects(), threads };
  }

  /** Sidebar events with afterSeq < seq <= through, in seq order. */
  shellEventsSince(afterSeq: number, opts: { through?: number; limit?: number } = {}): ChatEvent[] {
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE type IN (${SHELL_TYPES_SQL}) AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`)
      .all(afterSeq, opts.through ?? Number.MAX_SAFE_INTEGER, opts.limit ?? REPLAY_MAX_EVENTS + 1) as Row[];
    return rows.map(eventFromRow);
  }

  shellReplayStats(afterSeq: number, high: number): ReplayStats {
    const agg = this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(payload_json AS BLOB))), 0) AS bytes
         FROM events WHERE type IN (${SHELL_TYPES_SQL}) AND seq > ? AND seq <= ?`,
      )
      .get(afterSeq, high) as { count: number; bytes: number };
    // New rows arrive as upserts, which the client adds like any change: no "created" special case.
    return { count: agg.count, bytes: agg.bytes, prunedThrough: this.prunedThrough(), hasCreate: false };
  }

  // ---------- event log ----------

  private insertEvent(e: NewChatEvent, commandId: string | undefined): ChatEvent {
    const threadId = "threadId" in e ? e.threadId : null;
    const projectId = "projectId" in e ? e.projectId : null;
    const payload = e.type === "thread.upserted" || e.type === "thread.deleted" ? forPage(e.payload) : e.payload;
    const row = this.db
      .prepare(
        `INSERT INTO events (thread_id, project_id, type, entity_id, payload_json, command_id, created_at)
         VALUES (?, COALESCE(?, (SELECT project_id FROM threads WHERE id = ?)), ?, ?, ?, ?, ?)
         RETURNING seq`,
      )
      .get(
        threadId,
        projectId,
        threadId,
        e.type,
        e.payload.id,
        JSON.stringify(payload),
        commandId ?? null,
        new Date().toISOString(),
      ) as { seq: number };
    return { ...e, payload, seq: row.seq } as ChatEvent;
  }
}

export function runFromRow(r: Row): Run {
  return {
    id: String(r.id),
    threadId: String(r.thread_id),
    ordinal: Number(r.ordinal),
    userItemId: String(r.user_item_id),
    source: String(r.source) as RunSource,
    mode: modeNow(r.mode),
    status: String(r.status) as RunStatus,
    model: String(r.model),
    claudeSessionId: str(r.claude_session_id),
    queuePosition: num(r.queue_position),
    queueHeld: Number(r.queue_held) === 1,
    requestedAt: String(r.requested_at),
    startedAt: str(r.started_at),
    completedAt: str(r.completed_at),
    stopRequestedAt: str(r.stop_requested_at),
    errorClass: str(r.error_class) as RunErrorClass | null,
    errorText: str(r.error_text),
    usageLimitResetAt: str(r.usage_limit_reset_at),
    continuationOfRunId: str(r.continuation_of_run_id),
    usage: json(r.usage_json) as Run["usage"],
    reportedCostUsd: num(r.reported_cost_usd),
    costUsd: num(r.cost_usd),
    checkpointBefore: str(r.checkpoint_before),
    checkpointAfter: str(r.checkpoint_after),
    undoneAt: str(r.undone_at),
    ...(r.goes_on === 1 ? { goesOn: true } : {}),
  };
}

export function itemFromRow(r: Row): Item {
  return {
    id: String(r.id),
    threadId: String(r.thread_id),
    runId: str(r.run_id),
    position: Number(r.position),
    type: String(r.type) as ItemType,
    status: String(r.status) as ItemStatus,
    nativeId: str(r.native_id),
    parentItemId: str(r.parent_item_id),
    text: str(r.text),
    payload: json(r.payload_json),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function checkpointFromRow(r: Row): Checkpoint {
  return {
    id: String(r.id),
    threadId: String(r.thread_id),
    runId: str(r.run_id),
    kind: String(r.kind) as Checkpoint["kind"],
    gitRef: String(r.git_ref),
    commitSha: str(r.commit_sha),
    status: String(r.status) as Checkpoint["status"],
    files: JSON.parse(String(r.files_json)) as CheckpointFile[],
    capturedAt: String(r.captured_at),
  };
}

export function eventFromRow(r: Row): ChatEvent {
  const payload = JSON.parse(String(r.payload_json));
  const seq = Number(r.seq);
  const type = String(r.type) as ChatEvent["type"];
  if (type === "project.upserted") return { seq, type, projectId: String(r.project_id), payload };
  return { seq, type, threadId: String(r.thread_id), payload: type === "thread.upserted" || type === "thread.deleted" ? forPage(payload) : payload } as ChatEvent;
}

/** `runs_one_active` (unique on thread_id alone); `runs_thread_ordinal` reports "runs.thread_id, runs.ordinal". */
function isOneActiveViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed: runs\.thread_id$/.test(err.message);
}

function projectNotFound(): AppError {
  return new AppError("not_found", "This project no longer exists. Reload the page to see the current list.");
}

export function threadNotFound(): AppError {
  return new AppError("not_found", "This chat no longer exists. It may have been deleted in another tab. Pick another chat or start a new one.");
}
