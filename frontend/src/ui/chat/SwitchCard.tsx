import { useEffect, useState } from "react";
import type { SwitchAsk } from "../../../../shared/auto.ts";
import { switchWords } from "../../logic/switch.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";

/** The agent suggests another agent or mode. The bar runs out, and then it goes on as it is; the card stays, so a later yes still counts. */
export function SwitchCard({ client, threadId, connected }: { client: WsClient; threadId: string; connected: boolean }) {
  const ask = useAnswer(client, "switch.get", { threadId }, ["auto"]).data?.ask ?? null;
  return ask && <Card key={ask.id} client={client} threadId={threadId} ask={ask} connected={connected} />;
}

function Card({ client, threadId, ask, connected }: { client: WsClient; threadId: string; ask: SwitchAsk; connected: boolean }) {
  // As it was when the card came: a later look at the same question must not start the bar anew.
  const [{ until, whole }] = useState(() => ({ until: performance.now() + ask.leftMs, whole: ask.leftMs }));
  const [left, setLeft] = useState(ask.leftMs);
  const answer = useAction();
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.max(0, until - performance.now())), 250);
    return () => clearInterval(timer);
  }, [until]);
  const words = switchWords(ask);
  const say = (yes: boolean) => void answer.run(() => client.request("switch.answer", { threadId, id: ask.id, yes }));
  const off = !connected || answer.phase !== "ready" || (left === 0 && !ask.late);
  return (
    <div className="mx-auto w-full max-w-(--chat-width) px-5">
      <section aria-label={words.title} className="overflow-hidden rounded-lg border border-line bg-card">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
          <div className="min-w-48 flex-1">
            <h2 className="text-base font-medium [overflow-wrap:anywhere]">{words.title}</h2>
            {ask.why && <p className="text-sm text-quiet [overflow-wrap:anywhere]">{ask.why}</p>}
            <p className="text-sm text-quiet tabular-nums">{ask.late ? words.late : words.after(Math.ceil(left / 1000))}</p>
          </div>
          <div className="flex gap-2">
            <Button disabled={off} onClick={() => say(false)}>
              {ask.late ? "Close" : words.no}
            </Button>
            <Button look="main" disabled={off} onClick={() => say(true)}>
              {words.yes}
            </Button>
          </div>
        </div>
        {answer.error && (
          <div className="px-4 pb-3">
            <ErrorText>{answer.error}</ErrorText>
          </div>
        )}
        {!ask.late && (
          <div aria-hidden className="h-1 bg-raised">
            <div className="h-full origin-left bg-main transition-transform duration-250 ease-linear" style={{ transform: `scaleX(${whole === 0 ? 0 : left / whole})` }} />
          </div>
        )}
      </section>
    </div>
  );
}
