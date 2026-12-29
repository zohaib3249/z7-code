import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HelperOf, ProviderEvent } from "../types.ts";

export const SEND = "SendMessage";
type Input = Record<string, unknown>;

/** The main agent wrote to one that works. */
interface Sent {
  callId: string;
  input: Input;
  /** Claude Code has it; before that it can still be refused. */
  taken: boolean;
  /** That one had a result since, so its next request brings the message along. */
  next: boolean;
}

/**
 * What the chat's own agent writes to a helper with SendMessage. One that works gets it at its next step. One that is
 * done is woken: it goes on with all it knew, and answers again. For the app waking is a start like any other, so it is
 * told as one: a call of "Agent" with `wakes`, Claude Code's name for the helper. A message can also come too late:
 * Claude Code then wakes the helper with it, and the message turns into such a start.
 *
 * The same tool reaches other agents and other sessions too: that is refused.
 */
export class Wakes {
  private readonly find: (agentId: string) => ReturnType<HelperOf>;
  /** A call that started or woke a helper → that helper. */
  private readonly agents = new Map<string, string>();
  /** Helper → the call that started or woke it last. Claude Code goes on naming an older one. */
  private readonly newest = new Map<string, string>();
  /** Those that work now. `reply` = what it says at the moment. */
  private readonly working = new Map<string, { background: boolean; reply: string | null }>();
  private readonly sent = new Map<string, Sent[]>();
  /** Once said, it stays: the call is seen twice, and the helper can be done in between. */
  private readonly asStarts = new Map<string, boolean>();

  constructor(find: (agentId: string) => ReturnType<HelperOf>) {
    this.find = find;
  }

  /** Somebody works in the background. */
  get busy(): boolean {
    return [...this.working.values()].some((w) => w.background);
  }

  /** A message came too late for one that is done: Claude Code wakes that one with it in a moment, and until then nobody seems to work. */
  get owes(): boolean {
    return [...this.sent].some(([agentId, list]) => !this.working.has(agentId) && list.some((s) => s.taken));
  }
  /** Stopped: nobody is woken any more. */
  letGo(): void {
    this.sent.clear();
  }

  /** `why` = refused. */
  read<T extends { tool: string; input: Input; helper: string | null; callId?: string }>(call: T): T | { why: string } {
    if (call.tool !== SEND) {
      if (!("wakes" in call.input)) return call;
      const { wakes: _, ...input } = call.input;
      return { ...call, input };
    }
    if (call.helper !== null) return { why: "Blocked: a helper writes to nobody. Ask the main agent with the tool ask_main; what else it should know belongs in your answer." };
    const read = this.readSend(call.input, call.callId);
    return read === null ? { why: 'Blocked: here you can only write to an agent you started in this chat. Give "to" its agentId, and the message as plain text.' } : { ...call, tool: read.name, input: read.input };
  }

  /** It may go on: from here on all this helper does belongs to that call. */
  begin(agentId: string, callId: string): void {
    const first = this.find(agentId)?.firstCall;
    if (first !== undefined) this.agents.set(first, agentId);
    this.agents.set(callId, agentId);
    this.newest.set(agentId, callId);
  }

  /** The call it works for now, when it does so in the background. */
  callOf(agentId: string): string | null {
    return this.working.get(agentId)?.background ? (this.newest.get(agentId) ?? null) : null;
  }

  /** A new answer begins: nobody works any more. */
  forget(): void {
    this.working.clear();
    this.sent.clear();
  }

  /** What Claude Code says, with the start in place of the message, and all a woken helper does under the call that woke it. `events` = what else it means. */
  told(msg: SDKMessage): { msg: SDKMessage; events: ProviderEvent[] } {
    if (msg.type === "system") return this.task(msg);
    if (msg.type !== "assistant" && msg.type !== "user") return { msg, events: [] };
    const parent = msg.parent_tool_use_id;
    if (parent !== null) {
      const agentId = this.agents.get(parent);
      if (agentId === undefined) return { msg, events: [] };
      return { msg: { ...msg, parent_tool_use_id: this.newest.get(agentId) ?? parent } as SDKMessage, events: this.arrivals(agentId, msg) };
    }
    if (msg.type === "user") return (this.wasSent(msg), { msg, events: [] });
    if (!msg.message.content.some((b) => b.type === "tool_use" && b.name === SEND)) return { msg, events: [] };
    const content = msg.message.content.map((b) => {
      const read = b.type === "tool_use" && b.name === SEND ? this.readSend((b.input ?? {}) as Input, b.id) : null;
      return read === null ? b : { ...b, ...read };
    });
    return { msg: { ...msg, message: { ...msg.message, content } } as SDKMessage, events: [] };
  }

  private task(msg: Extract<SDKMessage, { type: "system" }>): { msg: SDKMessage; events: ProviderEvent[] } {
    if ((msg.subtype !== "task_started" && msg.subtype !== "task_notification") || msg.tool_use_id === undefined) return { msg, events: [] };
    const agentId = msg.task_id;
    if (msg.subtype === "task_notification") {
      if (!this.working.delete(agentId)) return { msg, events: [] };
      return { msg: { ...msg, tool_use_id: this.newest.get(agentId) ?? msg.tool_use_id }, events: [] };
    }
    if (msg.subagent_type === undefined) return { msg, events: [] };
    this.working.set(agentId, { background: msg.is_backgrounded === true, reply: null });
    const known = this.newest.get(agentId);
    const late = (this.sent.get(agentId) ?? []).filter((s) => s.taken);
    this.sent.delete(agentId);
    if (known === undefined) {
      this.agents.set(msg.tool_use_id, agentId);
      this.newest.set(agentId, msg.tool_use_id);
      return { msg, events: [] };
    }
    const [woke, ...others] = late;
    const input = woke && this.start(agentId, woke.input);
    // Woken as asked.
    if (!woke || !input) return { msg: { ...msg, tool_use_id: known }, events: [] };
    // Woken by messages that came too late.
    this.begin(agentId, woke.callId);
    return { msg: { ...msg, tool_use_id: woke.callId }, events: [{ type: "tool.started", toolUseId: woke.callId, name: "Agent", input }, ...others.map(({ callId }): ProviderEvent => ({ type: "message.arrived", toolUseId: callId }))] };
  }

  /** Claude Code took the message for one that works. */
  private wasSent(msg: Extract<SDKMessage, { type: "user" }>): void {
    if (typeof msg.message.content === "string") return;
    for (const b of msg.message.content) {
      if (b.type !== "tool_result" || b.is_error) continue;
      for (const list of this.sent.values()) for (const s of list) if (s.callId === b.tool_use_id) s.taken = true;
    }
  }

  /** Nothing says that a message was read, but it comes with the request after the next result, and that is the one before its next reply. */
  private arrivals(agentId: string, msg: Extract<SDKMessage, { type: "user" | "assistant" }>): ProviderEvent[] {
    const list = this.sent.get(agentId) ?? [];
    const now = this.working.get(agentId);
    if (msg.type === "user") {
      if (Array.isArray(msg.message.content) && msg.message.content.some((b) => b.type === "tool_result")) for (const s of list) if (s.taken) s.next = true;
      return [];
    }
    const again = now?.reply === msg.message.id;
    if (now) now.reply = msg.message.id;
    if (again) return [];
    this.sent.set(agentId, list.filter((s) => !s.next));
    return list.filter((s) => s.next).map(({ callId }) => ({ type: "message.arrived", toolUseId: callId }));
  }

  /** Null = it goes to nobody the main agent started. */
  private readSend(given: Input, callId: string | undefined): { name: string; input: Input } | null {
    const { to, message } = given;
    if (typeof to !== "string" || typeof message !== "string" || message.trim() === "") return null;
    const helper = this.find(to);
    if (helper === null) return null;
    let starts = callId === undefined ? undefined : this.asStarts.get(callId);
    if (starts === undefined) {
      starts = !this.working.has(to);
      if (callId !== undefined) {
        this.asStarts.set(callId, starts);
        if (!starts) this.sent.set(to, [...(this.sent.get(to) ?? []), { callId, input: given, taken: false, next: false }]);
      }
    }
    if (starts) return { name: "Agent", input: this.start(to, given)! };
    return { name: SEND, input: { to, agent: helper.name, message } };
  }

  private start(agentId: string, { summary, message }: Input): Input | null {
    const helper = this.find(agentId);
    if (helper === null || typeof message !== "string") return null;
    const short = typeof summary === "string" && summary.trim() !== "" ? summary.trim() : message.trim().split("\n")[0]!.slice(0, 120);
    return { subagent_type: helper.name, description: short, prompt: message, wakes: agentId };
  }
}
