import type { ChangedWhat } from "../../../shared/protocol.ts";

/** Changes that come close after each other are asked about at most this often, the last one always. */
const GAP_MS = 1_000;
/** A slow answer gets a longer pause after it, up to this. */
const MOST_GAP_MS = 4_000;
/** When the user comes back, an answer that is younger is good enough. */
const YOUNG_MS = 10_000;
/** An answer that takes longer may never come, so nothing waits for it any more. */
const STUCK_MS = 30_000;

/** Whether a change is about a question. `chat` = the one it asks about; null = it may be about any. */
export const isAbout = (what: ChangedWhat | null, chats: readonly string[] | undefined, about: readonly string[], chat: string | null): boolean => what !== null && about.includes(what) && (chats === undefined || chat === null || chats.includes(chat));
/** The chat a question is about, by what it is asked with. */
export function chatOf(params: unknown): string | null {
  const id = (params as { threadId?: unknown } | null)?.threadId;
  return typeof id === "string" ? id : null;
}

/**
 * When one question is asked again. The user's own act asks at once. For a change it waits until the running question is
 * answered and a pause is over, and until somebody sees it; however many changes came meanwhile, it is asked once.
 */
export class Asker {
  /** `own` = the user did something, or nothing is known yet. False = it could not be answered. */
  private readonly ask: (own: boolean) => Promise<boolean>;
  private readonly running = new Set<{ at: number }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wanted = false;
  private seen = true;
  private over = false;
  /** When the question that was answered last was asked. */
  private knownAt = -Infinity;
  private changeAt = -Infinity;
  private gap = GAP_MS;

  constructor(ask: (own: boolean) => Promise<boolean>) {
    this.ask = ask;
  }

  /** The user's own act, the first time, and after a lost connection. */
  now(): void {
    this.start(true);
  }

  /** What it is about is different now. */
  changed(): void {
    this.wanted = true;
    this.next();
  }

  /** Nobody asks for what nobody sees. */
  see(seen: boolean): void {
    this.seen = seen;
    this.next();
  }

  /** The user is back at the page: what nobody told of may have changed. */
  back(): void {
    if (this.running.size === 0 && Date.now() - this.knownAt > YOUNG_MS) this.wanted = true;
    this.next();
  }

  stop(): void {
    this.over = true;
    clearTimeout(this.timer);
  }

  private next(): void {
    clearTimeout(this.timer);
    if (!this.wanted || !this.seen || this.over) return;
    const now = Date.now();
    const free = Math.max(this.changeAt + this.gap, ...[...this.running].map((r) => r.at + STUCK_MS));
    if (free > now) this.timer = setTimeout(() => this.next(), free - now);
    else {
      this.changeAt = now;
      this.start(false);
    }
  }

  private start(own: boolean): void {
    if (this.over) return;
    clearTimeout(this.timer);
    this.wanted = false;
    const one = { at: Date.now() };
    this.running.add(one);
    void this.ask(own).catch(() => false).then((ok) => {
      this.running.delete(one);
      if (ok) this.knownAt = Math.max(this.knownAt, one.at);
      this.gap = Math.min(MOST_GAP_MS, Math.max(GAP_MS, 2 * (Date.now() - one.at)));
      this.next();
    });
  }
}

export interface OnWay<T> {
  /** How things stood when it was asked, see `Answers.mark`. */
  mark: string;
  answer: Promise<T>;
}
/**
 * One request for the same question of several places. One that is on its way is shared while nothing changed since it was
 * asked; the user's own act only shares what is asked in the same moment, as nobody tells of everything he does.
 */
export function sameOnWay(): <T>(key: string, mark: string, own: boolean, ask: () => Promise<T>) => OnWay<T> {
  const all = new Map<string, OnWay<unknown> & { now: boolean }>();
  return <T>(key: string, mark: string, own: boolean, ask: () => Promise<T>) => {
    const known = all.get(key);
    if (known && known.mark === mark && (known.now || !own)) return known as OnWay<T>;
    const one = { mark, now: true, answer: ask() };
    all.set(key, one);
    queueMicrotask(() => (one.now = false));
    const done = () => void (all.get(key) === one && all.delete(key));
    one.answer.then(done, done);
    return one;
  };
}
