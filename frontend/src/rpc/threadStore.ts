import type { Checkpoint, DomainEvent, HistoryPage, Item, OpenThreadSnapshot, Run, Seq, ServerMsg, Thread } from "../../../shared/protocol.ts";
import type { Held } from "./kept.ts";
import type { SubHandle, WsClient } from "./socket.ts";

export interface ThreadData {
  thread: Thread;
  /** Oldest first. */
  runs: Run[];
  /** In reading order. */
  items: Item[];
  checkpoints: Checkpoint[];
  /** For what is older than `items`; null = that is all. */
  cursor: string | null;
  /** This device kept only the newest messages. */
  cut?: true;
  /** The older ones are on their way by themselves. */
  rest?: true | undefined;
}

export interface ThreadState {
  status:
    | "loading"
    /** Shown as this device kept it from the last visit. Nobody knows yet what is new. */
    | "kept"
    /** Shown from before; missed changes are on their way. */
    | "syncing"
    | "live"
    /** The chat was deleted. */
    | "gone"
    | "error";
  /** Set for `gone` and `error`; for the user. */
  message: string | null;
  data: ThreadData | null;
}

const GONE_MESSAGE = "This chat was deleted. Pick another chat or start a new one.";

type Frame = Extract<ServerMsg, { t: "snapshot" | "event" | "delta" }>;

/** Raised while applying when a piece of text is missing here. */
class Gap extends Error {}

/**
 * One open chat, kept equal to the server's. Every change makes a new state object, so it fits
 * `useSyncExternalStore`. Catching up shows as one change, not as a replay.
 */
export class ThreadStore {
  private state: ThreadState = { status: "loading", message: null, data: null };
  /** Last event contained in `state.data`. */
  private lastSeq: Seq | undefined;
  /** The start of the server `lastSeq` is from, and that of the running catch-up. */
  private boot: string | null = null;
  private starting = "";
  /** Frames of the running catch-up; null once it is done. */
  private held: Frame[] | null = [];
  private readonly listeners = new Set<() => void>();
  private readonly sub: SubHandle;
  private readonly ask: (cursor: string) => Promise<HistoryPage>;
  /** The page of older messages that is on its way. */
  private coming: { cursor: string; done: Promise<void> } | null = null;
  private filling = false;
  private closed = false;

  constructor(client: Pick<WsClient, "subscribe" | "request">, threadId: string, kept: Held<ThreadData> | null = null) {
    this.show(kept);
    this.ask = (cursor) => client.request("thread.history", { threadId, cursor });
    this.sub = client.subscribe({ topic: "thread", threadId }, { cursor: (boot) => (this.boot === boot ? this.lastSeq : undefined), onStart: (boot) => this.start(boot), onFrame: (f) => this.onFrame(f) });
  }

  /** What to draw first the next time. Null = nothing that is known to be so. */
  toKeep(): Held<ThreadData> | null {
    const { status, data } = this.state;
    return status === "live" && data && this.boot !== null && this.lastSeq !== undefined ? { boot: this.boot, seq: this.lastSeq, data } : null;
  }

  getState = (): ThreadState => this.state;

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The next older messages. Asked for twice, they come once. */
  older = (): Promise<void> => {
    const cursor = this.state.data?.cursor;
    if (cursor == null) return Promise.resolve();
    if (this.coming?.cursor === cursor) return this.coming.done;
    const done = this.ask(cursor)
      .then((page) => this.addOlder(cursor, page))
      .finally(() => {
        if (this.coming?.done === done) this.coming = null;
      });
    this.coming = { cursor, done };
    return done;
  };

  /** A long chat opens with its newest messages, and the others come right behind, part by part. */
  private async fill(): Promise<void> {
    if (this.filling) return;
    this.filling = true;
    try {
      while (!this.closed && this.state.status === "live" && this.state.data?.rest) await this.older();
    } catch {
      // They come when the user scrolls up, or after the next connection.
      const { data } = this.state;
      if (data) this.set({ data: { ...data, rest: undefined } });
      this.missing = true;
    } finally {
      this.filling = false;
    }
  }
  /** `fill` was cut off. */
  private missing = false;

  /** Puts older messages in. `cursor` = what they were asked with: after a reconnect they no longer fit. */
  private addOlder(cursor: string, page: HistoryPage): void {
    const { data } = this.state;
    if (data?.cursor !== cursor) return;
    const [runs, items] = [new Set(data.runs.map((r) => r.id)), new Set(data.items.map((i) => i.id))];
    this.set({
      data: {
        ...data,
        // What is here already was kept up to date.
        items: [...page.items.filter((i) => !items.has(i.id)), ...data.items].sort((a, b) => a.position - b.position),
        runs: [...page.runs.filter((r) => !runs.has(r.id)), ...data.runs].sort((a, b) => a.ordinal - b.ordinal),
        cursor: page.historyCursor,
        rest: page.rest || undefined,
      },
    });
  }

  close(): void {
    this.closed = true;
    this.sub.close();
    this.listeners.clear();
  }

  private show(kept: Held<ThreadData> | null): void {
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
      case "delta":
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
        if (f.reason === "not-found") return this.end(f.message ?? GONE_MESSAGE);
        this.set({ status: "error", message: f.message ?? null });
    }
  }

  /** `through` = the catch-up is complete up to this event. */
  private apply(frames: Frame[], through?: Seq): void {
    let { data } = this.state;
    let seq = this.lastSeq;
    try {
      for (const f of frames) {
        if (f.t === "snapshot") {
          data = fromSnapshot(f.data as OpenThreadSnapshot);
          seq = f.seq;
        } else if (f.t === "delta") {
          if (data) data = addText(data, f);
        } else if (seq === undefined || f.seq > seq) {
          seq = f.seq;
          if (f.event.type === "thread.deleted") return this.end(GONE_MESSAGE);
          if (data) data = reduce(data, f.event);
        }
      }
    } catch (err) {
      if (!(err instanceof Gap)) throw err;
      // The cursor hasn't moved, so what these frames held comes again, with the text in progress as a whole.
      return this.sub.restart();
    }
    if (through !== undefined) this.boot = this.starting;
    this.lastSeq = through === undefined ? seq : Math.max(seq ?? 0, through);
    if (through !== undefined && this.missing) {
      this.missing = false;
      if (data?.cursor != null) data = { ...data, rest: true };
    }
    this.set({ status: "live", message: null, data });
    if (data?.rest) void this.fill();
  }

  private end(message: string): void {
    this.sub.close();
    this.set({ status: "gone", message });
  }

  private set(patch: Partial<ThreadState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }
}

function fromSnapshot({ thread, runs, items, checkpoints, streaming, historyCursor, rest }: OpenThreadSnapshot): ThreadData {
  const texts = new Map(streaming.map((s) => [s.id, s.text]));
  return { thread, runs, items: items.map((i) => (texts.has(i.id) ? { ...i, text: texts.get(i.id)! } : i)), checkpoints, cursor: historyCursor, ...(rest ? { rest: true as const } : {}) };
}

function reduce(data: ThreadData, e: DomainEvent): ThreadData {
  switch (e.type) {
    case "thread.upserted":
      return { ...data, thread: e.payload };
    case "run.upserted":
      return { ...data, runs: put(data.runs, e.payload, (r) => r.ordinal) };
    case "item.upserted":
      return { ...data, items: put(data.items, keepShownText(data.items, e.payload), (i) => i.position) };
    case "item.removed":
      return { ...data, items: data.items.filter((i) => i.id !== e.payload.id) };
    case "checkpoint.upserted":
      return { ...data, checkpoints: put(data.checkpoints, e.payload, () => 0) };
    default:
      return data; // from a newer server, or not about this chat
  }
}

/** A save during the answer can be older than the text already shown. The final save always wins. */
function keepShownText(items: Item[], next: Item): Item {
  if (next.status !== "running") return next;
  const shown = items.find((i) => i.id === next.id)?.text;
  return shown?.startsWith(next.text ?? "") ? { ...next, text: shown } : next;
}

function addText(data: ThreadData, d: Extract<ServerMsg, { t: "delta" }>): ThreadData {
  const item = data.items.find((i) => i.id === d.id);
  if (!item) throw new Gap();
  const shown = item.text ?? "";
  // Offset 0 is the text from its start: the first piece, or the whole after a reconnect.
  if (d.offset !== 0 && d.offset !== shown.length) throw new Gap();
  const text = d.offset === 0 ? d.chunk : shown + d.chunk;
  return { ...data, items: data.items.map((i) => (i === item ? { ...item, text } : i)) };
}

/** Replace by id, or insert at its place in the order. */
function put<T extends { id: string }>(list: T[], next: T, order: (t: T) => number): T[] {
  const at = list.findIndex((x) => x.id === next.id);
  if (at >= 0 && order(list[at]!) === order(next)) return list.with(at, next);
  // A message that waited may move behind one that went first.
  if (at >= 0) list = list.toSpliced(at, 1);
  let end = list.length;
  while (end > 0 && order(list[end - 1]!) > order(next)) end--;
  return list.toSpliced(end, 0, next);
}
