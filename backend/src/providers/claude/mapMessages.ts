import type { SDKAssistantMessage, SDKMessage, SDKPartialAssistantMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { IS_ARTIFACT_TOOL } from "../../artifacts/tool.ts";
import { shortenedText } from "../shortened.ts";
import type { ModelTokens, ProviderEvent, Tokens, ToolPicture, TurnFailure } from "../types.ts";
import { HELPER_FLAGGED_MESSAGE, resultFailure, type FailureHints } from "./errors.ts";
import { CLAUDE_MODELS } from "./models.ts";

interface Used extends Tokens {
  model: string;
  /** Length of what it wrote, as far as we see it. */
  written: number;
}
type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
const tokensOf = (u: Usage): Tokens => ({ input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWritten: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 });
const NO_TOKENS: Tokens = { input: 0, output: 0, cacheWritten: 0, cacheRead: 0 };
const plus = (a: Tokens, b: Tokens): Tokens => ({ input: a.input + b.input, output: a.output + b.output, cacheWritten: a.cacheWritten + b.cacheWritten, cacheRead: a.cacheRead + b.cacheRead });
/** "claude-haiku-5-5" is "claude-haiku-5-5-20260101". */
/** Claude Code writes this before what our own check says. */
const BY_HOOK = /^PreToolUse:\S+ hook error:\s*/;
const isModel = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
/** When what a helper wrote can't be told apart: about this many letters are one token. */
const LETTERS_PER_TOKEN = 3.5;

/** What tokens cost next to each other; the same for every Claude model. */
const weightOf = (t: Tokens) => t.input + t.output * 5 + t.cacheWritten * 1.25 + t.cacheRead * 0.1;

type TurnEnd = Extract<ProviderEvent, { type: "turn.done" }>;

interface OpenBlock {
  kind: "text" | "thinking";
  itemId: string;
  text: string;
}

/**
 * Turns one Claude process's messages into ProviderEvents. Knows which turn is running; sends nothing
 * itself. What a helper says and does names the call that started it.
 */
/** Claude Code's own words when it refuses one of its built-in helpers in a chat with a team. */
const HELPER_DENIED = /Agent type '([^']+)' has been denied by permission rule/;
const plainRefusal = (text: string): string => {
  const denied = HELPER_DENIED.exec(text);
  return denied ? `Not started: this chat's team has no helper called “${denied[1]}”. The agent starts one of the team's own helpers instead.` : text;
};

export class MessageMapper {
  private turnId: string | null = null;
  /**
   * Claude has begun to answer our message. Before that, whatever it says belongs to a turn it started
   * itself. Claude names our message on the first frames of its answer and on the result.
   */
  private begun = false;
  private failedSession: TurnFailure | undefined;
  /** The reply being streamed. */
  private messageId: string | null = null;
  /** Its unfinished blocks, by the index Claude gives them. */
  private open = new Map<number, OpenBlock>();
  /** Calls of our own tools that are still being written, by the same index. */
  private calls = new Map<number, { toolUseId: string; name: string; json: string }>();
  /** Per reply: how many text/thinking blocks were streamed, and how many text blocks the whole-message copies held. */
  private counts = new Map<string, { text: number; thinking: number; copied: number }>();
  /** Tool calls of this turn; true once finished. */
  private tools = new Map<string, boolean>();
  private hints: FailureHints = {};
  /** What each helper's replies used, by the call that started it and the reply. */
  private helpers = new Map<string, Map<string, Used>>();
  /** What the main agent's own replies used, by reply. */
  private own = new Map<string, Tokens & { model: string }>();
  /** Calls that started or woke a helper which works in the background: the call is over at once, the helper later. */
  private background = new Set<string>();
  /** Calls of the main agent itself, not of its helpers. */
  private mainCalls = new Set<string>();
  /** Commands that go on beside the answer. They are in `background` too. */
  private commands = new Set<string>();
  /** What each of those said last. */
  private lastSaid = new Map<string, string>();
  /** The main agent had its say, and helpers work or are only just back: how the turn ends if nothing more comes. */
  private soFar: { end: Omit<TurnEnd, "type" | "turnId" | "status"> & { status: "completed" | "failed" }; usage: readonly ModelTokens[] } | null = null;
  private stopping = false;
  /** Commands it wants to go on beside it; they may still be refused. */
  private asked = new Set<string>();
  /** What belongs to each reply: its texts, thoughts and calls. */
  private parts = new Map<string, { texts: number; thoughts: number; calls: string[] }>();
  /** The same by the id of each message Claude Code sent about it. */
  private sent = new Map<string, string[]>();
  /** Calls of the main agent that did not work, or never ran. */
  private failedCalls = new Set<string>();
  /** The safety check stopped this reply. Told once Claude goes on; otherwise the whole answer is over. */
  private refused: string[] | null = null;
  private flaggedHelpers = new Set<string>();
  /** The counters of this process after the turn before. */
  private counted: readonly ModelTokens[] = [];

  /** `readOutput` = what a command wrote that went on beside the answer. */
  constructor(readOutput: (file: string) => string = () => "") {
    this.readOutput = readOutput;
  }
  private readonly readOutput: (file: string) => string;

  /** A command goes on beside the answer. */
  get runsBeside(): boolean {
    return [...this.commands].some((id) => this.tools.get(id) === false);
  }

  /** The main agent waits for one of its own calls. A message now would end the answer with an error, and its helpers with it. */
  get inCall(): boolean {
    return [...this.mainCalls].some((id) => this.tools.get(id) === false && !this.background.has(id));
  }

  get activeTurn(): string | null {
    return this.turnId;
  }

  /** Why Claude says the whole session failed, if it did. It names no message then; the process ends next. */
  get sessionFailure(): TurnFailure | undefined {
    return this.failedSession;
  }

  startTurn(turnId: string): void {
    this.turnId = turnId;
    this.begun = false;
    this.failedSession = undefined;
    this.messageId = null;
    this.open.clear();
    this.calls.clear();
    this.counts.clear();
    this.tools.clear();
    this.hints = {};
    this.helpers.clear();
    this.own.clear();
    this.background.clear();
    this.mainCalls.clear();
    this.commands.clear();
    this.lastSaid.clear();
    this.soFar = null;
    this.stopping = false;
    this.asked.clear();
    this.parts.clear();
    this.sent.clear();
    this.failedCalls.clear();
    this.refused = null;
    this.flaggedHelpers.clear();
  }

  /** Claude was asked to stop. When its main agent has nothing to say any more, no result comes for that. */
  stop(): void {
    this.stopping = true;
  }

  endTurn(): void {
    this.turnId = null;
  }

  map(msg: SDKMessage): ProviderEvent[] {
    if (msg.type === "system" && msg.subtype === "init") {
      return [{ type: "session.ready", nativeSessionId: msg.session_id, model: msg.model, permissionMode: msg.permissionMode }];
    }
    if (this.turnId === null) return [];
    if (msg.type === "system" && msg.subtype === "api_retry") this.hints.unreached = msg.error_status === null;
    if (msg.type === "stream_event" || (msg.type === "assistant" && msg.error === undefined)) this.hints.unreached = false;
    if (!this.begun && (msg.type === "stream_event" || msg.type === "assistant") && names(msg, this.turnId)) {
      this.begun = true;
      this.failedSession = undefined;
    }
    switch (msg.type) {
      case "stream_event":
        return this.begun && msg.parent_tool_use_id === null ? this.streamed(msg.event) : [];
      case "assistant":
        return this.begun ? this.assistant(msg) : [];
      case "user":
        return this.begun ? this.toolResults(msg) : [];
      case "rate_limit_event":
        if (msg.rate_limit_info.status === "rejected") this.hints.limitResetsAt = msg.rate_limit_info.resetsAt;
        return [];
      case "result":
        return this.result(msg, this.turnId);
      case "system":
        return this.system(msg);
      default:
        return [];
    }
  }

  private streamed(event: SDKPartialAssistantMessage["event"]): ProviderEvent[] {
    switch (event.type) {
      case "message_start": {
        // A new reply while the last one is unfinished: the request broke off and Claude tried again.
        const dropped = [...this.open.values()].map((b): ProviderEvent => ({ type: "item.abandoned", itemId: b.itemId }));
        for (const { toolUseId, name } of this.calls.values()) dropped.push({ type: "tool.writing", toolUseId, name, json: null });
        this.open.clear();
        this.calls.clear();
        dropped.push(...this.wentOn());
        this.messageId = event.message.id;
        this.own.set(event.message.id, { model: event.message.model, ...tokensOf(event.message.usage ?? {}) });
        return dropped;
      }
      case "message_delta": {
        // Only here it says how much it wrote.
        const own = this.messageId === null ? undefined : this.own.get(this.messageId);
        if (own && event.usage) own.output = event.usage.output_tokens ?? own.output;
        if (event.delta?.stop_reason === "refusal" && this.messageId !== null) this.refused = [...(this.refused ?? []), this.messageId];
        return [];
      }
      case "content_block_start": {
        const kind = event.content_block.type;
        if (event.content_block.type === "tool_use" && IS_ARTIFACT_TOOL.test(event.content_block.name)) this.calls.set(event.index, { toolUseId: event.content_block.id, name: event.content_block.name, json: "" });
        if (this.messageId === null || (kind !== "text" && kind !== "thinking")) return [];
        const count = this.countsOf(this.messageId);
        const block: OpenBlock = { kind, itemId: `${this.messageId}:${kind}:${count[kind]++}`, text: "" };
        this.open.set(event.index, block);
        return this.append(block, event.content_block.type === "text" ? event.content_block.text : event.content_block.type === "thinking" ? event.content_block.thinking : "");
      }
      case "content_block_delta": {
        const call = this.calls.get(event.index);
        if (call && event.delta.type === "input_json_delta") {
          call.json += event.delta.partial_json;
          return [{ type: "tool.writing", ...call }];
        }
        const block = this.open.get(event.index);
        if (!block) return [];
        return this.append(block, event.delta.type === "text_delta" ? event.delta.text : event.delta.type === "thinking_delta" ? event.delta.thinking : "");
      }
      case "content_block_stop": {
        this.calls.delete(event.index);
        const block = this.open.get(event.index);
        if (!block) return [];
        this.open.delete(event.index);
        return [{ type: block.kind === "text" ? "message.done" : "thinking.done", itemId: block.itemId, text: block.text }];
      }
      default:
        return [];
    }
  }

  private append(block: OpenBlock, text: string): ProviderEvent[] {
    if (text === "") return [];
    block.text += text;
    return [{ type: block.kind === "text" ? "text.delta" : "thinking.delta", itemId: block.itemId, text }];
  }

  /** The whole-message copy: the only place with complete tool input; its text was normally streamed already. */
  private assistant(msg: SDKAssistantMessage): ProviderEvent[] {
    const parent = msg.parent_tool_use_id;
    if (parent === null) this.hints.assistantError = msg.error;
    else this.count(parent, msg);
    const by = parent === null ? {} : { parent };
    const out: ProviderEvent[] = parent === null && msg.supersedes ? this.retracted(msg.supersedes) : [];
    if (parent !== null && msg.message.stop_reason === "refusal" && !this.flaggedHelpers.has(parent)) {
      this.flaggedHelpers.add(parent);
      out.push({ type: "notice", id: `flagged:${parent}`, text: HELPER_FLAGGED_MESSAGE });
    }
    if (parent === null) this.keepParts(msg);
    for (const block of msg.message.content) {
      if (parent !== null && block.type === "text") this.lastSaid.set(parent, block.text);
      if (block.type === "tool_use") {
        if (this.tools.has(block.id)) continue;
        this.tools.set(block.id, false);
        if (parent === null) this.mainCalls.add(block.id);
        if (parent === null && block.name === "Bash" && (block.input as { run_in_background?: unknown } | null)?.run_in_background === true) this.asked.add(block.id);
        out.push({ type: "tool.started", toolUseId: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown>, ...by });
      } else if (block.type === "text" && msg.error === undefined) {
        const count = this.countsOf(msg.message.id);
        const n = count.copied++;
        if (n >= count.text && block.text !== "") out.push({ type: "message.done", itemId: `${msg.message.id}:text:${n}`, text: block.text, ...by });
      }
    }
    return out;
  }

  private toolResults(msg: SDKUserMessage): ProviderEvent[] {
    if (typeof msg.message.content === "string") return [];
    const out: ProviderEvent[] = [];
    for (const block of msg.message.content) {
      if (block.type !== "tool_result" || this.tools.get(block.tool_use_id) !== false) continue;
      if (this.background.has(block.tool_use_id) || (block.is_error !== true && (goesOn(msg.tool_use_result) || this.asked.has(block.tool_use_id)))) {
        this.background.add(block.tool_use_id);
        if (this.asked.has(block.tool_use_id)) this.commands.add(block.tool_use_id);
        continue;
      }
      this.tools.set(block.tool_use_id, true);
      if (block.is_error === true) this.failedCalls.add(block.tool_use_id);
      // Only the new step of a list is of use in parts; the rest is text already.
      const data = (msg.tool_use_result as { task?: unknown } | null | undefined)?.task === undefined ? undefined : msg.tool_use_result;
      const pictures = picturesIn(block.content);
      out.push({ type: "tool.done", toolUseId: block.tool_use_id, output: block.is_error === true ? plainRefusal(resultText(block.content).replace(BY_HOOK, "")) : resultText(block.content), isError: block.is_error === true, ...(data === undefined ? {} : { data }), ...(pictures.length === 0 ? {} : { pictures }) });
    }
    return out;
  }

  /** Which entries of the timeline a message is about, so they can be named when it is taken back. */
  private keepParts(msg: SDKAssistantMessage): void {
    const { id, content } = msg.message;
    const parts = this.parts.get(id) ?? { texts: 0, thoughts: 0, calls: [] };
    this.parts.set(id, parts);
    const about = content.flatMap((b): string[] => {
      if (b.type === "text") return [`${id}:text:${parts.texts++}`];
      if (b.type === "thinking") return [`${id}:thinking:${parts.thoughts++}`];
      if (b.type !== "tool_use") return [];
      parts.calls.push(b.id);
      return [b.id];
    });
    this.sent.set(msg.uuid, about);
  }

  /** Claude goes on after the safety check stopped a reply. What a call has done already stays. */
  private wentOn(model?: string): ProviderEvent[] {
    if (this.refused === null) return [];
    const itemIds = this.refused.flatMap((id) => {
      const { text, thinking } = this.countsOf(id);
      return [...Array.from({ length: thinking }, (_, n) => `${id}:thinking:${n}`), ...Array.from({ length: text }, (_, n) => `${id}:text:${n}`), ...(this.parts.get(id)?.calls ?? []).filter((c) => this.isVoid(c))];
    });
    this.refused = null;
    return [{ type: "reply.flagged", itemIds, ...(model === undefined ? {} : { model }) }];
  }

  /** The same, when Claude Code names the messages. Twice is once. */
  private retracted(uuids: readonly string[], model?: string): ProviderEvent[] {
    const itemIds = uuids.flatMap((u) => {
      const about = this.sent.get(u) ?? [];
      this.sent.delete(u);
      return about.filter((id) => !this.tools.has(id) || this.isVoid(id));
    });
    return itemIds.length === 0 ? [] : [{ type: "reply.flagged", itemIds, ...(model === undefined ? {} : { model }) }];
  }
  private isVoid(callId: string): boolean {
    return this.tools.get(callId) === false || this.failedCalls.has(callId);
  }

  private system(msg: Extract<SDKMessage, { type: "system" }>): ProviderEvent[] {
    if (msg.subtype === "compact_boundary") {
      // Its number after that leaves out the instructions and tools, so it doesn't fit the one before.
      return [{ type: "notice", id: `shortened-${msg.uuid}`, text: shortenedText("Claude", msg.compact_metadata.trigger === "manual", null, null) }];
    }
    if (msg.subtype === "model_refusal_fallback" && msg.scope !== "local" && this.begun) {
      const model = CLAUDE_MODELS.find((m) => m.id === msg.fallback_model)?.label ?? "another model";
      const now = this.wentOn(model);
      return now.length > 0 ? now : this.retracted(msg.retracted_message_uuids ?? [], model);
    }
    if (msg.subtype === "task_started" && msg.is_backgrounded === true && msg.subagent_type !== undefined && msg.tool_use_id !== undefined) {
      this.background.add(msg.tool_use_id);
      if (this.tools.has(msg.tool_use_id)) this.tools.set(msg.tool_use_id, false);
      return [];
    }
    // The call itself takes until that one is done, so the main agent only waits.
    if (msg.subtype === "task_started" && msg.subagent_type !== undefined && msg.tool_use_id !== undefined && this.tools.has(msg.tool_use_id)) return [{ type: "main.rests" }];
    if (msg.subtype === "task_notification" && msg.tool_use_id !== undefined && this.background.has(msg.tool_use_id) && this.tools.get(msg.tool_use_id) === false) {
      this.tools.set(msg.tool_use_id, true);
      if (this.commands.has(msg.tool_use_id)) return [{ type: "tool.done", toolUseId: msg.tool_use_id, output: this.readOutput(msg.output_file) || (msg.status === "completed" ? "" : msg.summary), isError: msg.status === "failed", ...(msg.status === "stopped" ? { stopped: true as const } : {}) }];
      const said = this.lastSaid.get(msg.tool_use_id) ?? "";
      if (this.flaggedHelpers.has(msg.tool_use_id) && msg.status === "failed") return [{ type: "tool.done", toolUseId: msg.tool_use_id, output: HELPER_FLAGGED_MESSAGE, isError: true }];
      if (msg.status === "stopped") return [{ type: "tool.done", toolUseId: msg.tool_use_id, output: said, isError: false, stopped: true }];
      return [{ type: "tool.done", toolUseId: msg.tool_use_id, output: said.startsWith(msg.summary.slice(0, 200)) ? said : msg.summary, isError: msg.status === "failed" }];
    }
    // Only now: helpers that are back are told to the main agent, and it goes on.
    if (msg.subtype === "session_state_changed" && msg.state === "idle" && this.background.size > 0 && this.begun) return this.runsBeside && !this.stopping ? [{ type: "main.rests" }] : this.over();
    return [];
  }

  /** Nobody works any more, and nobody has anything to say. */
  over(): ProviderEvent[] {
    const { turnId, soFar, stopping } = this;
    if (turnId === null || (soFar === null && !stopping)) return [];
    this.endTurn();
    const helpers = this.helperCosts(soFar?.usage ?? []);
    if (soFar) this.counted = soFar.usage;
    return [...helpers, { type: "turn.done", turnId, ...(soFar?.end ?? {}), status: stopping ? "interrupted" : soFar!.end.status }];
  }

  private result(msg: SDKResultMessage, turnId: string): ProviderEvent[] {
    if (this.soFar === null && !names(msg, turnId)) {
      // Never ends the turn by itself: a turn Claude started can fail the same way and the session goes on.
      if (msg.subtype !== "success" && msg.user_message_uuid === undefined) this.failedSession = resultFailure(msg, this.hints);
      return [];
    }
    const cost = msg.total_cost_usd > 0 ? { totalCostUsd: msg.total_cost_usd } : {};
    const totalUsage = Object.entries(msg.modelUsage ?? {}).map(([model, u]): ModelTokens => ({ model, input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheWritten: u.cacheCreationInputTokens ?? 0, cacheRead: u.cacheReadInputTokens ?? 0, dollars: u.costUSD ?? 0 }));
    const used = { ...cost, ...(totalUsage.length === 0 ? {} : { totalUsage }) };
    const failure = msg.is_error ? resultFailure(msg, this.hints) : null;
    if (failure) console.error(`claude turn ${turnId} failed (${failure.kind}): ${msg.subtype === "success" ? msg.result : msg.errors.join("; ")}`);
    const before = this.soFar?.end;
    // A turn in which nothing was said, for something the app put in: what was before it holds.
    const nothing = msg.subtype === "success" && !msg.is_error && msg.result === "" && before !== undefined;
    this.stopping = false;
    this.soFar = { usage: totalUsage, end: nothing ? { ...before, ...used } : failure ? { status: "failed", failure, ...used } : { status: "completed", ...used } };
    // What came after its result is a new say of its own.
    if (this.background.size > 0) return [...this.background].some((id) => this.tools.get(id) === false) ? [{ type: "main.rests" }] : [];
    return this.over();
  }

  private count(parent: string, msg: SDKAssistantMessage): void {
    const { id, model, usage } = msg.message;
    if (!usage) return;
    let replies = this.helpers.get(parent);
    if (!replies) this.helpers.set(parent, (replies = new Map()));
    // The same reply comes once per block, with the same or higher numbers.
    replies.set(id, { model, ...tokensOf(usage), written: (replies.get(id)?.written ?? 0) + JSON.stringify(msg.message.content).length });
  }

  /** Claude Code tells the cost per model, not per helper: each gets its share of what its model used. */
  private helperCosts(whole: readonly ModelTokens[]): ProviderEvent[] {
    const out: ProviderEvent[] = [];
    const wrote = this.writtenByHelpers(whole);
    for (const [toolUseId, replies] of this.helpers) {
      const byModel = new Map<string, Tokens>();
      for (const { model, written, ...t } of replies.values()) byModel.set(model, plus(byModel.get(model) ?? NO_TOKENS, { ...t, output: wrote(model, written, t.output) }));
      const tokens = [...byModel].map(([model, t]): ModelTokens => {
        const all = whole.find((w) => w.model === model) ?? whole.find((w) => isModel(w.model, model));
        const weight = all ? weightOf(all) : 0;
        return { model: all?.model ?? model, input: t.input, output: Math.round(t.output), cacheWritten: t.cacheWritten, cacheRead: t.cacheRead, dollars: all && weight > 0 ? (all.dollars * weightOf(t)) / weight : 0 };
      });
      const dollars = tokens.reduce((n, t) => n + t.dollars, 0);
      if (tokens.some((t) => weightOf(t) > 0)) out.push({ type: "helper.cost", toolUseId, dollars, tokens });
    }
    return out;
  }

  /**
   * A helper's replies come without how much it wrote (the number in them is from when the reply began). What all of
   * them wrote is known: everything that was counted in this turn, less the main agent's own. Each reply gets its share by its length.
   */
  private writtenByHelpers(whole: readonly ModelTokens[]): (model: string, written: number, said: number) => number {
    const all = [...this.helpers.values()].flatMap((r) => [...r.values()]);
    const perLetter = new Map<string, number>();
    for (const model of new Set(all.map((r) => r.model))) {
      const mine = all.filter((r) => r.model === model);
      const letters = mine.reduce((n, r) => n + r.written, 0);
      const now = whole.find((w) => isModel(w.model, model));
      const was = this.counted.find((w) => isModel(w.model, model)) ?? NO_TOKENS;
      const own = [...this.own.values()].filter((o) => isModel(o.model, model)).reduce<Tokens>(plus, NO_TOKENS);
      const read = own.cacheRead + mine.reduce((n, r) => n + r.cacheRead, 0) + own.cacheWritten + mine.reduce((n, r) => n + r.cacheWritten, 0);
      // A session that was opened again may count from before; then the difference is not this turn.
      const fits = now !== undefined && now.cacheRead + now.cacheWritten - was.cacheRead - was.cacheWritten <= read * 1.1 + 5000;
      const left = now === undefined ? 0 : now.output - was.output - own.output;
      perLetter.set(model, fits && left > 0 && letters > 0 ? left / letters : 1 / LETTERS_PER_TOKEN);
    }
    return (model, written, said) => Math.max(said, written * perLetter.get(model)!);
  }

  private countsOf(messageId: string) {
    let c = this.counts.get(messageId);
    if (!c) this.counts.set(messageId, (c = { text: 0, thinking: 0, copied: 0 }));
    return c;
  }
}

/** The answer to the call only says that a helper began, or goes on. */
function goesOn(data: unknown): boolean {
  const said = data as { isAsync?: unknown; resumedAgentId?: unknown } | null | undefined;
  return said?.isAsync === true || typeof said?.resumedAgentId === "string";
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  // What a search for tools found comes as references: only for the page, Claude has them as they are.
  return content.map(partText).join("\n");
}

interface ResultPart {
  type?: string;
  text?: string;
  tool_name?: string;
  title?: string | null;
  name?: string;
  uri?: string;
  resource?: { uri?: string; text?: string };
  source?: { type?: string; data?: string };
}
function partText(b: ResultPart): string {
  if (b.type === "text") return b.text ?? "";
  if (b.type === "tool_reference" && b.tool_name) return b.tool_name;
  if (b.type === "resource") return b.resource?.text ?? b.resource?.uri ?? "[resource]";
  if (b.type === "resource_link" && b.uri) return [b.title ?? b.name, b.uri].filter(Boolean).join("\n");
  if (b.type === "document") return b.source?.type === "text" && b.source.data ? b.source.data : b.title ? `[document] ${b.title}` : "[document]";
  return `[${b.type ?? "content"}]`;
}
const picturesIn = (content: unknown): ToolPicture[] => (Array.isArray(content) ? (content as ResultPart[]).flatMap((b) => (b.type === "image" && b.source?.type === "base64" && b.source.data ? [{ data: b.source.data }] : [])) : []);

function names(msg: { user_message_uuid?: string; user_message_uuids?: string[] }, turnId: string): boolean {
  return msg.user_message_uuids?.includes(turnId) ?? msg.user_message_uuid === turnId;
}
