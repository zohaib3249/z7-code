import type { DomainEvent, Project, Seq, ServerMsg, ShellSnapshot, Thread } from "../../../shared/protocol.ts";
import type { SubHandle, WsClient } from "./socket.ts";

export interface ShellData {
  projects: Project[];
  threads: Thread[];
}

export interface ShellState {
  status:
    | "loading"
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
  /** Frames of the running catch-up; null once it is done. */
  private held: Frame[] | null = [];
  private readonly listeners = new Set<() => void>();
  private readonly sub: SubHandle;

  constructor(client: Pick<WsClient, "subscribe">) {
    this.sub = client.subscribe({ topic: "shell" }, { cursor: () => this.lastSeq, onStart: () => this.start(), onFrame: (f) => this.onFrame(f) });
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

  private start(): void {
    this.held = [];
    this.set({ status: this.state.data ? "syncing" : "loading", message: null });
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
