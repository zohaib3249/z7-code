import { emitSafely, type ChatBus } from "./bus.ts";
import type { TextTarget } from "./itemsFromProvider.ts";
import type { ChatStore } from "./store.ts";
import type { ItemStatus, StreamingText } from "./types.ts";

export const FLUSH_MS = 2_000;

interface Entry {
  target: TextTarget;
  text: string;
  timer: NodeJS.Timeout | undefined;
}

/**
 * The one owner of text that is still being written. Every chunk goes out on the bus at once; the
 * database gets the text at most every 2 s and at the end (each save is an event-log row). A crash
 * loses at most the last 2 s.
 */
export class StreamBuffer {
  private readonly store: ChatStore;
  private readonly bus: ChatBus;
  private readonly entries = new Map<string, Entry>();

  constructor(store: ChatStore, bus: ChatBus) {
    this.store = store;
    this.bus = bus;
  }

  append(target: TextTarget, text: string): void {
    let entry = this.entries.get(target.id);
    if (!entry) {
      // The item goes out first, so a client knows what the first chunk belongs to.
      this.save(target, "running", "");
      entry = { target, text: "", timer: undefined };
      this.entries.set(target.id, entry);
    }
    const offset = entry.text.length;
    entry.text += text;
    entry.timer ??= this.saveLater(entry);
    emitSafely(this.bus, "delta", { threadId: target.threadId, itemId: target.id, offset, text });
  }

  /** The item's final save. `text` = Claude's full text; without it, what was streamed. Throws if the save fails; call again. */
  finish(target: TextTarget, status: ItemStatus, text?: string): void {
    const entry = this.entries.get(target.id);
    clearTimeout(entry?.timer);
    if (entry) entry.timer = undefined;
    this.save(target, status, text ?? entry?.text ?? "");
    this.entries.delete(target.id);
  }

  /** Text on its way right now, including what is not saved yet. For snapshots and reconnects. */
  streaming(threadId: string): StreamingText[] {
    return [...this.entries.values()].filter((e) => e.target.threadId === threadId).map((e) => ({ id: e.target.id, text: e.text }));
  }

  /** Save what is on its way, still unfinished. For shutdown. */
  flush(): void {
    for (const entry of this.entries.values()) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
      this.save(entry.target, "running", entry.text);
    }
  }

  private saveLater(entry: Entry): NodeJS.Timeout {
    const timer = setTimeout(() => {
      entry.timer = undefined;
      try {
        this.save(entry.target, "running", entry.text);
      } catch (err) {
        // The next chunk schedules another try, and the end of the item saves it all.
        console.error(`could not save streaming text of ${entry.target.id}`, err);
      }
    }, FLUSH_MS);
    timer.unref?.();
    return timer;
  }

  private save(target: TextTarget, status: ItemStatus, text: string): void {
    this.store.upsertItem({ ...target, status, text, payload: {} });
  }
}
