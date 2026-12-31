import type { Checkpoint, DomainEvent, HistoryPage, Item, OpenThreadSnapshot, Run, Seq, ServerMsg, Thread } from "../../../shared/protocol.ts";
import { beginning, isEnough, NOTHING } from "../logic/loaded.ts";
import type { Held } from "./kept.ts";
import type { SubHandle, WsClient } from "./socket.ts";

export interface ThreadData {
  thread: Thread;
  /** Oldest first. */
  runs: Run[];
  /** In reading order. */
  items: Item[];
  checkpoints: Checkpoint[];
  /** For what is older than `whole`; null = that is all. */
  cursor: string | null;
  /** Position from which on every step is here. 0 = all that the server has. */
  whole: number;
  /** Position from which on the chat is drawn. What is here from before that is only here because it is not finished. */
  from: number;
  /** Agents that are not in `items`, without what they were told and what they answered. */
  agents: Item[];
  /** This device kept only the newest messages. */
  cut?: true;
  /** Not all of the part that is drawn is here. The rest is on its way by itself. */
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

/** Between two parts of older messages, so the page can draw and be used. */
const PAUSE_MS = 30;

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
  /** Older messages that are on their way. */
  private coming: Promise<void> | null = null;
  /** Counts how often the chat came anew. */
  private round = 0;
  /** From before it came anew: shown until it comes again. */
  private readonly old = new Set<string>();
  /** Taken out of the chat while older ones are on their way. */
  private readonly removed = new Set<string>();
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
    this.fill();
    return () => this.listeners.delete(listener);
  };

  /** The next older messages, back to where an answer began. Asked for twice, they come once. */
  older = (): Promise<void> => {
    if (this.state.data?.cursor == null) return Promise.resolve();
    if (this.coming) return this.coming;
    const done = this.read().finally(() => {
      if (this.coming === done) this.coming = null;
    });
    this.coming = done;
    return done;
  };

  /** Shows them at once when all are here: with a part of them, what is told about an answer could be wrong. */
  private async read(): Promise<void> {
    const { round } = this;
    const pages: HistoryPage[] = [];
    // The user goes further up, or only what is missing of the part that is drawn comes.
    const further = !this.state.data!.rest;
    let { cursor } = this.state.data!;
    for (;;) {
      const page = await this.ask(cursor!);
      // After a new start they no longer fit.
      if (this.closed || round !== this.round || !this.state.data) return;
      pages.unshift(page);
      const data = this.withOlder(this.state.data, pages);
      const from = beginning(data);
      if (from !== null && (from < data.from || (from === data.from && !further) || data.whole === 0)) {
        this.old.clear();
        this.removed.clear();
        return this.set({ data: { ...data, from, rest: undefined } });
      }
      cursor = page.historyCursor;
      await new Promise((go) => setTimeout(go, PAUSE_MS));
      if (this.closed || round !== this.round) return;
    }
  }

  private withOlder(data: ThreadData, pages: readonly HistoryPage[]): ThreadData {
    // What is here already was kept up to date.
    const now = data.items.filter((i) => !this.old.has(i.id));
    const [runs, items] = [new Set(data.runs.map((r) => r.id)), new Set(now.map((i) => i.id))];
    const { historyCursor: cursor, rest } = pages[0]!;
    const older = pages.flatMap((p) => p.items);
    const whole = rest ? (older[0]?.position ?? data.whole) : 0;
    return {
      ...data,
      items: [...older.filter((i) => !items.has(i.id) && !this.removed.has(i.id)), ...now].sort((a, b) => a.position - b.position),
      runs: [...pages.flatMap((p) => p.runs).filter((r) => !runs.has(r.id)), ...data.runs].sort((a, b) => a.ordinal - b.ordinal),
      cursor,
      whole,
    };
  }

  /** What is missing of the part that is drawn comes by itself, but only while somebody looks at the chat. */
  private fill(): void {
    if (this.closed || this.listeners.size === 0 || this.state.status !== "live" || !this.state.data?.rest) return;
    const { round } = this;
    this.older().catch(() => {
      // It comes when the user scrolls up, or after the next connection.
      const { data } = this.state;
      if (data?.rest && round === this.round) this.set({ data: { ...data, rest: undefined } });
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
          data = this.anew(data, fromSnapshot(f.data as OpenThreadSnapshot));
          seq = f.seq;
        } else if (f.t === "delta") {
          if (data) data = addText(data, f);
        } else if (seq === undefined || f.seq > seq) {
          seq = f.seq;
          if (f.event.type === "thread.deleted") return this.end(GONE_MESSAGE);
          if (data) data = reduce(data, f.event);
          if (f.event.type === "item.upserted" || f.event.type === "item.removed") this.old.delete(f.event.payload.id);
          if (f.event.type === "item.removed" && this.coming) this.removed.add(f.event.payload.id);
        }
      }
    } catch (err) {
      if (!(err instanceof Gap)) throw err;
      // The cursor hasn't moved, so what these frames held comes again, with the text in progress as a whole.
      return this.sub.restart();
    }
    if (through !== undefined) this.boot = this.starting;
    this.lastSeq = through === undefined ? seq : Math.max(seq ?? 0, through);
    // What was cut off is asked for again after each new connection.
    if (data && !data.rest && (through !== undefined || data.from < this.state.data!.from) && !isEnough(data)) data = { ...data, rest: true };
    this.set({ status: "live", message: null, data });
    this.fill();
  }

  /** The server sent the newest part again, as too much was missed. What the user may be reading further up stays until it came again too. */
  private anew(was: ThreadData | null, now: ThreadData): ThreadData {
    this.round += 1;
    this.coming = null;
    this.old.clear();
    this.removed.clear();
    if (!was || this.state.status === "kept" || this.listeners.size === 0 || was.from >= now.from) return now;
    const here = new Set(now.items.map((i) => i.id));
    // All that is not finished came along, so one that is not among it is over.
    const old = was.items.filter((i) => !here.has(i.id) && i.status !== "running" && i.status !== "pending");
    for (const i of old) this.old.add(i.id);
    return { ...now, items: [...old, ...now.items].sort((a, b) => a.position - b.position), from: was.from, rest: true };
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

function fromSnapshot({ thread, runs, items, checkpoints, streaming, historyCursor, rest, from, agents }: OpenThreadSnapshot): ThreadData {
  const texts = new Map(streaming.map((s) => [s.id, s.text]));
  return { thread, runs, items: items.map((i) => (texts.has(i.id) ? { ...i, text: texts.get(i.id)! } : i)), checkpoints, cursor: historyCursor, whole: rest ? NOTHING : 0, from, agents, ...(rest ? { rest: true as const } : {}) };
}

function reduce(data: ThreadData, e: DomainEvent): ThreadData {
  switch (e.type) {
    case "thread.upserted":
      return { ...data, thread: e.payload };
    case "run.upserted":
      return { ...data, runs: put(data.runs, e.payload, (r) => r.ordinal) };
    case "item.upserted":
      return { ...data, items: put(data.items, keepShownText(data.items, e.payload), (i) => i.position), from: isAsked(e.payload) ? Math.min(data.from, e.payload.position) : data.from };
    case "item.removed":
      return { ...data, items: data.items.filter((i) => i.id !== e.payload.id) };
    case "checkpoint.upserted":
      return { ...data, checkpoints: put(data.checkpoints, e.payload, () => 0) };
    default:
      return data; // from a newer server, or not about this chat
  }
}

/** An agent from further back can ask the user something. Its place in the chat is there, so the chat is drawn from there on. */
const isAsked = (i: Item) => i.status === "pending" && i.parentItemId === null;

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
