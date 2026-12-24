import { EventEmitter } from "node:events";
import type { ChatEvent, ItemDelta } from "./types.ts";

/**
 * "event": a committed ChatEvent, emitted after COMMIT in the same tick, in seq order.
 * "delta": streaming text that is not stored (no seq).
 */
export interface ChatBusEvents {
  event: [ChatEvent];
  delta: [ItemDelta];
}

export type ChatBus = EventEmitter<ChatBusEvents>;

export function createChatBus(): ChatBus {
  const bus = new EventEmitter<ChatBusEvents>();
  // One listener pair per open subscription; there is no fixed cap.
  bus.setMaxListeners(0);
  return bus;
}

/**
 * Deliver to every listener even if one throws: a committed event must reach all subscribers,
 * and the writer must not see an error for a change that is already saved.
 */
export function emitSafely<K extends keyof ChatBusEvents>(bus: ChatBus, name: K, ...args: ChatBusEvents[K]): void {
  // rawListeners keeps the once() wrappers, so a once() listener removes itself after one call.
  for (const listener of bus.rawListeners(name) as Array<(...a: ChatBusEvents[K]) => void>) {
    try {
      listener(...args);
    } catch (err) {
      console.error(`chat bus "${String(name)}" listener failed`, err);
    }
  }
}
