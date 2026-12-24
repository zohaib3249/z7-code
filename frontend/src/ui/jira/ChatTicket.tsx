import { useState } from "react";
import { whenText } from "../../logic/context.ts";
import { many } from "../../logic/pull.ts";
import { ticketHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Link, Menu } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { TicketPicker } from "./TicketPicker.tsx";

/** The ticket of a chat, to see and to change. `line` = it in the list, null when there is none; `button` = connect one; `dialog` stands anywhere. */
export function useChatTicket(client: WsClient, threadId: string) {
  const { data, error } = useAnswer(client, "ticket.of", { threadId }, ["tickets", "jira"]);
  const jira = useAnswer(client, "jira.get", {}, ["jira"]).data;
  const [picking, setPicking] = useState(false);
  const link = useAction({ again: true });
  const set = (key: string | null) =>
    void link.run(async () => {
      await client.request("ticket.link", { threadId, key });
      setPicking(false);
    });
  const connected = jira !== null && jira.state !== "none";
  const ticket = data?.ticket ?? null;
  return {
    ready: data !== null || error !== null,
    error: error ?? (picking ? null : link.error),
    line: ticket && (
      <li className="flex items-center gap-3 py-2.5">
        <Icon name="ticket" size={16} className="shrink-0 text-quiet" />
        <div className="min-w-0 flex-1">
          <Link href={ticketHref(ticket.key)} title="Open the ticket" className="line-clamp-2 [overflow-wrap:anywhere] hover:underline">
            {ticket.key} {ticket.title}
          </Link>
          <p className="text-sm text-quiet [overflow-wrap:anywhere]">
            Jira ticket{ticket.status && <>, <span className={ticket.phase === "done" ? "text-good" : ticket.phase === "doing" ? "text-accent" : ""}>{ticket.status}</span></>}. Connected {whenText(ticket.at)}
            {ticket.comments !== null && ticket.files !== null && `, with ${many(ticket.comments, "comment")} and ${many(ticket.files, "file")}`}
            {ticket.from === "parent" && ", in the chat that started this one"}
          </p>
        </div>
        <Menu
          label={`More for the ticket ${ticket.key}`}
          items={[
            ...(/^https?:/.test(ticket.url) ? [{ text: "Open in Jira", onPick: () => void window.open(ticket.url, "_blank", "noopener,noreferrer") }] : []),
            ...(connected ? [{ text: "Connect another ticket", onPick: () => setPicking(true) }] : []),
            ...(ticket.from === "chat" ? [{ text: "Disconnect from this chat", onPick: () => set(null) }] : []),
          ]}
        />
      </li>
    ),
    button: data && ticket === null && connected && (
      <Button onClick={() => setPicking(true)}>
        Connect a ticket
      </Button>
    ),
    dialog: picking && <TicketPicker client={client} busy={link.phase !== "ready"} error={link.error} onPick={set} onClose={() => setPicking(false)} />,
  };
}
