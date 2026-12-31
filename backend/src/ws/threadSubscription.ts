import type { SubEndReason, SubMsg } from "../../../shared/protocol.ts";
import type { ChatBus } from "../chats/bus.ts";
import { decideThreadResume } from "../chats/history.ts";
import { shortEvent, shortStep } from "../chats/short.ts";
import type { ChatStore } from "../chats/store.ts";
import type { StreamBuffer } from "../chats/streamBuffer.ts";
import type { ChatEvent, ItemDelta, OpenThreadSnapshot } from "../chats/types.ts";
import { DeltaCoalescer } from "./coalescer.ts";
import type { Backlog, Connection } from "./connection.ts";
import type { Subscription } from "./subscription.ts";

export interface ThreadSubDeps {
  store: ChatStore;
  bus: ChatBus;
  stream: StreamBuffer;
  deltaWindowMs?: number;
}

export const THREAD_NOT_FOUND_MESSAGE = "This chat no longer exists. It may have been deleted in another tab. Pick another chat or start a new one.";
export const THREAD_LOAD_FAILED_MESSAGE = "This chat could not be loaded. Reload the page; if it keeps happening, restart Z7 Code.";
export const OVERFLOW_MESSAGE = "The connection fell behind. Catching up…";

/**
 * One open chat: catch-up (snapshot, or replay of missed events), then `synced`, then the live tail.
 * Listens BEFORE reading, buffers until catch-up is sent, then drops buffered seq <= high: no event
 * committed in between can be lost, and none is sent twice (T3 ws.ts:1672).
 */
export function openThreadSub(
  conn: Connection,
  msg: Extract<SubMsg, { topic: "thread" }>,
  deps: ThreadSubDeps,
  ended: () => void,
): Subscription {
  const { store, bus, stream } = deps;
  const { id, threadId, afterSeq } = msg;
  const buffered: ChatEvent[] = [];
  let caughtUp = false;
  let closed = false;
  let through = 0;
  let backlog: Backlog | undefined;
  const coalescer = new DeltaCoalescer(
    (d) => conn.send({ t: "delta", sub: id, target: "item", id: d.id, offset: d.offset, chunk: d.chunk }),
    deps.deltaWindowMs,
  );

  const onEvent = (ev: ChatEvent) => {
    if (closed || !("threadId" in ev) || ev.threadId !== threadId) return;
    if (!caughtUp) {
      buffered.push(ev);
      return;
    }
    if (ev.seq <= through) return;
    coalescer.flush(); // deltas first: the event may be the final text that ends them
    if (backlog?.isBackedUp()) return end("overflow", OVERFLOW_MESSAGE);
    conn.send({ t: "event", sub: id, seq: ev.seq, event: ev });
    through = ev.seq;
  };
  const onDelta = (d: ItemDelta) => {
    if (closed || !caughtUp || d.threadId !== threadId) return;
    if (backlog?.isBackedUp()) return end("overflow", OVERFLOW_MESSAGE);
    coalescer.push(d);
  };

  function close() {
    if (closed) return;
    closed = true;
    bus.off("event", onEvent);
    bus.off("delta", onDelta);
    coalescer.dispose();
  }
  function end(reason: SubEndReason, message: string) {
    close();
    conn.send({ t: "sub-end", sub: id, reason, message });
    ended();
  }

  // 1. listen first
  bus.on("event", onEvent);
  bus.on("delta", onDelta);

  // 2. read — synchronous node:sqlite, no await until the buffer is drained
  try {
    const high = store.highWater();
    const exists = store.getThread(threadId) !== null;
    const plan = exists
      ? decideThreadResume({ afterSeq, high, stats: afterSeq === undefined ? null : store.replayStats(threadId, afterSeq, high), latest: () => store.latestStats(threadId, afterSeq!, high) })
      : ({ mode: "snapshot" } as const);
    if (plan.mode === "snapshot") {
      const snap = store.openSnapshot(threadId); // of a long chat its newest messages; the page asks for older ones with thread.history
      if (!snap) {
        end("not-found", THREAD_NOT_FOUND_MESSAGE);
        return { close };
      }
      conn.send({ t: "snapshot", sub: id, seq: high, data: { ...snap, items: snap.items.map(shortStep), streaming: stream.streaming(threadId) } satisfies OpenThreadSnapshot });
    } else {
      // Capped at `high`: anything newer is in the buffer and is sent once, after `synced`.
      for (const ev of plan.mode === "latest" ? store.latestSince(threadId, afterSeq!, high) : store.eventsSince(threadId, afterSeq!, { through: high })) {
        conn.send({ t: "event", sub: id, seq: ev.seq, event: shortEvent(ev) });
      }
      // Text the client missed was never an event: send what is being written whole, from offset 0.
      for (const s of stream.streaming(threadId)) conn.send({ t: "delta", sub: id, target: "item", id: s.id, offset: 0, chunk: s.text });
    }
    through = high;
    conn.send({ t: "synced", sub: id, seq: high });
  } catch (err) {
    console.error(`thread subscription ${threadId} failed to load`, err);
    end("error", THREAD_LOAD_FAILED_MESSAGE);
    return { close };
  }
  backlog = conn.backlog();
  caughtUp = true;

  // 3. drain what arrived during the read (normally nothing: the read is synchronous)
  const pending = buffered.splice(0);
  for (const ev of pending) onEvent(ev);

  return { close };
}
