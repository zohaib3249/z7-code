import { useEffect, useState } from "react";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";

interface Words {
  title: string;
  text: string;
}

/** Claude writes the title and the text from the commits. What stood there can come back. */
export function WriteWords({ client, threadId, repo, branch, base, connected, now, take }: { client: WsClient; threadId: string; repo: string; branch: string; base: string; connected: boolean; now: Words; take: (words: Words) => void }) {
  const write = useOnce();
  // It goes on when the page is left meanwhile.
  const [asked, setAsked, forget] = useKept<string | null>(`pull:${threadId}:${repo}:${branch}:writes`, null);
  const { data, refresh } = useAnswer(client, "pull.written", { threadId, repo, branch }, ["jobs"]);
  const [before, setBefore] = useState<Words | null>(null);
  const job = asked !== null && data?.job?.id === asked ? data.job : null;
  const done = job?.status === "done" ? job.result : null;
  useEffect(() => {
    if (done === null) return;
    setBefore(now);
    take(done);
    setAsked(null);
    forget();
    // Only when it is done, not when something is typed.
  }, [done]);
  const busy = write.busy || (asked !== null && job?.status !== "failed" && done === null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        disabled={busy || !connected}
        onClick={() =>
          write.run(async (commandId) => {
            setBefore(null);
            const { id } = await client.request("pull.write", { threadId, repo, branch, base, commandId });
            setAsked(id);
            refresh();
          })
        }
      >
        {busy ? "Claude is writing…" : "Let Claude write it"}
      </Button>
      {before && (
        <Button
          look="quiet"
          onClick={() => {
            take(before);
            setBefore(null);
          }}
        >
          Put back what was there
        </Button>
      )}
      <ErrorText>{write.error ?? (job?.status === "failed" ? (job.error ?? "It could not be written. Try again.") : null)}</ErrorText>
    </div>
  );
}
