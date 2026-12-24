import { useEffect, useState } from "react";
import type { Run } from "../../../../shared/protocol.ts";
import { usedText } from "../../logic/tokens.ts";
import { chatHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, IconButton, Menu } from "../bits.tsx";
import { goTo, useAction } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { AnswerUsed } from "./Usage.tsx";

/** Copies, and says for a moment whether that worked. */
function useCopy(): { done: "copied" | "failed" | null; copy: (text: string) => void } {
  const [done, setDone] = useState<{ how: "copied" | "failed" } | null>(null);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  const copy = (text: string) => void Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setDone({ how: "copied" }), () => setDone({ how: "failed" }));
  return { done: done?.how ?? null, copy };
}
const WORDS = { copied: "Copied", failed: "Could not copy. Select the text instead" };

export function CopyText({ text, label = "Copy this message", className = "" }: { text: string; label?: string; className?: string }) {
  const { done, copy } = useCopy();
  return <IconButton icon={done === "copied" ? "check" : done === "failed" ? "close" : "copy"} label={done ? WORDS[done] : label} className={className} onClick={() => copy(text)} />;
}

/** Under an answer: copy it, go on from it in a second chat, and what it used. */
export function AnswerEnd({ client, run, said, mayFork }: { client: WsClient; run: Run; said: readonly string[]; mayFork: boolean }) {
  const { done, copy } = useCopy();
  const fork = useAction();
  const small = "size-7! pointer-coarse:size-10!";
  return (
    <div className="-ml-1.5 flex flex-wrap items-center gap-x-1">
      {said.length === 1 && <CopyText text={said[0]!} label="Copy this answer" className={small} />}
      {said.length > 1 && (
        <Menu
          label={done ? WORDS[done] : "Copy this answer"}
          className={small}
          items={[
            { text: "Copy final answer", onPick: () => copy(said.at(-1)!) },
            { text: "Copy whole answer", onPick: () => copy(said.join("\n\n")) },
          ]}
        >
          <Icon name={done === "copied" ? "check" : done === "failed" ? "close" : "copy"} />
        </Menu>
      )}
      {mayFork && said.length > 0 && <IconButton icon="fork" label={fork.phase === "ready" ? "Fork from here: a second chat that knows everything up to this answer" : "Making the second chat…"} className={small} disabled={fork.phase !== "ready"} onClick={() => void fork.run(async () => goTo(chatHref((await client.request("thread.fork", { threadId: run.threadId, runId: run.id })).threadId)))} />}
      {usedText(run) !== "" && <span className="ml-1.5 flex"><AnswerUsed client={client} run={run} /></span>}
      <ErrorText>{fork.error}</ErrorText>
    </div>
  );
}
