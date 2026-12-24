import { useState, useSyncExternalStore } from "react";
import type { ChatDraft } from "../../logic/newChat.ts";
import { ticketHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { IconButton, Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { TicketPicker } from "./TicketPicker.tsx";

/** The ticket a new chat will be about, or the way to connect one. */
export function DraftTicket({ client, draft }: { client: WsClient; draft: ChatDraft }) {
  const { ticket, sending } = useSyncExternalStore(draft.onChange, draft.getState);
  const jira = useAnswer(client, "jira.get", {}, ["jira"]).data;
  const [picking, setPicking] = useState(false);
  if (ticket !== null) return <Chip key={ticket} client={client} ticket={ticket} remove={sending ? null : () => draft.change({ ticket: null })} />;
  if (!jira || jira.state === "none") return null;
  return (
    <>
      <button type="button" disabled={sending} onClick={() => setPicking(true)} className="self-start px-1 text-sm text-quiet underline decoration-edge underline-offset-3 hover:text-ink">
        Connect a Jira ticket
      </button>
      {picking && (
        <TicketPicker
          client={client}
          busy={false}
          error={null}
          onClose={() => setPicking(false)}
          onPick={(key) => {
            draft.change({ ticket: key });
            setPicking(false);
          }}
        />
      )}
    </>
  );
}

function Chip({ client, ticket, remove }: { client: WsClient; ticket: string; remove: (() => void) | null }) {
  const { data, error } = useAnswer(client, "jira.find", { text: ticket }, ["jira"]);
  const found = data?.tickets[0];
  return (
    <div className="flex max-w-full items-center gap-2 self-start rounded-md bg-raised pl-2 text-sm">
      <Link href={ticketHref(ticket)} title="Read the ticket" className="shrink-0 font-mono text-xs text-accent underline-offset-2 hover:underline">
        {ticket}
      </Link>
      <span className={`min-w-0 truncate ${found || !data ? "" : "text-ask"}`}>{found?.title ?? (error || (data ? "Jira doesn’t know this ticket" : "…"))}</span>
      {remove && <IconButton icon="close" label={`Don’t connect ${ticket}`} onClick={remove} />}
    </div>
  );
}
