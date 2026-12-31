import { useState } from "react";
import type { Checkpoint, Run } from "../../../../shared/protocol.ts";
import type { Check, JobCard } from "../../logic/checked.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Bones, Button, Dialog, ErrorText } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { Icon } from "../icons.tsx";

export const PlusMinus = ({ plus, minus }: { plus: number; minus: number }) => (
  <span className="flex shrink-0 gap-2 font-mono text-xs">
    {plus > 0 && <span className="text-good">+{plus}</span>}
    {minus > 0 && <span className="text-bad">−{minus}</span>}
  </span>
);

const KIND = { tests: ["Tests", "the tests"], types: ["Types", "the types"], lint: ["Code style", "the code style"], build: ["Build", "the build"] } as const;
const plural = (c: Check) => c.kind === "tests" || c.kind === "types";
const words = (c: Check) => (c.result === "unclear" ? `Can’t tell whether ${KIND[c.kind][1]} passed` : c.kind === "types" || c.kind === "lint" ? `${KIND[c.kind][0]} ${c.result === "passed" ? (plural(c) ? "are fine" : "is fine") : plural(c) ? "have errors" : "has errors"}` : `${KIND[c.kind][0]} ${c.result}`);
const LOOKS = { passed: ["check", "text-good"], failed: ["close", "text-bad"], unclear: ["alert", "text-ask"] } as const;

/** What was tested, what was not, and where to look first. */
function Checked({ card, onOpen }: { card: JobCard; onOpen: () => void }) {
  const line = "grid grid-cols-[84px_minmax(0,1fr)] gap-x-3";
  return (
    <dl className="flex flex-col gap-1.5 pb-1">
      {card.checks.length > 0 && (
        <div className={line}>
          <dt>Tested</dt>
          <dd className="flex flex-col gap-1">
            {card.checks.map((c, i) => {
              const [icon, tone] = LOOKS[c.result === "none" ? "unclear" : c.result];
              return (
                <span key={i} className="flex min-w-0 items-center gap-2">
                  <Icon name={icon} size={14} className={`shrink-0 ${tone}`} />
                  <span className="shrink-0 text-ink">{words(c)}</span>
                  <span className="min-w-0 truncate font-mono text-xs" title={c.command}>
                    {c.command}
                  </span>
                </span>
              );
            })}
          </dd>
        </div>
      )}
      {card.missing.length > 0 && (
        <div className={line}>
          <dt>Not tested</dt>
          <dd className="text-ink [overflow-wrap:anywhere]">{card.missing.join(". ")}</dd>
        </div>
      )}
      {card.first.length > 0 && (
        <div className={line}>
          <dt>Look first</dt>
          <dd className="flex flex-col gap-1">
            {card.first.map((f) => (
              <span key={f.path} className="[overflow-wrap:anywhere]">
                <button type="button" onClick={onOpen} title={f.path} className="text-left text-ink underline decoration-edge underline-offset-4 hover:decoration-current">
                  {f.path.split("/").at(-1)}
                </button>{" "}
                {f.why}
              </span>
            ))}
          </dd>
        </div>
      )}
    </dl>
  );
}

/** What one answer changed, and a way to take it back. */
export function Changed({ client, run, files, card, connected, onOpen }: { client: WsClient; run: Run; files: Checkpoint["files"]; card: JobCard | "coming" | null; connected: boolean; onOpen: () => void }) {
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
    <div className="flex flex-col gap-1 border-t border-line pt-2 text-sm text-quiet">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button type="button" onClick={onOpen} className="flex min-h-8 items-center gap-2 hover:text-ink" title={files.map((f) => f.path).join("\n")}>
        {undone ? "Taken back: " : ""}
        {files.length === 1 ? files[0]!.path.split("/").at(-1) : `${files.length} files changed`}
        <PlusMinus plus={sum("additions")} minus={sum("deletions")} />
      </button>
      <Button look="quiet" className="px-2!" disabled={off} onClick={() => go("ask")}>
        {undo.phase !== "ready" ? "One moment…" : undone ? "Put back" : "Undo"}
      </Button>
    </div>
    {card && !undone && (card === "coming" ? <Bones lines={2} className="py-1" /> : <Checked card={card} onOpen={onOpen} />)}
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
