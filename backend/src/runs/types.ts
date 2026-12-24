import type { LaterMark } from "../../../shared/later.ts";
import type { Attachment, LineComment } from "../../../shared/work.ts";
import type { RunSource } from "../chats/types.ts";

export interface DispatchInput {
  /** Idempotency key: the same id is handled once. */
  commandId: string;
  threadId: string;
  text: string;
  attachments?: Attachment[];
  comments?: LineComment[];
  plan?: { itemId: string; version: number };
  /** It was planned before. */
  later?: LaterMark;
  source?: RunSource;
  continuationOfRunId?: string;
  /** Before everything that waits. */
  first?: boolean;
}

export type DispatchResult =
  | { kind: "started"; runId: string }
  /** `position` = how many messages are waiting, this one included. */
  | { kind: "queued"; runId: string; position: number }
  /** This command was already handled; `runId` is the run it made then. */
  | { kind: "replayed"; runId: string };
