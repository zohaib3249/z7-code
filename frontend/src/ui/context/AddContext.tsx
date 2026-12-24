import { useState, type SyntheticEvent } from "react";
import type { Attachment } from "../../../../shared/protocol.ts";
import { addWhole, slackOffers } from "../../logic/context.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, IconButton } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { ContextDialog, type ContextTab } from "./ContextDialog.tsx";

/** A file dropped or text pasted in the dialog is not for the message box around it. */
const stay = (e: SyntheticEvent) => e.stopPropagation();
const Inside = ({ children }: { children: React.ReactNode }) => (
  <div className="contents" onDragOver={stay} onDragLeave={stay} onDrop={stay} onPaste={stay}>
    {children}
  </div>
);

interface Props {
  client: WsClient;
  onAdd: (files: Attachment[]) => void;
  disabled: boolean;
}

/** In the message box: something from a meeting or from Slack. */
export function AddContext({ client, onAdd, disabled }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon="context" label="Add context" title="Add a meeting or something from Slack" disabled={disabled} onClick={() => setOpen(true)} />
      {open && (
        <Inside>
          <ContextDialog client={client} onAdd={onAdd} onClose={() => setOpen(false)} />
        </Inside>
      )}
    </>
  );
}

/** A link to Slack in the text: its thread can go along. Nothing is read before the press. */
export function SlackOffers({ client, text, files, onAdd, disabled }: Props & { text: string; files: readonly Attachment[] }) {
  const [no, setNo] = useState<readonly string[]>([]);
  const links = slackOffers(text, files).filter((l) => !no.includes(l)).slice(0, 3);
  if (links.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {links.map((l) => (
        <Offer key={l} client={client} link={l} onAdd={onAdd} disabled={disabled} onNo={() => setNo([...no, l])} />
      ))}
    </div>
  );
}

function Offer({ client, link, onAdd, disabled, onNo }: Props & { link: string; onNo: () => void }) {
  const slack = useAnswer(client, "slack.get", {}, ["slack"]).data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ tab: ContextTab; link: string } | null>(null);
  const add = async () => {
    if (slack?.state === "none" || slack?.state === "signed-out") return setOpen({ tab: "slack", link });
    setBusy(true);
    setError(null);
    try {
      onAdd(await addWhole(client, (await client.request("slack.read", { link })).id));
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex max-w-full items-center rounded-md border border-edge text-sm">
        <button type="button" disabled={busy || disabled || !slack} onClick={() => void add()} title={link} className="flex min-h-8 min-w-0 items-center gap-2 pl-2.5 text-accent enabled:hover:underline disabled:opacity-60">
          {busy ? "Reading the thread…" : "Add this Slack thread"}
        </button>
        <IconButton icon="close" label="Don’t add this thread" disabled={busy} onClick={onNo} />
      </span>
      <ErrorText>{error}</ErrorText>
      {open && (
        <Inside>
          <ContextDialog client={client} start={open} onAdd={onAdd} onClose={() => setOpen(null)} />
        </Inside>
      )}
    </div>
  );
}
