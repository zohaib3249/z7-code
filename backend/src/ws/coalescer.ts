export interface DeltaFrame {
  id: string;
  offset: number;
  chunk: string;
}

export interface DeltaInput {
  itemId: string;
  offset: number;
  text: string;
}

export const DELTA_WINDOW_MS = 50;
export const DELTA_MAX_PENDING = 512;

/**
 * Batches streaming text per item for one subscription: within 50 ms, consecutive chunks of the same
 * item join into one frame that keeps the first offset. Flushes on the timer, at 512 pending chunks,
 * and when the caller flushes before an event (so deltas never arrive after the event that ends them).
 * Items keep their first-seen order. A chunk that does not continue the pending text of its item
 * (e.g. an offset-0 resend) flushes everything first, so offsets stay valid on the client.
 */
export class DeltaCoalescer {
  private readonly send: (frame: DeltaFrame) => void;
  private readonly windowMs: number;
  private readonly maxPending: number;
  private pending = new Map<string, DeltaFrame>();
  private count = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(send: (frame: DeltaFrame) => void, windowMs = DELTA_WINDOW_MS, maxPending = DELTA_MAX_PENDING) {
    this.send = send;
    this.windowMs = windowMs;
    this.maxPending = maxPending;
  }

  push(d: DeltaInput): void {
    const open = this.pending.get(d.itemId);
    if (open && open.offset + open.chunk.length === d.offset) {
      open.chunk += d.text;
    } else {
      if (open) this.flush();
      this.pending.set(d.itemId, { id: d.itemId, offset: d.offset, chunk: d.text });
    }
    this.count += 1;
    if (this.count >= this.maxPending) {
      this.flush();
      return;
    }
    if (!this.timer) this.timer = setTimeout(() => this.flush(), this.windowMs);
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.pending.size === 0) return;
    const frames = [...this.pending.values()];
    this.pending = new Map();
    this.count = 0;
    for (const f of frames) this.send(f);
  }

  /** Stop and drop anything pending (the subscription is gone or the socket is backed up). */
  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = new Map();
    this.count = 0;
  }
}
