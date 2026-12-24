import type { ToolCall } from "../types.ts";

const STARTS = new Set(["Agent", "Task"]);
/** Claude Code says who was started before that one does anything, so this is only for the moment in between. */
const WAIT_MS = 2000;

/**
 * Who started whom in one Claude process. A call only says which helper makes it. That each helper came from which
 * call Claude Code says once, when it starts; who made that call we saw when it was checked.
 */
export class Lineage {
  /** By call: who made it. Null = the chat's own agent. */
  private readonly calls = new Map<string, { id: string; name: string } | null>();
  /** Helper → the call that started it. */
  private readonly from = new Map<string, string>();
  private readonly count = new Map<string, number>();
  private inAnswer = 0;
  private waiting: (() => void)[] = [];
  private readonly waitMs: number;

  constructor(waitMs = WAIT_MS) {
    this.waitMs = waitMs;
  }

  started(helperId: string, callId: string): void {
    this.from.set(helperId, callId);
    for (const go of this.waiting.splice(0)) go();
  }

  newAnswer(): void {
    this.inAnswer = 0;
  }

  /** The call with what is known of who makes it. A start counts from here on, so that several at once can't slip through. */
  async place(call: ToolCall): Promise<ToolCall> {
    const starts = STARTS.has(call.tool);
    const { helperId: id, helper, callId } = call;
    if (id === undefined || helper === null) {
      if (starts && callId !== undefined) this.calls.set(callId, null);
      return call;
    }
    if (!this.from.has(id)) await this.wait(id);
    const startedBy = this.from.get(id);
    const placed = { ...call, above: this.above(id), ...(startedBy === undefined ? {} : { startedBy }) };
    if (!starts) return placed;
    if (callId !== undefined) this.calls.set(callId, { id, name: helper });
    const mine = this.count.get(id) ?? 0;
    this.count.set(id, mine + 1);
    this.inAnswer += 1;
    return { ...placed, before: { mine, inAnswer: this.inAnswer - 1 } };
  }

  refused({ helperId, before }: ToolCall): void {
    if (helperId === undefined || before === undefined) return;
    this.count.set(helperId, this.count.get(helperId)! - 1);
    this.inAnswer = Math.max(0, this.inAnswer - 1);
  }

  /** The nearest first, without the chat's own agent. Null = it is not known. */
  private above(id: string): string[] | null {
    const by = this.calls.get(this.from.get(id) ?? "");
    if (by === undefined) return null;
    if (by === null) return [];
    const more = this.above(by.id);
    return more && [by.name, ...more];
  }

  private async wait(id: string): Promise<void> {
    const end = Date.now() + this.waitMs;
    while (!this.from.has(id) && Date.now() < end) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([new Promise<void>((go) => this.waiting.push(go)), new Promise<void>((go) => (timer = setTimeout(go, end - Date.now())))]);
      clearTimeout(timer);
    }
  }
}
