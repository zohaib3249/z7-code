import type { ClientMsg, ServerMsg, SubId, SubMsg } from "../../../shared/protocol.ts";
import { INTERNAL_ERROR_MESSAGE, type MethodRegistry } from "./methods.ts";
import { parseClientMsg } from "./parse.ts";
import type { OpenSubscription, Subscription, Topics } from "./subscription.ts";

/** The part of a `ws` WebSocket we use; tests pass a fake. */
export interface SocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface ConnectionOptions {
  methods: MethodRegistry;
  topics?: Topics;
  /** Is it our own page? Only asked when something is wanted that no other program may do. */
  fromPage?: boolean | (() => Promise<boolean>);
  /** It is a paired device of the user, not this computer. */
  fromDevice?: boolean;
  /** Send `hb` after this long without any write. Proxies drop sockets idle ~60 s. */
  heartbeatMs?: number;
}

const OPEN = 1;
export const HEARTBEAT_MS = 20_000;
/** WebSocket close code "unsupported data". */
export const CLOSE_BAD_FRAME = 1003;
/** A subscriber this far behind is ended with `overflow`; the client resubscribes from its cursor. */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
export const TOPIC_UNAVAILABLE_MESSAGE = "This part of the app isn't available on this server. Reload the page.";

/**
 * One browser tab's socket. Closing it ends only its subscriptions and requests;
 * runs belong to the run manager and never depend on a socket.
 */
export class Connection {
  private readonly socket: SocketLike;
  private readonly heartbeatMs: number;
  private readonly methods: MethodRegistry;
  private readonly topics: Topics;
  private readonly fromPage: boolean | (() => Promise<boolean>);
  private readonly fromDevice: boolean;
  private readonly subs = new Map<SubId, Subscription>();
  private idle: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(socket: SocketLike, opts: ConnectionOptions) {
    this.socket = socket;
    this.methods = opts.methods;
    this.topics = opts.topics ?? {};
    this.fromPage = opts.fromPage ?? false;
    this.fromDevice = opts.fromDevice ?? false;
    this.heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
    this.armHeartbeat();
  }

  get isOpen(): boolean {
    return !this.closed && this.socket.readyState === OPEN;
  }

  send(msg: ServerMsg): void {
    this.sendRaw(JSON.stringify(msg));
  }

  private sendRaw(raw: string): void {
    if (!this.isOpen) return;
    // Re-arm before writing, so a failed write still waits a full interval (T3 socketHeartbeat.ts:36).
    this.armHeartbeat();
    this.socket.send(raw);
  }

  /**
   * Start measuring how far this socket falls behind, from now. A subscription calls it right after
   * its catch-up, so the snapshot it just queued (which may itself be many MB) is not counted.
   */
  backlog(): Backlog {
    return new Backlog(this.socket);
  }

  get subscriptionCount(): number {
    return this.subs.size;
  }

  /** Close with a code the client can act on; `reason` is short plain text (≤123 bytes). */
  closeWith(code: number, reason: string): void {
    this.close();
    this.socket.close(code, reason);
  }

  onMessage(data: unknown): void {
    if (this.closed) return;
    const msg = parseClientMsg(data);
    if (!msg) {
      this.closeWith(CLOSE_BAD_FRAME, "The app sent a message the server could not read. Reload the page.");
      return;
    }
    this.handle(msg);
  }

  /** Socket closed or errored: stop timers. Never touches runs. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle);
    for (const sub of this.subs.values()) sub.close();
    this.subs.clear();
  }

  private handle(msg: ClientMsg): void {
    switch (msg.t) {
      case "ping":
        this.send({ t: "pong", at: msg.at });
        return;
      case "req":
        void this.runRequest(msg);
        return;
      case "sub":
        this.openSub(msg);
        return;
      case "unsub":
        this.subs.get(msg.id)?.close();
        this.subs.delete(msg.id);
        return;
    }
  }

  /** One request → exactly one `res` (unless the socket closed meanwhile). */
  async runRequest(msg: Extract<ClientMsg, { t: "req" }>): Promise<void> {
    const out = await this.methods.call(msg.method, msg.params, this.fromPage, this.fromDevice);
    let raw: string;
    try {
      raw = JSON.stringify(out.ok ? { t: "res", id: msg.id, ok: true, result: out.result } : { t: "res", id: msg.id, ok: false, error: out.error });
    } catch (err) {
      // e.g. a BigInt or a cycle in the result: a bug, but the client still gets exactly one reply.
      console.error(`method ${msg.method} returned a result that can't be sent`, err);
      raw = JSON.stringify({ t: "res", id: msg.id, ok: false, error: { code: "internal", message: INTERNAL_ERROR_MESSAGE } } satisfies ServerMsg);
    }
    this.sendRaw(raw);
  }

  private openSub(msg: SubMsg): void {
    // Re-using an id replaces the old subscription (a client resubscribing after a gap).
    this.subs.get(msg.id)?.close();
    this.subs.delete(msg.id);
    const open = this.topics[msg.topic] as OpenSubscription | undefined;
    if (!open) {
      this.send({ t: "sub-end", sub: msg.id, reason: "error", message: TOPIC_UNAVAILABLE_MESSAGE });
      return;
    }
    let sub: Subscription | undefined;
    let endedEarly = false;
    sub = open(this, msg, () => {
      if (sub === undefined) endedEarly = true;
      else if (this.subs.get(msg.id) === sub) this.subs.delete(msg.id);
    });
    if (!endedEarly) this.subs.set(msg.id, sub);
  }

  private armHeartbeat(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.send({ t: "hb" }), this.heartbeatMs);
    this.idle.unref?.();
  }
}

/**
 * Overflow check for one subscription. Counts only what piled up after it started (the lowest
 * buffer level seen so far is the base), so a big catch-up frame is not held against it, while a
 * client that stops reading still crosses 8 MB of new backlog and is dropped.
 */
export class Backlog {
  private readonly socket: SocketLike;
  private low: number;

  constructor(socket: SocketLike) {
    this.socket = socket;
    this.low = socket.bufferedAmount;
  }

  isBackedUp(): boolean {
    const now = this.socket.bufferedAmount;
    if (now < this.low) this.low = now;
    return now - this.low > MAX_BUFFERED_BYTES;
  }
}
