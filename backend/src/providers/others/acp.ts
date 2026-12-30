import type { AgentProcess } from "../claude/spawn.ts";
import type { SessionOptions, TurnFailure, TurnInput } from "../types.ts";
import { OWN_SERVER, ownCall } from "./ownTools.ts";
import type { OtherProgram } from "./programs.ts";
import { Ended, type Heard, NoAnswer, Rpc, RpcError } from "./rpc.ts";
import { type GateDeps, OtherSession, plainFailure } from "./session.ts";
import { type AcpCall, outputOf, picturesOf, stepsOf } from "./steps.ts";

/** An answer of the program can take as long as it takes; these don't. */
const HELLO_MS = 30_000;
const OPEN_MS = 60_000;

interface Choice {
  id: string;
  label: string;
}
/** What can be picked in a conversation. */
export interface AcpModels {
  models: Choice[];
  model: string | null;
  /** For the model that is picked. */
  efforts: string[];
  effort: string | null;
}
interface ConfigOption {
  id: string;
  category?: string | null;
  type?: string;
  currentValue?: unknown;
  options?: ({ value: string; name?: string } | { options?: { value: string; name?: string }[] })[];
}
interface SessionMade {
  sessionId?: string;
  configOptions?: ConfigOption[] | null;
  models?: { currentModelId?: string; availableModels?: { modelId: string; name?: string }[] } | null;
  modes?: { currentModeId?: string; availableModes?: { id: string }[] } | null;
}

/** A server of tools, as the protocol takes it. */
const serversAt = (url: string | null) => (url === null ? [] : [{ type: "http", name: OWN_SERVER, url, headers: [] }]);

interface Can {
  mcpCapabilities?: { http?: boolean };
  loadSession?: boolean;
  sessionCapabilities?: { resume?: unknown };
}

/** The program has no such conversation any more. */
export class TalkGone extends Error {}

/** The Agent Client Protocol (agentclientprotocol.com) with one program: hello, a conversation, and its model. */
export class AcpTalk {
  readonly rpc: Rpc;
  version: string | null = null;
  takesImages = false;
  /** Tools that are somewhere else, by their address. */
  takesTools = false;
  sessionId = "";
  private can: Can = {};
  private made: SessionMade = {};

  constructor(proc: AgentProcess, heard: Heard) {
    this.rpc = new Rpc(proc.child, heard);
    void proc.exited.then(() => this.rpc.end());
  }

  async hello(timeoutMs = HELLO_MS): Promise<void> {
    const said = await this.rpc.request<{ agentInfo?: { version?: string }; agentCapabilities?: Can & { promptCapabilities?: { image?: boolean } } }>(
      "initialize",
      // Without files and terminal: it would read and write through the app then.
      { protocolVersion: 1, clientInfo: { name: "z7-code", version: "1" }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } },
      timeoutMs,
    );
    this.version = said.agentInfo?.version ?? null;
    this.can = said.agentCapabilities ?? {};
    this.takesTools = this.can.mcpCapabilities?.http === true;
    this.takesImages = said.agentCapabilities?.promptCapabilities?.image === true;
  }

  /** Takes the sign-in it has. Without one it is an error, or no answer at all. */
  async signedInWith(methodId: string, timeoutMs = HELLO_MS): Promise<void> {
    await this.rpc.request("authenticate", { methodId }, timeoutMs);
  }

  async begin(cwd: string, tools: string | null = null): Promise<void> {
    this.made = await this.rpc.request<SessionMade>("session/new", { cwd, mcpServers: serversAt(tools) }, OPEN_MS);
    if (typeof this.made.sessionId !== "string") throw new Error("it began no conversation");
    this.sessionId = this.made.sessionId;
  }

  async goOn(sessionId: string, cwd: string, tools: string | null = null): Promise<void> {
    const method = this.can.sessionCapabilities?.resume != null ? "session/resume" : this.can.loadSession ? "session/load" : null;
    if (method === null) throw new TalkGone("it can't go on with a conversation");
    try {
      this.made = (await this.rpc.request<SessionMade | null>(method, { sessionId, cwd, mcpServers: serversAt(tools) }, OPEN_MS)) ?? {};
    } catch (err) {
      throw err instanceof RpcError && err.code !== -32000 ? new TalkGone(err.message) : err;
    }
    this.sessionId = sessionId;
  }

  now(): AcpModels {
    const model = this.option("model");
    const effort = this.option("effort") ?? this.option("thought_level");
    if (model) return { ...pick(model), efforts: effort ? valuesOf(effort).map((v) => v.id).filter((v) => v !== "default") : [], effort: typeof effort?.currentValue === "string" ? effort.currentValue : null };
    const { models } = this.made;
    return { models: (models?.availableModels ?? []).map((m) => ({ id: m.modelId, label: m.name ?? m.modelId })), model: models?.currentModelId ?? null, efforts: [], effort: null };
  }

  /** Each model may have other efforts. */
  get differs(): boolean {
    return this.option("model") !== undefined;
  }

  async setModel(model: string): Promise<void> {
    if (this.now().model === model) return;
    const option = this.option("model");
    if (option) return this.setOption(option.id, model);
    await this.rpc.request("session/set_model", { sessionId: this.sessionId, modelId: model }, OPEN_MS);
  }
  async setEffort(effort: string): Promise<void> {
    const option = this.option("effort") ?? this.option("thought_level");
    if (option && option.currentValue !== effort) await this.setOption(option.id, effort);
  }
  /** Null = it was not there. */
  async setMode(mode: string): Promise<boolean> {
    if (!this.made.modes?.availableModes?.some((m) => m.id === mode)) return false;
    if (this.made.modes.currentModeId !== mode) await this.rpc.request("session/set_mode", { sessionId: this.sessionId, modeId: mode }, OPEN_MS);
    return true;
  }
  /** It changed them by itself. */
  options(options: unknown): void {
    if (Array.isArray(options)) this.made.configOptions = options as ConfigOption[];
  }

  private async setOption(configId: string, value: string): Promise<void> {
    const said = await this.rpc.request<{ configOptions?: ConfigOption[] } | null>("session/set_config_option", { sessionId: this.sessionId, configId, value }, OPEN_MS);
    this.options(said?.configOptions);
  }
  private option(what: string): ConfigOption | undefined {
    return this.made.configOptions?.find((o) => o.id === what || o.category === what);
  }
}

const valuesOf = (o: ConfigOption): Choice[] => (o.options ?? []).flatMap((v) => ("value" in v ? [v] : (v.options ?? []))).map((v) => ({ id: v.value, label: v.name ?? v.value }));
const pick = (o: ConfigOption) => ({ models: valuesOf(o), model: typeof o.currentValue === "string" ? o.currentValue : null });

/** A chat with a program that speaks the Agent Client Protocol. */
export class AcpSession extends OtherSession {
  private readonly talk: AcpTalk;
  private readonly program: OtherProgram;
  private readonly calls = new Map<string, AcpCall>();
  /** Its command that makes the talk shorter, when it named one. */
  private shorter: string | null = null;
  /** Until the conversation is open: what comes before is said again from its memory. */
  private open = false;

  constructor(program: OtherProgram, opts: SessionOptions, key: string, proc: AgentProcess, deps: GateDeps) {
    super(opts, key, proc, deps);
    this.program = program;
    this.talk = new AcpTalk(proc, {
      request: (method, params) => this.asked(method, params),
      notify: (method, params) => {
        if (method === "session/update") this.noted((params.update ?? {}) as Record<string, unknown>);
        if (method === "session/update" && this.open && params.sessionId === this.talk.sessionId) this.heard((params.update ?? {}) as Record<string, unknown>);
      },
    });
  }

  /** `model` as the program knows it. */
  async begin(model: string): Promise<void> {
    const { opts, talk } = this;
    await talk.hello();
    if (this.program.authMethod !== undefined) await talk.signedInWith(this.program.authMethod);
    const tools = talk.takesTools ? await this.openTools() : null;
    await (opts.resume ? talk.goOn(opts.nativeSessionId, opts.cwd, tools) : talk.begin(opts.cwd, tools));
    await talk.setModel(model);
    if (opts.model.effort !== null) await talk.setEffort(opts.model.effort);
    if (opts.interactionMode === "plan" && this.program.lookMode) await talk.setMode(this.program.lookMode);
    this.open = true;
  }

  protected get nativeId(): string {
    return this.talk.sessionId;
  }

  protected async prompt(text: string, images: NonNullable<TurnInput["images"]>): Promise<"done" | "cancelled"> {
    if (images.length > 0 && !this.talk.takesImages) this.emit("event", { type: "notice", id: "no-images", text: `${this.deps.name} can't look at pictures, so it only got the text.` });
    const { stopReason } = await this.talk.rpc.request<{ stopReason?: string }>("session/prompt", {
      sessionId: this.talk.sessionId,
      prompt: [...(this.talk.takesImages ? images.map((i) => ({ type: "image", mimeType: i.mediaType, data: i.data })) : []), { type: "text", text }],
    });
    if (stopReason === "refusal") throw new Error("it refused to answer");
    return stopReason === "cancelled" ? "cancelled" : "done";
  }

  canShorten(): boolean {
    return this.shorter !== null;
  }
  protected shorten(): Promise<unknown> {
    return this.prompt(`/${this.shorter}`, []);
  }
  /** Comes also before the conversation is open, and changes nothing in it. */
  private noted(update: Record<string, unknown>): void {
    if (update.sessionUpdate === "usage_update") {
      if (typeof update.used === "number" && update.used > 0) this.seen.used = update.used;
      if (typeof update.size === "number" && update.size > 0) this.seen.size = update.size;
    }
    if (update.sessionUpdate !== "available_commands_update" || !Array.isArray(update.availableCommands)) return;
    const names = (update.availableCommands as { name?: unknown }[]).map((c) => String(c?.name ?? "").replace(/^\//, ""));
    this.shorter = ["compact", "compress"].find((n) => names.includes(n)) ?? null;
  }

  protected cancel(): void {
    this.talk.rpc.notify("session/cancel", { sessionId: this.talk.sessionId });
  }

  protected failureOf(err: unknown): TurnFailure {
    return acpFailure(this.program, this.deps.name, err, this.proc.stderrTail());
  }

  private async asked(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method !== "session/request_permission") throw new RpcError(-32601, "The app doesn't do this.");
    const cancelled = { outcome: { outcome: "cancelled" } };
    const call = (params.toolCall ?? {}) as AcpCall;
    const id = call.toolCallId;
    if (!this.open || typeof id !== "string" || params.sessionId !== this.talk.sessionId) return cancelled;
    const given = (Array.isArray(params.options) ? params.options : []) as { kind?: string }[];
    // A question to the user with answers to pick from. Nobody saw it, so nothing is picked: it asks in its answer.
    if (given.filter((o) => o.kind === "allow_once").length > 1 && !given.some((o) => o.kind === "reject_once")) return cancelled;
    this.merge(call);
    const yes = await this.mayDo(id, () => this.read(id));
    const options = (Array.isArray(params.options) ? params.options : []) as { optionId: string; kind: string }[];
    // Never one for all times: it would not ask again, and the next one could be another thing.
    const option = options.find((o) => o.kind === (yes ? "allow_once" : "reject_once"));
    return option && !this.turn?.stopping ? { outcome: { outcome: "selected", optionId: option.optionId } } : cancelled;
  }

  private read(id: string) {
    const call = this.calls.get(id) ?? {};
    const own = ownCall(call, this.ownNames);
    if (own !== null) return this.ownStep(own);
    return stepsOf(call, { cwd: this.opts.cwd, name: this.program.toolName?.(call) ?? call.name ?? null, titled: this.program.titled === true });
  }

  private merge(call: AcpCall): void {
    const given = Object.fromEntries(Object.entries(call).filter(([k, v]) => v != null && !(k === "rawInput" && typeof v === "object" && Object.keys(v as object).length === 0)));
    this.calls.set(call.toolCallId!, { ...this.calls.get(call.toolCallId!), ...given });
  }

  private heard(update: Record<string, unknown>): void {
    const text = (update.content as { type?: string; text?: string } | undefined)?.text;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk":
        if (typeof text === "string") this.write(update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", text);
        return;
      case "tool_call":
      case "tool_call_update": {
        const call = update as AcpCall;
        const id = call.toolCallId;
        if (typeof id !== "string") return;
        this.merge(call);
        const now = this.calls.get(id)!;
        if (call.status === "in_progress") this.began(id, () => this.read(id));
        if (call.status === "completed") this.did(id, () => this.read(id), outputOf(now), picturesOf(now));
        // It didn't happen.
        if (call.status === "failed") this.done(id, outputOf(now) || "It didn't work.", true);
        return;
      }
      case "plan":
        return this.steps((Array.isArray(update.entries) ? (update.entries as { content?: string; status?: string }[]) : []).map((e) => ({ text: String(e.content ?? ""), status: e.status === "completed" || e.status === "in_progress" ? e.status : "pending" })));
      case "config_option_update":
        return this.talk.options(update.configOptions);
      case "session_info_update": {
        const why = this.program.givesUp?.(update._meta) ?? null;
        if (why === null || !this.turn || this.turn.failure) return;
        this.turn.failure = { kind: "provider_error", message: why };
        return this.cancel();
      }
    }
  }
}

export function acpFailure(program: OtherProgram, name: string, err: unknown, stderr: string): TurnFailure {
  if (err instanceof TalkGone) return { kind: "conversation_not_found", message: `${name} no longer has this conversation. Send your message again: it starts anew with a short summary of this chat.` };
  if (program.failed) return { kind: err instanceof NoAnswer ? "startup" : "provider_error", message: err instanceof NoAnswer ? `OpenCode, which runs ${name}, ${err instanceof Ended ? "ended by itself" : "did not answer"}. Send your message again; if it keeps happening, bring OpenCode up to date.` : program.failed(`${err instanceof Error ? err.message : String(err)} ${err instanceof RpcError ? (JSON.stringify(err.data) ?? "") : ""}`, err instanceof RpcError ? err.code : 0) };
  if (err instanceof NoAnswer && !(err instanceof Ended)) return { kind: "startup", message: `${name} did not answer. It may not be signed in: run ${program.signIn} in a terminal once, then send your message again.` };
  const code = err instanceof RpcError ? err.code : 0;
  const more = err instanceof RpcError && err.data !== undefined ? JSON.stringify(err.data) : "";
  return plainFailure(name, program.signIn, `${err instanceof Error ? err.message : String(err)} ${more} ${stderr}`, code);
}
