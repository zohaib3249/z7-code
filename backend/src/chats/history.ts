import { AppError } from "../lib/errors.ts";

/** Opening window of a chat: the last 10 user turns, at most 1 MiB (T3 threadHistoryPaging.ts:28-34). */
export const HISTORY_MAX_USER_TURNS = 10;
export const HISTORY_MAX_BYTES = 1_048_576;

/** A chat with no more steps than this is sent at once. */
export const OPEN_WHOLE = 300;
/** Of a longer one this many messages and steps of the main agent come first, and the page can be read. */
export const OPEN_FIRST = 120;
/** The others follow in parts of this many steps. */
export const REST_STEPS = 400;

/** Reconnect replay limits; beyond them a fresh snapshot is cheaper (T3 ThreadStream.ts:33-35). */
export const REPLAY_MAX_EVENTS = 128;
export const REPLAY_MAX_BYTES = 1_048_576;

/** Of a chat that works, most missed events are about the same few things. Up to so many things each is sent once, as it is now. */
export const LATEST_MAX_THINGS = 1_000;
export const LATEST_MAX_BYTES = 4 * 1_048_576;

const CURSOR_MAX_LENGTH = 200;

/** Opaque cursor: "items with position < p are older". */
export function encodeHistoryCursor(position: number): string {
  return Buffer.from(JSON.stringify({ v: 1, p: position }), "utf8").toString("base64url");
}

export function decodeHistoryCursor(cursor: string): number {
  const bad = () => new AppError("bad_request", "The link to older messages in this chat is out of date. Reopen the chat and scroll up again.");
  if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > CURSOR_MAX_LENGTH) throw bad();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw bad();
  }
  const p = (parsed as { v?: unknown; p?: unknown } | null)?.p;
  if ((parsed as { v?: unknown }).v !== 1 || typeof p !== "number" || !Number.isSafeInteger(p) || p < 0) throw bad();
  return p;
}

export interface ReplayStats {
  /** Events in (afterSeq, high] for this subscription. */
  count: number;
  /** Their stored JSON size in bytes. */
  bytes: number;
  /** Events at or below this seq were deleted by pruning. */
  prunedThrough: number;
  /** The thread was created after the client's cursor (or recreated): replay can't build it. */
  hasCreate: boolean;
}

/** `latest` = of each thing that changed only the last event. */
export type ResumePlan = { mode: "replay" | "latest" | "snapshot" };

/**
 * Replay the missed events, or send a fresh snapshot? (T3 decideThreadResume + ws.ts:1676-1738)
 * `afterSeq === high` → replay of nothing: an idle chat's cursor sits at the head.
 * `latest` = how much is left when each thing comes once; only counted when it matters.
 */
export function decideThreadResume(i: { afterSeq?: number; high: number; stats: ReplayStats | null; latest?: () => Pick<ReplayStats, "count" | "bytes"> }): ResumePlan {
  if (i.afterSeq === undefined || i.stats === null) return { mode: "snapshot" };
  if (i.afterSeq > i.high) return { mode: "snapshot" }; // DB reset or restored under the client
  if (i.afterSeq < i.stats.prunedThrough) return { mode: "snapshot" }; // missed events are gone
  if (i.stats.hasCreate) return { mode: "snapshot" };
  if (i.stats.count <= REPLAY_MAX_EVENTS && i.stats.bytes <= REPLAY_MAX_BYTES) return { mode: "replay" };
  const latest = i.latest?.();
  return { mode: latest && latest.count <= LATEST_MAX_THINGS && latest.bytes <= LATEST_MAX_BYTES ? "latest" : "snapshot" };
}
