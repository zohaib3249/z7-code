import { useEffect, useState } from "react";
import type { JiraTicket } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Dialog, ErrorText, Pill, type PillTone, TextField } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";

export const PHASE: Record<JiraTicket["phase"], PillTone> = { todo: "quiet", doing: "busy", done: "good" };

/** Find a ticket by its number, a link to it, or words in it. `onPick` may throw: the reason is shown. */
export function TicketPicker({ client, onPick, onClose, busy, error }: { client: WsClient; onPick: (key: string) => void; onClose: () => void; busy: boolean; error: string | null }) {
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  return (
    <Dialog title="Connect a Jira ticket" onClose={onClose}>
      <div className="flex min-h-0 flex-col gap-3 p-4">
        <TextField autoFocus type="search" aria-label="Find a ticket" placeholder="Number, link or words, like APP-133" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <Found key={asked} client={client} asked={asked} waiting={asked !== typed.trim()} busy={busy} onPick={onPick} />
      </div>
    </Dialog>
  );
}

function Found({ client, asked, waiting, busy, onPick }: { client: WsClient; asked: string; waiting: boolean; busy: boolean; onPick: (key: string) => void }) {
  const { data, error } = useAnswer(client, "jira.find", { text: asked }, ["jira"]);
  return (
    <div aria-live="polite" className="flex h-[min(24rem,50vh)] flex-col gap-px overflow-y-auto">
      <p className="px-2 pb-1 text-sm text-quiet">{waiting || (!data && !error) ? "Looking…" : asked === "" ? "Your open tickets" : data?.tickets.length === 0 ? "No ticket found. Check the number, or try other words." : "Found"}</p>
      <ErrorText>{error}</ErrorText>
      {data?.tickets.map((t) => (
        <button key={t.key} type="button" disabled={busy} onClick={() => onPick(t.key)} className="flex min-h-12 items-center gap-3 rounded-md px-2 py-2 text-left enabled:hover:bg-hover disabled:opacity-60">
          <span className="flex min-w-0 flex-1 flex-col gap-px">
            <span className="[overflow-wrap:anywhere]">{t.title}</span>
            <span className="text-xs text-quiet">
              <span className="font-mono">{t.key}</span>
              {t.assignee && `, ${t.assignee}`}
            </span>
          </span>
          <Pill tone={PHASE[t.phase]}>{t.status}</Pill>
        </button>
      ))}
    </div>
  );
}
