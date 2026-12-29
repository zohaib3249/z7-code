import type { CodexLimits } from "./usage.ts";
import { resolve } from "node:path";
import type { AgentProcess } from "../claude/spawn.ts";
import type { SessionOptions, TurnFailure, TurnInput } from "../types.ts";
import { OWN_SERVER } from "./ownTools.ts";
import type { OtherProgram } from "./programs.ts";
import { Ended, type Heard, NoAnswer, Rpc, RpcError } from "./rpc.ts";
import { type GateDeps, OtherSession, plainFailure } from "./session.ts";
import { type Step, Unclear } from "./steps.ts";

const HELLO_MS = 30_000;
const OPEN_MS = 60_000;
/** How long it waits for a tool of the app: a question to the user can lie there for a while. */
const WAITS_S = 24 * 60 * 60;

export interface CodexModel {
  id: string;
  model?: string;
  displayName?: string;
  hidden?: boolean;
  supportedReasoningEfforts?: { reasoningEffort: string }[];
}
interface Item {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  cwd?: string;
  status?: string;
  aggregatedOutput?: string | null;
  changes?: { path?: string; kind?: { type?: string } | string; diff?: string }[];
  query?: string;
  tool?: string;
  server?: string;
}

/** Codex' app-server: hello, who is signed in, which models there are. */
export class CodexTalk {
  readonly rpc: Rpc;
  version: string | null = null;

  constructor(proc: AgentProcess, heard: Heard) {
    this.rpc = new Rpc(proc.child, heard, {});
    void proc.exited.then(() => this.rpc.end());
  }

  async hello(timeoutMs = HELLO_MS): Promise<void> {
    const { userAgent } = await this.rpc.request<{ userAgent?: string }>("initialize", { clientInfo: { name: "z7-code", title: "z7-code", version: "1" }, capabilities: null }, timeoutMs);
    this.version = /\/(\d+(?:\.\d+)+)/.exec(userAgent ?? "")?.[1] ?? null;
    this.rpc.notify("initialized");
  }

  async isSignedIn(): Promise<boolean> {
    const { account, requiresOpenaiAuth } = await this.rpc.request<{ account?: unknown; requiresOpenaiAuth?: boolean }>("account/read", { refreshToken: false }, OPEN_MS);
    return account != null || requiresOpenaiAuth === false;
  }

  /** Tool servers of the user and the repo, each switched off: `-c mcp_servers={}` only adds to them. */
  async othersOff(cwd: string): Promise<Record<string, { enabled: false }>> {
    const { config } = await this.rpc.request<{ config?: { mcp_servers?: Record<string, unknown> | null } }>("config/read", { cwd, includeLayers: false }, OPEN_MS);
    return Object.fromEntries(Object.keys(config?.mcp_servers ?? {}).map((name) => [name, { enabled: false }]));
  }

  limits(): Promise<CodexLimits> {
    return this.rpc.request<CodexLimits>("account/rateLimits/read", null, OPEN_MS);
  }

  async models(): Promise<CodexModel[]> {
    const all: CodexModel[] = [];
    let cursor: string | null = null;
    do {
      const page: { data?: CodexModel[]; nextCursor?: string | null } = await this.rpc.request("model/list", { cursor, limit: 100 }, OPEN_MS);
      all.push(...(page.data ?? []));
      cursor = page.nextCursor ?? null;
    } while (cursor !== null && all.length < 500);
    return all.filter((m) => m.hidden !== true);
  }
}

/** A chat with Codex. Built after its protocol, and never run with the real one. */
export class CodexSession extends OtherSession {
  private readonly talk: CodexTalk;
  private readonly program: OtherProgram;
  private readonly items = new Map<string, Item>();
  private thread = "";
  private turnId: string | null = null;
  private model = "";
  private over: { done: (how: "done" | "cancelled") => void; fail: (err: Error) => void } | null = null;

  constructor(program: OtherProgram, opts: SessionOptions, key: string, proc: AgentProcess, deps: GateDeps) {
    super(opts, key, proc, deps);
    this.program = program;
    this.talk = new CodexTalk(proc, { request: (method, params) => this.asked(method, params), notify: (method, params) => this.heard(method, params) });
    void proc.exited.then(() => this.over?.fail(new Ended("it has ended")));
  }

  async begin(model: string): Promise<void> {
    const { opts, talk } = this;
    this.model = model;
    await talk.hello();
    const tools = await this.openTools();
    const how = { cwd: opts.cwd, model, approvalPolicy: "untrusted", sandbox: "danger-full-access", config: { mcp_servers: { ...(await talk.othersOff(opts.cwd)), ...(tools === null ? {} : { [OWN_SERVER]: { url: tools, enabled: true, default_tools_approval_mode: "approve", tool_timeout_sec: WAITS_S } }) } } };
    if (opts.resume) {
      try {
        const { thread } = await talk.rpc.request<{ thread?: { id?: string } }>("thread/resume", { ...how, threadId: opts.nativeSessionId }, OPEN_MS);
        this.thread = thread?.id ?? opts.nativeSessionId;
      } catch (err) {
        throw err instanceof RpcError && !/auth|sign|log ?in/i.test(err.message) ? new Gone() : err;
      }
    } else {
      const { thread } = await talk.rpc.request<{ thread?: { id?: string } }>("thread/start", how, OPEN_MS);
      if (typeof thread?.id !== "string") throw new Error("it began no conversation");
      this.thread = thread.id;
    }
  }

  protected get nativeId(): string {
    return this.thread;
  }

  protected prompt(text: string, images: NonNullable<TurnInput["images"]>): Promise<"done" | "cancelled"> {
    return new Promise((resolve, reject) => {
      this.over = { done: resolve, fail: reject };
      this.talk.rpc
        .request<{ turn?: { id?: string } }>("turn/start", {
          threadId: this.thread,
          input: [{ type: "text", text }, ...images.map((i) => ({ type: "image", url: `data:${i.mediaType};base64,${i.data}` }))],
          cwd: this.opts.cwd,
          model: this.model,
          ...(this.opts.model.effort === null ? {} : { effort: this.opts.model.effort }),
          // It asks for all but what it knows to only read. Its own sandbox can't start behind our lock, which holds more.
          approvalPolicy: "untrusted",
          sandboxPolicy: { type: "dangerFullAccess" },
        })
        .then(({ turn }) => {
          this.turnId ??= turn?.id ?? null;
          if (this.turn?.stopping) this.cancel();
        }, reject);
    });
  }

  canShorten(): boolean {
    return true;
  }
  protected shorten(): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.over = { done: resolve, fail: reject };
      this.talk.rpc.request("thread/compact/start", { threadId: this.thread }).catch(reject);
    });
  }

  protected cancel(): void {
    // Not begun yet: it is stopped as soon as it has a name.
    if (this.turnId !== null) this.talk.rpc.request("turn/interrupt", { threadId: this.thread, turnId: this.turnId }).catch(() => {});
  }

  protected failureOf(err: unknown): TurnFailure {
    return codexFailure(this.program, this.deps.name, err, this.proc.stderrTail());
  }

  private async asked(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = params.itemId;
    if (params.threadId !== undefined && params.threadId !== this.thread) return { decision: "cancel" };
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      if (typeof id !== "string") return { decision: "cancel" };
      const isCommand = method === "item/commandExecution/requestApproval";
      const { command, cwd, reason } = params;
      const before = this.items.get(id);
      this.items.set(id, isCommand ? { ...before, type: "commandExecution", ...(typeof command === "string" ? { command } : {}), ...(typeof cwd === "string" ? { cwd } : {}) } : { type: "fileChange", ...before });
      const yes = await this.mayDo(id, () => {
        // A yes for a whole folder, or for the internet, would count for more than this one call.
        if (params.grantRoot != null) throw new Unclear("It asked for a whole folder.");
        return this.read(id).map((s) => (typeof reason === "string" && s.tool === "Bash" ? { ...s, input: { ...s.input, description: reason } } : s));
      });
      return { decision: yes ? "accept" : this.turn?.stopping ? "cancel" : "decline" };
    }
    // Before a tool of the app. The check comes when the call gets here.
    if (method === "mcpServer/elicitation/request") return params.serverName === OWN_SERVER && this.ownNames.length > 0 && params.mode !== "url" ? { action: "accept", content: {}, _meta: null } : { action: "decline", content: null, _meta: null };
    if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    throw new RpcError(-32601, "The app doesn't do this.");
  }

  private read(id: string): Step[] {
    const item = this.items.get(id) ?? {};
    const { cwd } = this.opts;
    switch (item.type) {
      case "commandExecution":
        if (typeof item.command !== "string" || item.command.trim() === "") throw new Unclear("It didn't say which command.");
        return [{ tool: "Bash", input: { command: inShell(item.command) }, cwd: item.cwd === undefined ? cwd : resolve(cwd, item.cwd) }];
      case "fileChange": {
        const changes = item.changes ?? [];
        if (changes.length === 0 || changes.some((c) => typeof c.path !== "string")) throw new Unclear("It didn't say which file.");
        return changes.map((c) => ({ tool: "Edit", input: { file_path: resolve(cwd, c.path!), ...halves(c.diff ?? "") }, cwd }));
      }
      case "webSearch":
        return [{ tool: "WebSearch", input: { query: item.query ?? "" }, cwd }];
      case "mcpToolCall":
        if (item.server === OWN_SERVER && this.ownNames.includes(item.tool ?? "")) return this.ownStep(item.tool!);
      // falls through
      default:
        return [{ tool: item.tool ?? item.type ?? "an unknown tool", input: {}, cwd }];
    }
  }

  private heard(method: string, params: Record<string, unknown>): void {
    if (params.threadId !== undefined && params.threadId !== this.thread) return;
    const item = (params.item ?? {}) as Item;
    switch (method) {
      case "turn/started":
        this.turnId = (params.turn as { id?: string } | undefined)?.id ?? this.turnId;
        return;
      case "item/agentMessage/delta":
        return this.write("text", String(params.delta ?? ""));
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        return this.write("thinking", String(params.delta ?? ""));
      case "item/started":
      case "item/completed": {
        if (typeof item.id !== "string") return;
        if (["agentMessage", "reasoning"].includes(item.type ?? "")) return method === "item/completed" ? this.endText() : undefined;
        if (HARMLESS.includes(item.type ?? "")) return;
        this.items.set(item.id, { ...this.items.get(item.id), ...item });
        const { id } = item;
        if (method === "item/started") return this.began(id, () => this.read(id));
        if (item.status === "declined" || (item.status === "failed" && item.type !== "commandExecution")) return this.done(id, item.aggregatedOutput ?? "It was not done.", true);
        // A command that failed did run.
        return this.did(id, () => this.read(id), item.aggregatedOutput ?? "");
      }
      case "thread/tokenUsage/updated": {
        const { last, modelContextWindow } = (params.tokenUsage ?? {}) as { last?: { totalTokens?: number }; modelContextWindow?: number | null };
        if (typeof last?.totalTokens === "number") this.seen.used = last.totalTokens;
        if (typeof modelContextWindow === "number") this.seen.size = modelContextWindow;
        return;
      }
      case "turn/plan/updated":
        return this.steps((Array.isArray(params.plan) ? (params.plan as { step?: string; status?: string }[]) : []).map((p) => ({ text: String(p.step ?? ""), status: p.status === "completed" ? "completed" : p.status === "inProgress" ? "in_progress" : "pending" })));
      case "turn/completed": {
        const turn = params.turn as { status?: string; error?: { message?: string; codexErrorInfo?: unknown } | null } | undefined;
        const { over } = this;
        this.turnId = null;
        this.over = null;
        if (turn?.status === "failed") over?.fail(new Error(`${turn.error?.message ?? ""} ${JSON.stringify(turn.error?.codexErrorInfo ?? "")}`));
        else over?.done(turn?.status === "interrupted" ? "cancelled" : "done");
      }
    }
  }
}

const HARMLESS = ["userMessage", "plan", "contextCompaction", "enteredReviewMode", "exitedReviewMode"];
class Gone extends Error {}

/** `/bin/zsh -lc 'git status'` is how it runs `git status`. */
function inShell(command: string): string {
  const [, inner] = /^(?:\/bin\/)?(?:ba|z)?sh -l?c '((?:[^']|'\\'')*)'$/.exec(command.trim()) ?? [];
  return inner === undefined ? command : inner.replaceAll(`'\\''`, "'");
}

/** What a diff takes out and puts in. */
function halves(diff: string): { old_string: string; new_string: string } {
  const lines = diff.split("\n").filter((l) => !/^(---|\+\+\+|@@)/.test(l));
  const side = (sign: string) => lines.filter((l) => l.startsWith(sign)).map((l) => l.slice(1)).join("\n");
  return { old_string: side("-"), new_string: lines.some((l) => /^[+-]/.test(l)) ? side("+") : diff };
}

export function codexFailure(program: OtherProgram, name: string, err: unknown, stderr: string): TurnFailure {
  if (err instanceof Gone) return { kind: "conversation_not_found", message: `${name} no longer has this conversation. Send your message again: it starts anew with a short summary of this chat.` };
  if (err instanceof NoAnswer && !(err instanceof Ended)) return { kind: "startup", message: `${name} did not answer. Send your message again; if it keeps happening, pick another model for this chat.` };
  return plainFailure(name, program.signIn, `${err instanceof Error ? err.message : String(err)} ${stderr}`, err instanceof RpcError ? err.code : 0);
}
