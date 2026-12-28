import { chatMark } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer, useMarkText } from "../hooks.ts";
import { PART, TONE } from "./AgentGraph.tsx";

/** Work went to another repo: said once in the chat, with how it stands now. */
export function Given({ client, threadId, part, text, connected, open }: { client: WsClient; threadId: string; part: string; text: string; connected: boolean; open: (threadId: string) => void }) {
  const there = useAnswer(client, "helpers.list", { threadId }, ["helpers"]).data?.parts.find((p) => p.threadId === part);
  const stop = useAction({ again: true });
  const textOf = useMarkText();
  const mark = there && chatMark(there);
  const works = there !== undefined && ["running", "waiting", "queued"].includes(there.runState);
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 text-sm text-quiet [overflow-wrap:anywhere]">
      <span className="mr-1.5">{text}</span>
      {mark && <span className={`mr-1.5 ${TONE[PART[mark.tone]]}`}>{textOf(mark)}</span>}
      {there && (
        <Button look="quiet" className="px-2! text-ink!" onClick={() => open(part)}>
          Open
        </Button>
      )}
      {works && (
        <Button look="quiet" className="px-2! text-ink!" disabled={!connected || stop.phase !== "ready"} title={`Stop the work in ${there.repo}. The rest goes on`} onClick={() => void stop.run(() => client.request("thread.stop", { threadId: part }))}>
          {stop.phase === "ready" ? "Stop" : "Stopping…"}
        </Button>
      )}
      <ErrorText>{stop.error}</ErrorText>
    </div>
  );
}
