import { useEffect } from "react";
import type { OpenIn, Thread } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";

const LOOK_MS = 10_000;
const LOOK_OPEN_MS = 3_000;

/** Who else has the Claude session of this chat open. Looking also brings what was said there into the chat. */
export function useOpenIn(client: WsClient, thread: Thread, running: boolean): { openIn: OpenIn | null; refresh: () => void } {
  const { data, refresh } = useAnswer(client, "sessions.look", thread.claudeSessionReady && thread.archivedAt === null && !running ? { threadId: thread.id } : null, []);
  const openIn = running || !thread.claudeSessionReady ? null : (data?.openIn ?? null);
  const waits = thread.runState === "queued";
  useEffect(() => {
    if (running) return;
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), openIn !== null || waits ? LOOK_OPEN_MS : LOOK_MS);
    return () => clearInterval(timer);
  }, [refresh, running, openIn, waits]);
  return { openIn, refresh };
}

const WHO: Record<OpenIn, string> = {
  terminal: "This session is open in your terminal.",
  program: "Another program has this session open.",
  writing: "Claude is still answering in this session, in the terminal or another program.",
};

export function OpenElsewhere({ client, threadId, openIn, connected, onDone }: { client: WsClient; threadId: string; openIn: OpenIn; connected: boolean; onDone: () => void }) {
  const copy = useAction({ again: true });
  return (
    <section aria-label="Open somewhere else" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-line px-3 py-2">
      <p className="min-w-56 flex-1 text-sm">
        <span className="font-medium">{WHO[openIn]}</span> <span className="text-quiet">Two at once would make Claude forget one side. {openIn === "writing" ? "What you send goes when it is done." : "What you send goes when you close it there."} A copy knows everything until now and goes on by itself.</span>
      </p>
      <Button
        disabled={copy.phase !== "ready" || !connected}
        onClick={() =>
          void copy.run(async () => {
            await client.request("sessions.copy", { threadId });
            onDone();
          })
        }
      >
        Go on in a copy
      </Button>
      <ErrorText>{copy.error}</ErrorText>
    </section>
  );
}
