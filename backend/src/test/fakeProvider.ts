import { EventEmitter } from "node:events";
import type { Addition, Provider, ProviderEvent, ProviderSession, SessionOptions, TurnInput } from "../providers/types.ts";
import { until } from "./fakeClaude.ts";

/** A session the test drives by hand: `emit(...)` what Claude would say, `complete()` the turn. */
export class FakeSession extends EventEmitter<{ event: [ProviderEvent]; exit: [] }> implements ProviderSession {
  readonly threadId: string;
  readonly key: string;
  readonly opts: SessionOptions;
  readonly turns: TurnInput[] = [];
  /** The turn being answered. */
  current: TurnInput | null = null;
  closed = false;

  constructor(opts: SessionOptions, key: string) {
    super();
    this.opts = opts;
    this.threadId = opts.threadId;
    this.key = key;
  }

  send(turn: TurnInput): void {
    if (this.closed) throw new Error("closed");
    if (this.current) throw new Error("two turns at once in one session");
    this.current = turn;
    this.turns.push(turn);
    this.emit("event", { type: "session.ready", nativeSessionId: this.opts.nativeSessionId, model: "fake", permissionMode: "default" });
  }

  /** What was put into the answer. */
  readonly added: Addition[] = [];
  /** Helpers work beside the main agent. */
  busy = false;
  add(what: Addition): boolean {
    if (this.closed || !this.current || !this.busy) return false;
    this.added.push(what);
    return true;
  }

  say(text: string, id = "m1"): void {
    this.emit("event", { type: "text.delta", itemId: `${id}:text:0`, text });
  }

  /** Finish the message and the turn. */
  complete(text: string, id = "m1"): void {
    this.emit("event", { type: "message.done", itemId: `${id}:text:0`, text });
    this.end({ status: "completed" });
  }

  end(how: Omit<Extract<ProviderEvent, { type: "turn.done" }>, "type" | "turnId">): void {
    const turn = this.current;
    if (!turn) throw new Error("no turn to end");
    this.current = null;
    this.emit("event", { type: "turn.done", turnId: turn.turnId, ...how });
  }

  /** What the user answered. */
  readonly answers: [string, boolean, string?][] = [];
  interrupts = 0;
  /** What Claude does when asked to stop; null = it ignores it. */
  onInterrupt: (() => void) | null = () => this.end({ status: "failed" });
  private readonly asked = new Set<string>();

  /** Ask the user for permission. */
  askFor(requestId: string, tool = "Bash", input: Record<string, unknown> = { command: "touch x" }, extra: { blockedPath?: string; helper?: string } = {}): void {
    this.asked.add(requestId);
    this.emit("event", { type: "approval.requested", requestId, tool, input, blockedPath: null, cwd: this.opts.cwd, helper: null, ...extra });
  }

  /** What an answered question went on with. */
  readonly inputs: Record<string, unknown>[] = [];
  answer(requestId: string, allow: boolean, text?: string, input?: Record<string, unknown>): boolean {
    if (!this.asked.delete(requestId)) return false;
    if (input) this.inputs.push(input);
    this.answers.push(text === undefined ? [requestId, allow] : [requestId, allow, text]);
    return true;
  }

  private withdraw(): void {
    for (const requestId of this.asked) this.emit("event", { type: "approval.closed", requestId });
    this.asked.clear();
  }

  async interrupt(): Promise<void> {
    this.interrupts += 1;
    this.withdraw();
    this.onInterrupt?.();
  }

  /** The process is gone. */
  die(): void {
    this.closed = true;
    this.emit("exit");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.withdraw();
    await new Promise((r) => setTimeout(r, 5));
    this.closed = true;
    this.emit("exit");
  }
}

export class FakeProvider implements Provider {
  readonly id = "claude";
  readonly sessions: FakeSession[] = [];
  /** Set to make the next opens fail or wait. */
  beforeOpen: ((opts: SessionOptions, signal?: AbortSignal) => void | Promise<void>) | null = null;

  sessionKey(o: SessionOptions): string {
    return JSON.stringify([o.model, o.mode, o.interactionMode, o.cwd, o.repoSettings]);
  }

  async openSession(opts: SessionOptions, signal?: AbortSignal): Promise<ProviderSession> {
    await this.beforeOpen?.(opts, signal);
    if (this.sessions.some((s) => s.threadId === opts.threadId && !s.closed)) throw new Error("two processes for one chat");
    const session = new FakeSession(opts, this.sessionKey(opts));
    this.sessions.push(session);
    return session;
  }

  /** Wait until a session is answering this text, also with something of ours in front of it. */
  async answering(text: string): Promise<FakeSession> {
    const find = () => this.sessions.find((s) => !s.closed && (s.current?.text === text || s.current?.text.endsWith(`\n\n${text}`)));
    await until(() => find() !== undefined, `Claude gets "${text}"`, 10_000);
    return find()!;
  }
}
