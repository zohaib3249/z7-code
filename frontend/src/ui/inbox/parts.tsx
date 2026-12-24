import { useRef, type ReactNode } from "react";
import type { DecisionAnswer, DecisionRow } from "../../../../shared/protocol.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { useAction, useConnection } from "../hooks.ts";

export type Of<K extends DecisionRow["kind"]> = Extract<DecisionRow, { kind: K }>;
export interface Say {
  /** Sends the answer. The same answer again after a lost connection is the same one. */
  say: (answer: DecisionAnswer) => void;
  off: boolean;
  error: string | null;
}
export interface Props<K extends DecisionRow["kind"]> extends Say {
  d: Of<K>;
  client: WsClient;
}

/** One answer to one decision. `onDone` runs after it arrived. */
export function useSay(client: WsClient, d: DecisionRow, onDone: () => void): Say {
  const action = useAction();
  const connected = useConnection(client) === "open";
  const sent = useRef(new Map<string, string>());
  return {
    say: (answer) =>
      void action.run(async () => {
        const key = JSON.stringify(answer);
        const commandId = sent.current.get(key) ?? crypto.randomUUID();
        sent.current.set(key, commandId);
        await client.request("decision.answer", { commandId, id: d.id, answer });
        onDone();
      }),
    off: action.phase !== "ready" || !connected || d.status !== "open",
    error: action.error,
  };
}

export function Part({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-quiet">{title}</h3>
      {children}
    </section>
  );
}
export const Words = ({ children }: { children: string }) => <p className="text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{visible(children)}</p>;
export const LINK = "text-accent underline underline-offset-2";
export const Outside = ({ url, children }: { url: string | null; children: ReactNode }) =>
  url && /^https?:/.test(url) ? (
    <a href={url} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
    </a>
  ) : null;
