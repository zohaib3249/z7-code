import { useMemo, useState } from "react";
import type { Item, ToolPayload } from "../../../../shared/protocol.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { Icon } from "../icons.tsx";

/**
 * Above the message input: every command an agent started in the background for this chat, each with a Stop button.
 * A background command used to only show up scrolling through the chat with no way to end it except closing the chat.
 */
export function RunningBeside({ client, threadId, items, connected }: { client: WsClient; threadId: string; items: readonly Item[]; connected: boolean }) {
  const running = useMemo(() => items.filter(isRunningBeside), [items]);
  // Shut by default: many of them would push the chat out of sight.
  const [open, setOpen] = useState(false);
  if (running.length === 0) return null;
  const words = running.length === 1 ? "1 command running beside the chat" : `${running.length} commands running beside the chat`;
  return (
    <section aria-label="Commands running beside the chat" className="flex min-w-0 flex-col border-t border-line bg-page px-5 py-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? "Hide them" : "Show them, each with Stop"} className="flex min-h-7 items-center gap-2 text-left text-sm text-quiet hover:text-ink">
        <span aria-hidden className="live-mark size-2 shrink-0 rounded-full" />
        <span className="min-w-0 flex-1 truncate">{words}</span>
        <Icon name="down" size={12} className={open ? "rotate-180" : ""} />
      </button>
      {open && (
        <ul className="flex max-h-44 min-w-0 flex-col gap-1 overflow-y-auto pb-1">
          {running.map((item) => <Row key={item.id} client={client} threadId={threadId} item={item} connected={connected} />)}
        </ul>
      )}
    </section>
  );
}

function Row({ client, threadId, item, connected }: { client: WsClient; threadId: string; item: Item; connected: boolean }) {
  const { input } = (item.payload ?? {}) as Partial<ToolPayload>;
  const description = typeof input?.description === "string" ? input.description.trim() : "";
  const command = typeof input?.command === "string" ? input.command.trim() : "";
  const stop = useAction({ again: true });
  const busy = stop.phase !== "ready";
  const off = !connected || busy;
  return (
    <li className="flex min-w-0 items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        {description && <span className="truncate">{description}</span>}
        {command && <span title={command} className="truncate font-mono text-xs text-quiet">{command}</span>}
        <ErrorText>{stop.error}</ErrorText>
      </div>
      <Button look="quiet" disabled={off} onClick={() => void stop.run(() => client.request("command.stop", { threadId, itemId: item.id }))}>
        {busy ? "Ending…" : "Stop"}
      </Button>
    </li>
  );
}

const isRunningBeside = ({ type, status, payload }: Item) =>
  type === "command" && status === "running" && (payload as Partial<ToolPayload> | null)?.input?.run_in_background === true;
