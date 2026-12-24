import type { SubEndReason, SubMsg } from "../../../shared/protocol.ts";
import type { ChatBus } from "../chats/bus.ts";
import { decideThreadResume } from "../chats/history.ts";
import { SHELL_EVENT_TYPES, type ChatStore } from "../chats/store.ts";
import type { ChatEvent } from "../chats/types.ts";
import type { Backlog, Connection } from "./connection.ts";
import type { Subscription } from "./subscription.ts";
import { OVERFLOW_MESSAGE } from "./threadSubscription.ts";

export interface ShellSubDeps {
  store: ChatStore;
  bus: ChatBus;
}

export const SHELL_LOAD_FAILED_MESSAGE = "The list of projects and chats could not be loaded. Reload the page; if it keeps happening, restart Z7 Code.";

const SHELL_TYPES: ReadonlySet<string> = new Set(SHELL_EVENT_TYPES);

/**
 * The sidebar: projects + thread rows. Same order of work as the thread subscription
 * (listen → read high-water → snapshot or replay → synced → drain), no thread filter, no deltas.
 * The cursor is the same global seq.
 */
export function openShellSub(conn: Connection, msg: Extract<SubMsg, { topic: "shell" }>, deps: ShellSubDeps, ended: () => void): Subscription {
  const { store, bus } = deps;
  const { id, afterSeq } = msg;
  const buffered: ChatEvent[] = [];
  let caughtUp = false;
  let closed = false;
  let through = 0;
  let backlog: Backlog | undefined;

  const onEvent = (ev: ChatEvent) => {
    if (closed || !SHELL_TYPES.has(ev.type)) return;
    if (!caughtUp) {
      buffered.push(ev);
      return;
    }
    if (ev.seq <= through) return;
    if (backlog?.isBackedUp()) return end("overflow", OVERFLOW_MESSAGE);
    conn.send({ t: "event", sub: id, seq: ev.seq, event: ev });
    through = ev.seq;
  };

  function close() {
    if (closed) return;
    closed = true;
    bus.off("event", onEvent);
  }
  function end(reason: SubEndReason, message: string) {
    close();
    conn.send({ t: "sub-end", sub: id, reason, message });
    ended();
  }

  bus.on("event", onEvent);

  try {
    const high = store.highWater();
    const plan = decideThreadResume({ afterSeq, high, stats: afterSeq === undefined ? null : store.shellReplayStats(afterSeq, high) });
    if (plan.mode === "snapshot") {
      conn.send({ t: "snapshot", sub: id, seq: high, data: store.getShellSnapshot() });
    } else {
      for (const ev of store.shellEventsSince(afterSeq!, { through: high })) conn.send({ t: "event", sub: id, seq: ev.seq, event: ev });
    }
    through = high;
    conn.send({ t: "synced", sub: id, seq: high });
  } catch (err) {
    console.error("sidebar subscription failed to load", err);
    end("error", SHELL_LOAD_FAILED_MESSAGE);
    return { close };
  }
  backlog = conn.backlog();
  caughtUp = true;
  const pending = buffered.splice(0);
  for (const ev of pending) onEvent(ev);

  return { close };
}
