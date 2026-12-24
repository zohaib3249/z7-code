import { useState } from "react";
import type { Checkpoint, Run } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { useAction } from "../hooks.ts";

export const PlusMinus = ({ plus, minus }: { plus: number; minus: number }) => (
  <span className="flex shrink-0 gap-2 font-mono text-xs">
    {plus > 0 && <span className="text-good">+{plus}</span>}
    {minus > 0 && <span className="text-bad">−{minus}</span>}
  </span>
);

/** What one answer changed, and a way to take it back. */
export function Changed({ client, run, files, connected, onOpen }: { client: WsClient; run: Run; files: Checkpoint["files"]; connected: boolean; onOpen: () => void }) {
  const [overlaps, setOverlaps] = useState<string[] | null>(null);
  const undo = useAction({ again: true });
  const undone = run.undoneAt !== null;
  const go = (overlap: "ask" | "keep" | "undo") =>
    void undo.run(async () => {
      const r = await client.request("changes.undo", { threadId: run.threadId, runId: run.id, back: undone, overlap });
      setOverlaps(r.done ? null : r.overlaps);
    });
  const off = undo.phase !== "ready" || !connected;
  const sum = (key: "additions" | "deletions") => files.reduce((n, f) => n + f[key], 0);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 text-sm text-quiet">
      <button type="button" onClick={onOpen} className="flex min-h-8 items-center gap-2 hover:text-ink" title={files.map((f) => f.path).join("\n")}>
        {undone ? "Taken back: " : ""}
        {files.length === 1 ? files[0]!.path.split("/").at(-1) : `${files.length} files changed`}
        <PlusMinus plus={sum("additions")} minus={sum("deletions")} />
      </button>
      <Button look="quiet" className="px-2!" disabled={off} onClick={() => go("ask")}>
        {undo.phase !== "ready" ? "One moment…" : undone ? "Put back" : "Undo"}
      </Button>
      <ErrorText>{overlaps === null ? undo.error : null}</ErrorText>
      {overlaps !== null && (
        <Dialog title={undone ? "Some of these lines changed since" : "Some of these lines changed again since"} onClose={() => setOverlaps(null)}>
          <div className="flex min-h-0 flex-col gap-3 p-4">
            <p>{overlaps.length === 1 ? "This file was changed again in the same place, by you or by a later answer:" : "These files were changed again in the same places, by you or by a later answer:"}</p>
            <ul className="max-h-60 overflow-y-auto rounded-md bg-raised px-3 py-2 font-mono text-sm">
              {overlaps.map((f) => (
                <li key={f} className="[overflow-wrap:anywhere]">
                  {f}
                </li>
              ))}
            </ul>
            <p className="text-quiet">Everything else is {undone ? "put back" : "taken back"} either way.</p>
            <ErrorText>{undo.error}</ErrorText>
            <div className="flex flex-wrap gap-2">
              <Button look="main" disabled={off} onClick={() => go("keep")}>
                Leave {overlaps.length === 1 ? "this file" : "these files"} as {overlaps.length === 1 ? "it is" : "they are"}
              </Button>
              <Button disabled={off} onClick={() => go("undo")}>
                {undone ? "Put back" : "Undo"} the later changes in {overlaps.length === 1 ? "it" : "them"} too
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
