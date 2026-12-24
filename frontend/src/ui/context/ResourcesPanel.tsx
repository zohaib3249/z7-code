import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Attachment } from "../../../../shared/protocol.ts";
import { whenText } from "../../logic/context.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { hasGit, type Place, placeText } from "../../logic/parts.ts";
import { Blank, Button, ErrorText, IconButton, Menu } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { pictureOf, Pictures } from "../Pictures.tsx";
import { useChatTicket } from "../jira/ChatTicket.tsx";
import { ContextDialog } from "./ContextDialog.tsx";
import { openWords, Reader } from "./ContextFile.tsx";

/** Everything this chat was given from outside, in one list. */
export function ResourcesPanel({ client, data: { thread, runs }, draft, places, connect }: { client: WsClient; data: ThreadData; draft: ChatDraft; /** What it works in. */ places: readonly Place[]; connect: (() => void) | null }) {
  const added = useAnswer(client, "thread.added", { threadId: thread.id }, []);
  const ticket = useChatTicket(client, thread.id);
  const next = useSyncExternalStore(draft.onChange, draft.getState);
  const [adding, setAdding] = useState(false);
  const [full, setFull] = useState<string | null>(null);
  // A message was sent, or taken back.
  const sent = runs.filter((r) => r.status !== "cancelled").length;
  const { refresh } = added;
  useEffect(() => refresh(), [refresh, sent]);
  const archived = thread.archivedAt !== null;
  const files = added.data?.files ?? [];
  const waits = archived ? [] : next.files;
  const buttons = (
    <>
      {!archived && (
        <Button disabled={next.sending} onClick={() => setAdding(true)}>
          Add
        </Button>
      )}
      {ticket.button}
      {connect && <Button onClick={connect}>{places.length === 0 ? "Connect a repo" : "Add another repo or folder"}</Button>}
    </>
  );
  const problem = <ErrorText>{added.error ?? ticket.error ?? full}</ErrorText>;
  const isEmpty = files.length + waits.length + places.length === 0 && !ticket.line;
  return (
    <>
      {isEmpty && (!added.data || !ticket.ready) ? (
        <Blank title={added.error ? "This list could not be loaded" : "Loading…"}>{problem}</Blank>
      ) : isEmpty ? (
        <Blank title="Nothing added yet">
          <p className="text-quiet">A repo, a Jira ticket, a meeting, something from Slack and the files you give this chat are listed here.</p>
          <div className="flex flex-wrap justify-center gap-2">{buttons}</div>
          {problem}
        </Blank>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <p className="w-full pb-1 text-quiet">What this chat was given.</p>
            {buttons}
          </div>
          {problem}
          {waits.length > 0 && (
            <section aria-label="With your next message" className="flex flex-col">
              <h3 className="pb-2 font-medium">Goes along with your next message</h3>
              <ul className="rows">
                {waits.map((f) => (
                  <Resource key={f.id} file={f} when={null}>
                    <IconButton icon="close" label={`Remove ${f.name}`} disabled={next.sending} onClick={() => draft.remove(f.id)} />
                  </Resource>
                ))}
              </ul>
            </section>
          )}
          {(ticket.line || files.length + places.length > 0) && (
            <ul aria-label="Given to this chat" className="rows">
              {places.map((p) => (
                <Repo key={p.threadId} client={client} place={p} may={connect !== null} />
              ))}
              {ticket.line}
              {files.map((f) => (
                <Resource key={f.id} file={f} when={f.addedAt} />
              ))}
            </ul>
          )}
        </div>
      )}
      {ticket.dialog}
      {adding && (
        <ContextDialog
          client={client}
          onAdd={(more) => {
            draft.take(more);
            setFull(draft.getState().error);
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

function Repo({ client, place, may }: { client: WsClient; place: Place; may: boolean }) {
  const off = useAction({ again: true });
  return (
    <li className="flex items-center gap-3 py-2.5">
      <Icon name={hasGit(place) ? "branch" : "folder"} size={16} className="shrink-0 text-quiet" />
      <div className="min-w-0 flex-1">
        <p className="[overflow-wrap:anywhere]">{placeText(place)}</p>
        <p className="text-sm text-quiet">{!hasGit(place) ? "Folder without git" : place.part?.agent ? "Repo, with an agent of its own" : "Repo"}</p>
        <ErrorText>{off.error}</ErrorText>
      </div>
      {may && <Menu label={`More for ${place.repo}`} items={[{ text: off.phase !== "ready" ? "Taking it off…" : place.part ? "Take it off this chat, its files stay" : "Disconnect from this chat", onPick: () => void off.run(() => client.request("chat.disconnect", { threadId: place.threadId })) }]} />}
    </li>
  );
}

function Resource({ file, when, children }: { file: Attachment; /** Null = not sent yet. */ when: string | null; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { context: about } = file;
  const name = "line-clamp-2 text-left [overflow-wrap:anywhere] hover:underline";
  const what = about ? [about.kind === "slack" ? "Slack" : "Meeting", about.place, about.part && `only a part: ${about.part}`].filter(Boolean).join(", ") : file.kind === "image" ? "Picture" : "File";
  return (
    <li className="flex items-center gap-3 py-2.5">
      {file.kind === "image" ? <img src={`/api/attachments/${file.id}`} alt="" className="-mx-1 size-9 shrink-0 rounded-md object-cover" /> : <Icon name={about?.kind ?? "clip"} size={16} className="shrink-0 text-quiet" />}
      <div className="min-w-0 flex-1">
        {about || file.kind === "image" ? (
          <button type="button" title={about ? "Read it" : "Show it"} onClick={() => setOpen(true)} className={name}>
            {file.name}
          </button>
        ) : (
          <a href={`/api/attachments/${file.id}`} target="_blank" rel="noopener noreferrer" title="Open it" className={name}>
            {file.name}
          </a>
        )}
        <p className="text-sm text-quiet [overflow-wrap:anywhere]">
          {what}
          {when && `. Added ${whenText(when)}`}
        </p>
      </div>
      {about?.link && (
        <a href={about.link} target="_blank" rel="noopener noreferrer" aria-label={openWords(about.kind)} title={openWords(about.kind)} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-quiet hover:bg-raised hover:text-ink">
          <Icon name="open" />
        </a>
      )}
      {children}
      {open && !about && <Pictures list={[pictureOf(file)]} first={0} onClose={() => setOpen(false)} />}
      {open && about && <Reader file={file} about={about} onClose={() => setOpen(false)} />}
    </li>
  );
}
