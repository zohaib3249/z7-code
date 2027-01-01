import { EventEmitter } from "node:events";
import { randomUUID, type UUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { query, type Query, type SDKMessage, type SDKRateLimitInfo, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { AsyncQueue } from "../../lib/asyncQueue.ts";
import { ProviderStartError } from "../errors.ts";
import type { Addition, Ending, HelperBack, HelperOf, ProviderEvent, ProviderSession, SessionOptions, Reminder, ToolCall, ToolCheck, TurnInput } from "../types.ts";
import type { Toolbox } from "./toolbox.ts";
import type { ContextSaid } from "../../../../shared/context.ts";
import { contextSaid } from "./contextSaid.ts";
import { Approvals } from "./approvals.ts";
import { startFailure, STOPPED_EARLY_MESSAGE } from "./errors.ts";
import { Lineage } from "./lineage.ts";
import { MessageMapper } from "./mapMessages.ts";
import { Wakes } from "./wakes.ts";
import { builtInCheck, buildQueryOptions, keptIn, type PluginHookRun, sessionKey } from "./options.ts";
import { hider } from "../../tools/hide.ts";
import { isLocked, LOCK_NOTICE, lockProblem } from "../../lib/lock.ts";
import { ownSandboxNotice } from "./ownSandbox.ts";
import { spawnClaude, type ClaudeProcess, worksFor } from "./spawn.ts";

/** Start-up can take a minute on a busy machine and the SDK has no limit of its own (T3 ClaudeAdapter.ts:483). */
const BOOT_TIMEOUT_MS = 5 * 60_000;
const KILL_AFTER_MS = 5_000;
const TOOLS_TIMEOUT_MS = 60_000;
/** What was put in just now can be answered after Claude said that it is done. */
const SETTLE_MS = 1_500;
/** So long an answer stays open for a helper that is about to be woken by a message that came too late. */
const WAKE_MS = 5_000;
/** A command beside the answer that never ends would keep the answer open for good. */
const BESIDE_MS = 2 * 60 * 60_000;
/** So long Claude Code gets to write down what was said before the user's Stop ends it. */
const SAVE_MS = 300;
const CONTEXT_TIMEOUT_MS = 5_000;

export interface ClaudeSessionDeps {
  /** What the process is known by. Left out = from its options alone. */
  key?: string;
  /** See `QueryDeps`. */
  sent?: (prompt: string) => boolean;
  /** From `claudeEnv()`. */
  env: NodeJS.ProcessEnv;
  managedMcp: boolean;
  /** Before every tool call. */
  check?: ToolCheck;
  /** Folders of the app a chat may get while its process runs: open from the start, the check says which are its own. */
  open?: readonly string[];
  /** See `QueryDeps`. */
  foldersOf?: (threadId: string) => readonly string[];
  helperBack?: HelperBack;
  /** Left out = Claude can wake nobody. */
  helperOf?: HelperOf;
  reminder?: Reminder;
  ending?: Ending;
  pluginHook?: PluginHookRun;
  /** Told how much of Claude's own limits is used, each time Claude says so. */
  usage?: (info: SDKRateLimitInfo) => void;
  /** Told whether Claude was reached: false at each try that got no answer, true when it says something. */
  reached?: (yes: boolean) => void;
  /** Tool servers for this chat, connected once the process is up. */
  tools?: Toolbox;
  /** How long connecting them may take. */
  toolsTimeoutMs?: number;
  /** Another Claude Code than the one bundled with the SDK. */
  executable?: string;
  bootTimeoutMs?: number;
  /** How long `close()` waits for a clean exit before it kills. */
  killAfterMs?: number;
  onSpawn?: (pid: number) => void;
  /** Gives up on starting; no effect once the process is ready. */
  signal?: AbortSignal;
  /** Resume from this stored message instead of the end. */
  resumeAt?: string;
}

interface SessionEvents {
  event: [ProviderEvent];
  exit: [];
  /** Every SDK message as received (fixture recording, tests). */
  raw: [SDKMessage];
}

/** Claude Code answers nothing while it waits for a tool server, and does not say which one. */
export class ToolsStuck extends Error {}

/** One Claude Code process for one chat. It stays alive between messages; each one is pushed into its input. */
export class ClaudeSession extends EventEmitter<SessionEvents> implements ProviderSession {
  readonly threadId: string;
  key: string;
  /** For the user, told with the first message. */
  private notices: { id: string; text: string }[] = [];
  private readonly prompts = new AsyncQueue<SDKUserMessage>();
  private readonly mapper: MessageMapper;
  private readonly approvals = new Approvals(
    (event) => this.deliver("event", event),
    () => this.mapper.activeTurn !== null,
    (callId) => this.calls.get(callId) ?? { cwd: this.cwd, helper: null },
  );
  /** Where the last calls were made: Claude says that when it checks them, not when it asks. */
  private readonly calls = new Map<string, Pick<ToolCall, "cwd" | "helper" | "above">>();
  private readonly lineage = new Lineage();
  /** For a background bash command: the call id it has in the chat → the task id Claude Code knows it by, so we can stop it later. */
  private readonly bgTasks = new Map<string, string>();
  private readonly wakes: Wakes;
  private readonly cwd: string;
  private readonly instructions: string;
  private readonly heard: Toolbox["heard"];
  private readonly usage: ClaudeSessionDeps["usage"];
  private readonly reached: ClaudeSessionDeps["reached"];
  private readonly query: Query;
  private readonly killAfterMs: number;
  private addedAt = 0;
  /** Claude says it is done, but something was put in just before. */
  private settling: NodeJS.Timeout | undefined;
  private process: ClaudeProcess | undefined;
  private closing: Promise<void> | undefined;
  private ended = false;
  private stopped = false;

  private constructor(opts: SessionOptions, deps: ClaudeSessionDeps) {
    super();
    this.threadId = opts.threadId;
    this.key = deps.key ?? sessionKey(opts);
    this.cwd = opts.cwd;
    this.mapper = new MessageMapper((file) => {
      const text = endOf(file);
      return opts.skills?.free === undefined ? hider(keptIn(opts, deps.foldersOf))(text, "") : text;
    });
    this.instructions = opts.skills?.instructions ?? "";
    this.wakes = new Wakes((agentId) => deps.helperOf?.(opts.threadId, agentId) ?? null);
    this.heard = deps.tools?.heard?.bind(deps.tools);
    this.usage = deps.usage;
    this.reached = deps.reached;
    this.killAfterMs = deps.killAfterMs ?? KILL_AFTER_MS;
    const options = buildQueryOptions(opts, {
      env: deps.env,
      managedMcp: deps.managedMcp,
      ...(deps.sent === undefined ? {} : { sent: deps.sent }),
      locked: isLocked(),
      canUseTool: this.approvals.canUseTool,
      check: async (o, given) => {
        const read = this.wakes.read(given);
        if ("why" in read) return { decision: "block", reason: read.why };
        const call = await this.lineage.place(read);
        if (call.callId !== undefined) this.remember(call.callId, call);
        try {
          const verdict = await (deps.check ?? builtInCheck)(o, call);
          if (verdict.decision === "block") this.lineage.refused(call);
          else if (typeof call.input.wakes === "string" && call.callId !== undefined) {
            this.wakes.begin(call.input.wakes, call.callId);
            this.lineage.started(call.input.wakes, call.callId);
          }
          return verdict;
        } catch (err) {
          this.lineage.refused(call);
          throw err;
        }
      },
      ...(deps.helperBack === undefined ? {} : { helperBack: deps.helperBack, helperDone: (agentId: string) => this.handOver(agentId, deps.helperBack!) }),
      ...(deps.foldersOf === undefined ? {} : { foldersOf: deps.foldersOf }),
      endCommand: (id) => void this.query.stopTask(id).catch(() => {}),
      ...(deps.reminder === undefined ? {} : { reminder: deps.reminder }),
      ...(deps.ending === undefined ? {} : { ending: deps.ending }),
      ...(deps.pluginHook === undefined ? {} : { pluginHook: deps.pluginHook }),
      ...(deps.resumeAt === undefined ? {} : { resumeAt: deps.resumeAt }),
      spawn: (o) => {
        const { closed } = opts.skills ?? {};
        this.process = spawnClaude(o, closed && { ...closed, roots: [opts.cwd, ...closed.roots] }, [...(deps.open ?? []), ...(opts.skills?.scripts === undefined ? [] : [opts.skills.scripts])]);
        worksFor(this.process.pid, opts.threadId);
        if (this.process.pid !== undefined) deps.onSpawn?.(this.process.pid);
        return this.process.child;
      },
    });
    if (deps.executable !== undefined) options.pathToClaudeCodeExecutable = deps.executable;
    this.query = withoutShadowWarning(() => query({ prompt: this.prompts, options }));
  }

  /** Start the process and wait until it is ready. On failure the process is gone before this rejects. */
  static async open(opts: SessionOptions, deps: ClaudeSessionDeps): Promise<ClaudeSession> {
    let session: ClaudeSession | undefined;
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    let onAbort: (() => void) | undefined;
    try {
      deps.signal?.throwIfAborted();
      const problem = lockProblem("Claude");
      if (problem !== null) throw new ProviderStartError({ kind: "startup", message: problem });
      session = new ClaudeSession(opts, deps);
      void session.pump();
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error("Claude Code did not finish starting in time"));
        }, deps.bootTimeoutMs ?? BOOT_TIMEOUT_MS);
      });
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("the start was called off"));
        deps.signal?.addEventListener("abort", onAbort, { once: true });
      });
      await Promise.race([session.query.initializationResult(), timeout, aborted]);
      if (deps.tools) await Promise.race([session.connectTools(opts, deps.tools, deps.toolsTimeoutMs ?? TOOLS_TIMEOUT_MS), aborted]);
      const about = isLocked() ? ownSandboxNotice(opts, deps.env) : LOCK_NOTICE;
      if (about !== null && !opts.resume) session.notices.push({ id: "lock", text: about });
      return session;
    } catch (err) {
      // Its input goes first, so a half-dead process can't take a message meant for the next one.
      session?.prompts.end(true);
      session?.process?.kill();
      await session?.process?.exited;
      if (err instanceof ToolsStuck || err instanceof ProviderStartError) throw err;
      const detail = `${String(err)}\n${session?.process?.stderrTail() ?? ""}`;
      console.error(`claude did not start for chat ${opts.threadId}: ${detail.trim()}`);
      throw new ProviderStartError(startFailure(detail, timedOut), { cause: err });
    } finally {
      clearTimeout(timer);
      if (onAbort) deps.signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * After the start and not with it, so no secret stands on a command line. A server that doesn't work is left out:
   * the chat goes on and says so. Throws `ToolsStuck` when Claude Code itself hangs on one of them.
   */
  private async connectTools(opts: SessionOptions, tools: Toolbox, timeoutMs: number): Promise<void> {
    const { servers, failed } = await tools.open(opts);
    const names = Object.keys(servers);
    if (names.length > 0) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new ToolsStuck()), timeoutMs)));
      try {
        const { errors } = await Promise.race([this.query.setMcpServers(servers), late]);
        const states = await Promise.race([this.query.mcpServerStatus().catch(() => []), late]);
        for (const name of names) {
          const state = states.find((s) => s.name === name)?.status;
          if (errors[name] !== undefined || state === "failed") failed.push({ name, why: "It could not be reached." });
          else if (state === "needs-auth") failed.push({ name, why: "It wants you to sign in." });
        }
      } finally {
        clearTimeout(timer);
      }
    }
    // Claude Code's own words can hold a secret, so they are not passed on.
    for (const f of failed) tools.failed(opts, f.name, f.why);
    this.notices = failed.map((f) => ({ id: `tool-${f.name}`, text: `The tool ${f.name} is not available in this chat. ${f.why} Try it in Settings, under MCP servers.` }));
  }

  /** Null = it doesn't say, or not in time. It answers from what it knows; nothing is sent to a model. */
  async context(): Promise<ContextSaid | null> {
    if (this.ended || this.closing) return null;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), CONTEXT_TIMEOUT_MS)));
    try {
      const said = await Promise.race([this.query.getContextUsage({ detail: "summary" }), late]);
      return said === null || !Array.isArray(said.categories) ? null : contextSaid(said, this.instructions);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  get pid(): number | undefined {
    return this.process?.pid;
  }

  send(turn: TurnInput): void {
    if (this.ended || this.closing) throw new Error("this Claude process has ended");
    if (this.mapper.activeTurn !== null) throw new Error("a turn is already running in this Claude process");
    this.mapper.startTurn(turn.turnId);
    this.wakes.forget();
    this.lineage.newAnswer();
    for (const n of this.notices.splice(0)) this.deliver("event", { type: "notice", ...n });
    this.prompts.push({ type: "user", message: { role: "user", content: contentOf(turn) }, parent_tool_use_id: null, uuid: turn.turnId as UUID });
  }

  /** Never as the user, unless it is theirs: what the app or a helper says is no OK. */
  add({ text, images, from, id }: Addition): boolean {
    // While it waits for a call of its own the message waits too, and goes in at the next step.
    if (this.ended || this.closing || this.mapper.activeTurn === null || !this.busyBeside || this.mapper.inCall) return false;
    this.push({ text, ...(images === undefined ? {} : { images }) }, from === "user" ? { uuid: (id ?? randomUUID()) as UUID } : { isSynthetic: true, origin: { kind: "coordinator" } });
    return true;
  }

  /** Agents or commands are at work in the background. */
  private get busyBeside(): boolean {
    return this.wakes.busy || this.mapper.runsBeside;
  }

  /** `next` = between two steps, or right away when nothing goes on. */
  private push(what: Pick<TurnInput, "text" | "images">, more: Partial<SDKUserMessage>): void {
    this.addedAt = Date.now();
    this.prompts.push({ type: "user", message: { role: "user", content: contentOf(what) }, parent_tool_use_id: null, uuid: randomUUID(), priority: "next", ...more });
  }

  /** A helper is done: what the app knows about it stands beside its answer, and starts nothing by itself. */
  private handOver(agentId: string, back: HelperBack): boolean {
    if (this.ended || this.closing) return false;
    const callId = this.wakes.callOf(agentId);
    const said = callId === null ? null : back(this.threadId, callId);
    if (said !== null) this.push({ text: said }, { isSynthetic: true, origin: { kind: "coordinator" }, shouldQuery: false });
    return said !== null;
  }

  private remember(callId: string, { cwd, helper, above }: ToolCall): void {
    this.calls.set(callId, { cwd, helper, ...(above === undefined ? {} : { above }) });
    if (this.calls.size > 100) this.calls.delete(this.calls.keys().next().value!);
  }

  answer(requestId: string, allow: boolean, text?: string, input?: Record<string, unknown>): boolean {
    return this.approvals.answer(requestId, allow, text, input);
  }

  /** End a command that was started with `run_in_background`. Safe to call for one that is already over. */
  async stopBackground(toolUseId: string): Promise<boolean> {
    const id = this.bgTasks.get(toolUseId);
    if (id === undefined || this.ended) return false;
    this.bgTasks.delete(toolUseId);
    try {
      await this.query.stopTask(id);
      return true;
    } catch {
      return false;
    }
  }

  async interrupt(): Promise<void> {
    if (this.ended || this.closing) return;
    // Helpers in the background are left alone by it, so they end with the process: that way they can be woken later.
    // One that was only just asked for is not known to work yet, but it would.
    const busy = this.busyBeside || this.starts.size > 0;
    if (busy) {
      this.stopped = true;
      this.approvals.leave();
    } else this.approvals.closeAll();
    this.mapper.stop();
    this.wakes.letGo();
    await this.query.interrupt();
    if (!busy) return;
    // Closing it the usual way takes away its input first. Who waits for an answer takes that as a "no", and goes on.
    await new Promise((done) => setTimeout(done, SAVE_MS));
    this.process?.kill();
    await this.close();
  }

  close(): Promise<void> {
    this.closing ??= this.shutDown();
    return this.closing;
  }

  private async shutDown(): Promise<void> {
    this.approvals.closeAll();
    await this.process?.rememberChildren();
    this.prompts.end(true);
    this.query.close();
    const kill = setTimeout(() => this.process?.kill(), this.killAfterMs);
    await this.process?.exited;
    clearTimeout(kill);
  }

  /** Reads messages for the life of the process. */
  private async pump(): Promise<void> {
    let error: unknown;
    try {
      for await (const said of this.query) {
        this.deliver("raw", said);
        const { msg, events } = this.wakes.told(said);
        for (const event of events) this.tell(event);
        if (msg.type === "system" && msg.subtype === "task_started" && msg.tool_use_id !== undefined) {
          clearTimeout(this.settling); // it goes on
          if (msg.task_type === "local_bash" && msg.is_backgrounded === true) {
            this.bgTasks.set(msg.tool_use_id, msg.task_id);
            setTimeout(() => this.ended || void this.query.stopTask(msg.task_id).catch(() => {}), BESIDE_MS).unref();
          }
          this.lineage.started(msg.task_id, msg.tool_use_id);
          if (msg.subagent_type !== undefined && this.mapper.activeTurn !== null) this.tell({ type: "helper.named", toolUseId: msg.tool_use_id, agentId: msg.task_id });
        }
        if (msg.type === "rate_limit_event") this.usage?.(msg.rate_limit_info);
        const reached = wasReached(msg);
        if (reached !== null) this.reached?.(reached);
        if (msg.type === "system" && msg.subtype === "session_state_changed") {
          clearTimeout(this.settling);
          const wait = Math.max(this.addedAt + SETTLE_MS - Date.now(), this.wakes.owes ? WAKE_MS : 0);
          if (msg.state === "idle" && wait > 0) {
            this.settling = setTimeout(() => this.mapper.map(msg).forEach((e) => this.tell(e)), wait);
            continue;
          }
        }
        for (const event of this.mapper.map(msg)) this.tell(event);
      }
    } catch (err) {
      error = err;
    }
    clearTimeout(this.settling);
    // The stream can end a moment before the process does. While closing, leave it time to save its history.
    if (!this.closing) this.process?.kill();
    await this.process?.exited;
    this.ended = true;
    this.approvals.closeAll();
    // It was ended with its helpers by the user's Stop: that answer is over, with what it cost so far.
    if (this.stopped) {
      // Its main agent may have come to its end just after the Stop, but its helpers did not.
      this.mapper.stop();
      for (const event of this.mapper.over()) this.tell(event);
    }
    const turnId = this.mapper.activeTurn;
    const failure = this.mapper.sessionFailure ?? { kind: "provider_error", message: STOPPED_EARLY_MESSAGE };
    this.mapper.endTurn();
    // A turn we closed ourselves is not a failure; whoever closed it decides what it means.
    if (turnId !== null && !this.closing) {
      console.error(`claude ended mid-answer in chat ${this.threadId}: ${String(error ?? "no error")}\n${this.process?.stderrTail() ?? ""}`);
      this.deliver("event", { type: "turn.done", turnId, status: "failed", failure });
    }
    this.hear("exit");
    this.deliver("exit");
  }

  /** Calls of the main agent that started or woke a helper, until it is back. */
  private readonly starts = new Set<string>();
  private tell(said: ProviderEvent): void {
    let event = said;
    if (event.type === "tool.started" && event.name === "Agent" && !event.parent) this.starts.add(event.toolUseId);
    else if (event.type === "turn.done") this.starts.clear();
    // Whatever Claude Code says to end the call: it was the user who stopped it.
    else if (event.type === "tool.done" && this.starts.delete(event.toolUseId) && this.stopped) event = { ...event, stopped: true };
    this.hear(event);
    // What is half written is of no use to the chat itself.
    if (event.type !== "tool.writing") this.deliver("event", event);
  }
  private hear(event: ProviderEvent | "exit"): void {
    try {
      this.heard?.(this.threadId, event);
    } catch (err) {
      console.error("a tool of the app could not follow the answer", err);
    }
  }

  /** A listener's bug must not look like Claude failing. */
  private deliver<K extends keyof SessionEvents>(name: K, ...args: SessionEvents[K]): void {
    for (const listener of this.rawListeners(name) as Array<(...a: SessionEvents[K]) => void>) {
      try {
        listener(...args);
      } catch (err) {
        console.error(`claude session "${name}" listener failed`, err);
      }
    }
  }
}

const MOST_OUTPUT = 30_000;
/** The end of what a command wrote: that is where it says how it went. */
function endOf(file: string): string {
  let [from, part] = [0, Buffer.alloc(0)];
  try {
    // Commands can write where it lies, so a link there is not followed.
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const { size } = fstatSync(fd);
      from = Math.max(0, size - MOST_OUTPUT);
      part = Buffer.alloc(size - from);
      readSync(fd, part, 0, part.length, from);
    } finally {
      closeSync(fd);
    }
    const text = part.toString("utf8");
    return from === 0 ? text : `… (only the end)\n${text.slice(text.indexOf("\n") + 1)}`;
  } catch {
    return "";
  }
}

/** Null = it says nothing about that. */
export function wasReached(msg: SDKMessage): boolean | null {
  if (msg.type === "system" && msg.subtype === "api_retry") return msg.error_status !== null;
  return msg.type === "assistant" && msg.error === undefined ? true : null;
}

function contentOf({ text, images = [] }: Pick<TurnInput, "text" | "images">): SDKUserMessage["message"]["content"] {
  if (images.length === 0) return text;
  return [...images.map(({ mediaType, data }) => ({ type: "image" as const, source: { type: "base64" as const, media_type: mediaType, data } })), ...(text === "" ? [] : [{ type: "text" as const, text }])];
}

/** The SDK warns when `canUseTool` meets full access. We install it in every mode on purpose. */
function withoutShadowWarning<T>(run: () => T): T {
  const emitWarning = process.emitWarning;
  process.emitWarning = ((...args: Parameters<typeof emitWarning>) => {
    const options = args[1] as unknown;
    if (typeof options === "object" && options !== null && (options as { code?: string }).code === "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED") return;
    Reflect.apply(emitWarning, process, args);
  }) as typeof emitWarning;
  try {
    return run();
  } finally {
    process.emitWarning = emitWarning;
  }
}
