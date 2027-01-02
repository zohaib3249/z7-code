import { clockIs } from "../../../shared/clock.ts";
import { hostIs } from "../logic/os.ts";
import {
  CLOSE_PROTOCOL_MISMATCH,
  PROTOCOL_VERSION,
  type ChangedWhat,
  type ClientMsg,
  type MethodName,
  type MethodParams,
  type MethodResult,
  type Seq,
  type ServerMsg,
  type SubMsg,
  type WireError,
} from "../../../shared/protocol.ts";

/** Ask for a sign of life after this long without a frame. */
const IDLE_MS = 5_000;
/** No frame this long after asking: the connection is dead, even if the browser doesn't know. */
const DEAD_MS = 15_000;
/** The same when the user just came back to the tab and is looking at it. */
const DEAD_AFTER_WAKE_MS = 5_000;
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 30_000;
/** Connected this long: the next loss is a new problem and is retried fast again. */
const STABLE_MS = 30_000;
/** Shorter breaks (sleep, another network, a restart) are over before anybody has to know. */
const AWAY_MS = 6_000;
/** A try that hangs this long is given up when the user comes back: it may be from before the network was there. */
const HANGS_MS = 2_000;

const DISCONNECTED_MESSAGE = "The connection to Z7 Code was lost before this finished. Check whether it worked, then try again.";
const OUTDATED_MESSAGE = "This page is from another version of Z7 Code. Reload the page, then try again.";
const CLOSED_MESSAGE = "This page has closed its connection. Reload the page, then try again.";

export type ConnectionStatus =
  | "connecting"
  | "open"
  /** Lost; it keeps trying by itself. */
  | "reconnecting"
  /** The page and the server are different versions. Only a reload helps. */
  | "outdated";

/** The part of the browser's WebSocket we use. */
export interface SocketLike {
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface WsClientOptions {
  /** Full address, for example `wss://host/ws`; the version is added. */
  url: string;
  createSocket?: (url: string) => SocketLike;
  /** Call back when the user returns or the network does. Returns how to stop. */
  onWake?: (wake: () => void) => () => void;
  /** 0 to 1, for spreading out retries. */
  random?: () => number;
}

/** A request the server refused, or that was cut off (`disconnected`). `message` is for the user. */
export class RequestError extends Error {
  readonly code: WireError["code"];
  constructor(error: WireError) {
    super(error.message);
    this.name = "RequestError";
    this.code = error.code;
  }
}

type SubFrame = Extract<ServerMsg, { sub: string }>;
type Topic = SubMsg extends infer T ? (T extends SubMsg ? Omit<T, "t" | "id" | "afterSeq"> : never) : never;

/** `chats` = only what is shown of these is different now; left out = anything may be. */
export type ChangeListener = (what: ChangedWhat | null, chats?: readonly string[]) => void;

export interface SubHandler {
  /** Last event this side has; undefined = send everything. Numbers only count for the start of the server (`boot`) they came from: after another one the database may be an older copy. */
  cursor(boot: string): Seq | undefined;
  /** A new catch-up begins; frames of the one before will not come any more. */
  onStart(boot: string): void;
  onFrame(frame: SubFrame): void;
}

export interface SubHandle {
  /** Catch up again from the cursor. */
  restart(): void;
  close(): void;
}

interface Pending {
  msg: Extract<ClientMsg, { t: "req" }>;
  resolve(result: unknown): void;
  reject(err: RequestError): void;
  /** Safe to send twice (it has a `commandId`). */
  repeatable: boolean;
  sent: boolean;
}

/** One connection to the server for the whole page. It reconnects by itself and picks up where it was. */
export class WsClient {
  private readonly url: string;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly random: () => number;
  private readonly stopWake: () => void;
  private readonly pending = new Map<string, Pending>();
  /** By the id of the current attempt: frames of an older attempt match nothing. */
  private readonly subs = new Map<string, Sub>();
  private readonly allSubs = new Set<Sub>();
  private readonly listeners = new Set<() => void>();
  private readonly changeListeners = new Set<ChangeListener>();
  private socket: SocketLike | null = null;
  private current: ConnectionStatus = "connecting";
  private closed = false;
  private nextId = 0;
  private failures = 0;
  private openedAt = 0;
  private triedAt = 0;
  private boot = "";
  private isAway = false;
  private awayTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private deadTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: WsClientOptions) {
    this.url = `${opts.url}?v=${PROTOCOL_VERSION}`;
    this.createSocket = opts.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.random = opts.random ?? Math.random;
    this.stopWake = (opts.onWake ?? browserWake)(() => this.wake());
    this.connect();
    this.countAway();
  }

  get status(): ConnectionStatus {
    return this.current;
  }

  /** Not connected for so long that what is shown can't be called live any more. `onStatus` tells of it too. */
  get away(): boolean {
    return this.isAway;
  }

  onStatus(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Something outside the chats changed. Null = connected again after a loss, so anything may have. */
  onChanged(listener: ChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /**
   * Waits for a connection if there is none. If the connection drops before the reply, a request with a
   * `commandId` is sent again; any other fails with `disconnected`.
   */
  request<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    return new Promise<unknown>((resolve, reject) => {
      if (this.closed) return reject(new RequestError({ code: "disconnected", message: CLOSED_MESSAGE }));
      if (this.current === "outdated") return reject(new RequestError({ code: "disconnected", message: OUTDATED_MESSAGE }));
      const id = this.makeId();
      const pending: Pending = { msg: { t: "req", id, method, params }, resolve, reject, repeatable: "commandId" in params, sent: false };
      this.pending.set(id, pending);
      if (this.current === "open") this.sendRequest(pending);
    }) as Promise<MethodResult<M>>;
  }

  subscribe(topic: Topic, handler: SubHandler): SubHandle {
    const sub: Sub = { topic, handler, id: null };
    this.allSubs.add(sub);
    if (this.current === "open") this.startSub(sub);
    return {
      restart: () => {
        if (this.allSubs.has(sub) && this.current === "open") this.startSub(sub);
      },
      close: () => {
        this.allSubs.delete(sub);
        this.endSub(sub);
      },
    };
  }

  /** Stop for good. */
  close(): void {
    this.closed = true;
    this.stopWake();
    this.disconnect();
    clearTimeout(this.retryTimer);
    clearTimeout(this.awayTimer);
    this.failPending(() => true, CLOSED_MESSAGE);
    this.allSubs.clear();
    this.listeners.clear();
    this.changeListeners.clear();
  }

  private connect(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.triedAt = Date.now();
    const socket = this.createSocket(this.url);
    this.socket = socket;
    socket.onmessage = (e) => this.onFrame(e.data);
    socket.onclose = (e) => this.lost(e.code);
    socket.onerror = () => {}; // `close` follows
    // Also covers a connection that never opens.
    this.expectFrame(DEAD_MS);
  }

  private onFrame(data: unknown): void {
    let msg: ServerMsg;
    try {
      msg = JSON.parse(String(data)) as ServerMsg;
    } catch (err) {
      console.error("unreadable frame from the server", err);
      return;
    }
    clearTimeout(this.deadTimer);
    this.deadTimer = undefined;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.ping(DEAD_MS), IDLE_MS);
    if (msg.t === "hello") {
      clockIs(msg.twelve === true);
      hostIs(msg.system);
      this.boot = msg.bootId;
      this.opened();
    }
    else if (msg.t === "res") this.settle(msg);
    else if (msg.t === "changed") this.tellChanged(msg.what, msg.chats);
    else if ("sub" in msg) {
      const sub = this.subs.get(msg.sub);
      if (msg.t === "sub-end" && sub) this.forgetId(sub);
      try {
        sub?.handler.onFrame(msg);
      } catch (err) {
        console.error("could not apply an update", err);
      }
    }
  }

  private tellChanged(what: ChangedWhat | null, chats?: readonly string[]): void {
    for (const listener of [...this.changeListeners]) listener(what, chats);
  }

  private opened(): void {
    const again = this.openedAt !== 0;
    this.openedAt = Date.now();
    clearTimeout(this.awayTimer);
    this.isAway = false;
    this.setStatus("open");
    for (const sub of this.allSubs) if (sub.id === null) this.startSub(sub);
    for (const p of this.pending.values()) if (!p.sent) this.sendRequest(p);
    if (again) this.tellChanged(null);
  }

  private settle(msg: Extract<ServerMsg, { t: "res" }>): void {
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new RequestError(msg.error));
  }

  private lost(code: number): void {
    const wasOpen = this.current === "open";
    this.disconnect();
    if (code === CLOSE_PROTOCOL_MISMATCH) {
      this.failPending(() => true, OUTDATED_MESSAGE);
      this.setStatus("outdated");
      return;
    }
    this.failPending((p) => p.sent && !p.repeatable, DISCONNECTED_MESSAGE);
    for (const p of this.pending.values()) p.sent = false;
    if (wasOpen && Date.now() - this.openedAt >= STABLE_MS) this.failures = 0;
    // The first retry is quick but spread out, so many tabs don't come back at the same instant.
    const wait = this.failures === 0 ? FIRST_RETRY_MS * (0.5 + this.random()) : Math.min(MAX_RETRY_MS, 1_000 * 2 ** (this.failures - 1));
    this.failures += 1;
    this.retryTimer = setTimeout(() => this.connect(), wait);
    if (wasOpen) this.countAway();
    this.setStatus("reconnecting");
  }

  private countAway(): void {
    this.awayTimer = setTimeout(() => {
      this.isAway = true;
      this.tellStatus();
    }, AWAY_MS);
  }

  /** Let go of the socket; whatever it still says is ignored. */
  private disconnect(): void {
    clearTimeout(this.idleTimer);
    clearTimeout(this.deadTimer);
    this.idleTimer = this.deadTimer = undefined;
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onmessage = socket.onclose = null;
    socket.close();
    for (const sub of this.allSubs) this.forgetId(sub);
  }

  private wake(): void {
    if (this.closed || this.current === "outdated") return;
    // A connection that died while the computer slept gives no sign of its own.
    if (this.current === "open") return this.ping(DEAD_AFTER_WAKE_MS);
    // Somebody is waiting for it now, so the tries after this one are quick again too.
    this.failures = 0;
    if (this.retryTimer === undefined && Date.now() - this.triedAt < HANGS_MS) return;
    this.disconnect();
    this.connect();
  }

  private ping(deadMs: number): void {
    clearTimeout(this.idleTimer); // the next one must not push this deadline back
    this.send({ t: "ping", at: Date.now() });
    this.expectFrame(deadMs);
  }

  /** Only set once a ping is really out: a browser slows timers of hidden tabs, and that must not end a good connection. */
  private expectFrame(ms: number): void {
    clearTimeout(this.deadTimer);
    this.deadTimer = setTimeout(() => this.lost(0), ms);
  }

  private startSub(sub: Sub): void {
    this.endSub(sub);
    sub.id = this.makeId();
    this.subs.set(sub.id, sub);
    sub.handler.onStart(this.boot);
    this.send({ t: "sub", id: sub.id, ...sub.topic, afterSeq: sub.handler.cursor(this.boot) } as SubMsg);
  }

  private endSub(sub: Sub): void {
    if (sub.id === null) return;
    this.send({ t: "unsub", id: sub.id });
    this.forgetId(sub);
  }

  private forgetId(sub: Sub): void {
    if (sub.id !== null) this.subs.delete(sub.id);
    sub.id = null;
  }

  private sendRequest(p: Pending): void {
    p.sent = true;
    this.send(p.msg);
  }

  private send(msg: ClientMsg): void {
    this.socket?.send(JSON.stringify(msg));
  }

  private failPending(which: (p: Pending) => boolean, message: string): void {
    for (const [id, p] of this.pending) {
      if (!which(p)) continue;
      this.pending.delete(id);
      p.reject(new RequestError({ code: "disconnected", message }));
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.current === status) return;
    this.current = status;
    this.tellStatus();
  }

  private tellStatus(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private makeId(): string {
    this.nextId += 1;
    return String(this.nextId);
  }
}

interface Sub {
  topic: Topic;
  handler: SubHandler;
  /** Null = not running on the server. */
  id: string | null;
}

function browserWake(wake: () => void): () => void {
  const onVisible = () => {
    if (document.visibilityState === "visible") wake();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", wake);
  window.addEventListener("focus", wake);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("online", wake);
    window.removeEventListener("focus", wake);
  };
}
