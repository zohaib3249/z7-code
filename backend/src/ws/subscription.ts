import type { SubMsg } from "../../../shared/protocol.ts";
import type { Connection } from "./connection.ts";

export interface Subscription {
  /** Stop listening. Idempotent. Sends nothing. */
  close(): void;
}

/**
 * Opens one subscription. `ended` must be called when the subscription ends itself
 * (sub-end sent: not-found, overflow, error) so the connection forgets it.
 */
export type OpenSubscription<M extends SubMsg = SubMsg> = (conn: Connection, msg: M, ended: () => void) => Subscription;

export type Topics = {
  [K in SubMsg["topic"]]?: OpenSubscription<Extract<SubMsg, { topic: K }>>;
};
