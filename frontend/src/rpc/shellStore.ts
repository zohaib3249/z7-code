import type { DomainEvent, Project, Seq, ServerMsg, ShellSnapshot, Thread } from "../../../shared/protocol.ts";
import type { Held } from "./kept.ts";
import type { SubHandle, WsClient } from "./socket.ts";

export interface ShellData {
  projects: Project[];
  threads: Thread[];
}

export interface ShellState {
  status:
    | "loading"
    /** Shown as this device kept it from the last visit. Nobody knows yet what is new. */
    | "kept"
    /** Shown from before; missed changes are on their way. */
    | "syncing"
    | "live"
    | "error";
  /** Set for `error`; for the user. */
  message: string | null;
  data: ShellData | null;
}

type Frame = Extract<ServerMsg, { t: "snapshot" | "event" }>;

/** The list of repos and chats, kept equal to the server's. Works like `ThreadStore`, without streamed text. */
export class ShellStore {
  private state: ShellState = { status: "loading", message: null, data: null };
  /** Last event contained in `state.data`. */
  private lastSeq: Seq | undefined;
  /** The start of the server `lastSeq` is from, and that of the running catch-up. */
  private boot: string | null = null;
  private starting = "";
  /** Frames of the running catch-up; null once it is done. */
  private held: Frame[] | null = [];
  private readonly listeners = new Set<() => void>();
  private readonly sub: SubHandle;

  constructor(client: Pick<WsClient, "subscribe">, kept: Held<ShellData> | null = null) {
    this.show(kept);
    this.sub = client.subscribe({ topic: "shell" }, { cursor: (boot) => (this.boot === boot ? this.lastSeq : undefined), onStart: (boot) => this.start(boot), onFrame: (f) => this.onFrame(f) });
  }

  /** What to draw first the next time. Null = nothing that is known to be so. */
  toKeep(): Held<ShellData> | null {
    const { status, data } = this.state;
    return status === "live" && data && this.boot !== null && this.lastSeq !== undefined ? { boot: this.boot, seq: this.lastSeq, data } : null;
  }

  getState = (): ShellState => this.state;

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  close(): void {
    this.sub.close();
    this.listeners.clear();
  }

  private show(kept: Held<ShellData> | null): void {
    if (!kept) return;
    this.boot = kept.boot;
    this.lastSeq = kept.seq ?? undefined;
    this.state = { status: "kept", message: null, data: kept.data };
  }

  private start(boot: string): void {
    this.held = [];
    this.starting = boot;
    this.set({ status: this.state.status === "kept" ? "kept" : this.state.data ? "syncing" : "loading", message: null });
  }

  private onFrame(f: Extract<ServerMsg, { sub: string }>): void {
    switch (f.t) {
      case "snapshot":
      case "event":
        if (this.held) this.held.push(f);
        else this.apply([f]);
        return;
      case "synced": {
        const held = this.held ?? [];
        this.held = null;
        this.apply(held, f.seq);
        return;
      }
      case "sub-end":
        if (f.reason === "overflow") return this.sub.restart();
        this.set({ status: "error", message: f.message ?? null });
    }
  }

  /** `through` = the catch-up is complete up to this event. */
  private apply(frames: Frame[], through?: Seq): void {
    let { data } = this.state;
    let seq = this.lastSeq;
    for (const f of frames) {
      if (f.t === "snapshot") {
        const { projects, threads } = f.data as ShellSnapshot;
        data = { projects, threads };
        seq = f.seq;
      } else if (seq === undefined || f.seq > seq) {
        seq = f.seq;
        if (data) data = reduce(data, f.event);
      }
    }
    if (through !== undefined) this.boot = this.starting;
    this.lastSeq = through === undefined ? seq : Math.max(seq ?? 0, through);
    this.set({ status: "live", message: null, data });
  }

  private set(patch: Partial<ShellState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }
}

function reduce(data: ShellData, e: DomainEvent): ShellData {
  switch (e.type) {
    case "project.upserted":
      return { ...data, projects: e.payload.deletedAt ? without(data.projects, e.payload.id) : put(data.projects, e.payload) };
    case "thread.upserted":
      return { ...data, threads: put(data.threads, e.payload) };
    case "thread.deleted":
      return { ...data, threads: without(data.threads, e.threadId) };
    default:
      return data; // from a newer server, or not about the list
  }
}

const without = <T extends { id: string }>(list: T[], id: string) => list.filter((x) => x.id !== id);

function put<T extends { id: string }>(list: T[], next: T): T[] {
  const at = list.findIndex((x) => x.id === next.id);
  return at >= 0 ? list.with(at, next) : [...list, next];
}
