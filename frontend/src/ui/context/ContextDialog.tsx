import { useEffect, useId, useState } from "react";
import type { Attachment, ContextKind, ContextRow } from "../../../../shared/protocol.ts";
import { aboutRow } from "../../logic/context.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Confirm } from "../Confirm.tsx";
import { Button, Dialog, ErrorText, Menu, TextField } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Look } from "./Look.tsx";
import { MeetingPane } from "./MeetingPane.tsx";
import { SlackPane } from "./SlackPane.tsx";

export type ContextTab = ContextKind;
const TABS: readonly { id: ContextTab; text: string }[] = [
  { id: "meeting", text: "Meeting" },
  { id: "slack", text: "Slack" },
];

/** Pick something from a meeting or from Slack, look at it, and put it with the message. */
export function ContextDialog({ client, start, onAdd, onClose }: { client: WsClient; start?: { tab: ContextTab; link?: string }; onAdd: (files: Attachment[]) => void; onClose: () => void }) {
  const [tab, setTab] = useState<ContextTab>(start?.tab ?? "meeting");
  /** What is looked at, before it is added. */
  const [open, setOpen] = useState<string | null>(null);
  const id = useId();
  const pick = (next: ContextTab) => {
    setTab(next);
    setOpen(null);
  };
  return (
    <Dialog title="Add context" onClose={onClose} className="h-[min(46rem,92dvh)] w-[min(62rem,96vw)]!">
      <div role="tablist" aria-label="Where from" className="tabs px-4 *:min-h-9!">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${id}-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`${id}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            autoFocus={tab === t.id}
            onClick={() => pick(t.id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              const next = t.id === "slack" ? "meeting" : "slack";
              pick(next);
              document.getElementById(`${id}-${next}`)?.focus();
            }}
          >
            {t.text}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className="flex min-h-0 flex-1 flex-col max-md:overflow-y-auto md:flex-row">
        {open === null ? (
          <div className="flex min-w-0 flex-col gap-5 p-4 md:flex-1 md:overflow-y-auto md:p-5">{tab === "meeting" ? <MeetingPane client={client} onOpen={setOpen} /> : <SlackPane client={client} link={start?.link ?? ""} onOpen={setOpen} />}</div>
        ) : (
          <Look
            key={open}
            client={client}
            id={open}
            onBack={() => setOpen(null)}
            onAdd={(files) => {
              onAdd(files);
              onClose();
            }}
          />
        )}
        <Before key={tab} client={client} kind={tab} open={open} onOpen={setOpen} />
      </div>
    </Dialog>
  );
}

/** What was added before, in any chat. */
function Before({ client, kind, open, onOpen }: { client: WsClient; kind: ContextKind; open: string | null; onOpen: (id: string | null) => void }) {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const { data, error } = useAnswer(client, "contexts.list", { search }, ["contexts"]);
  const rows = data?.contexts.filter((c) => c.kind === kind) ?? [];
  const none = data !== null && rows.length === 0;
  return (
    <aside aria-label="Added before" className={`flex shrink-0 flex-col gap-2 border-line p-4 max-md:border-t md:w-[272px] md:overflow-y-auto md:border-l ${open === null ? "" : "max-md:hidden"}`}>
      <h3 className="text-sm font-medium">{kind === "meeting" ? "Meetings you added" : "Added from Slack"}</h3>
      {(!none || search !== "") && <TextField type="search" aria-label="Search in what you added" placeholder="Search" value={typed} onChange={(e) => setTyped(e.target.value)} className="text-sm" />}
      <ErrorText>{error}</ErrorText>
      {none && <p className="text-sm text-quiet">{search === "" ? `${kind === "meeting" ? "Meetings" : "Threads"} you add stay here, so you can use them again in another chat.` : "Nothing found. Try other words."}</p>}
      <ul className="flex flex-col gap-px">
        {rows.map((c) => (
          <BeforeRow
            key={c.id}
            client={client}
            row={c}
            on={open === c.id}
            onOpen={() => onOpen(c.id)}
            onGone={() => open === c.id && onOpen(null)}
          />
        ))}
      </ul>
    </aside>
  );
}

function BeforeRow({ client, row, on, onOpen, onGone }: { client: WsClient; row: ContextRow; on: boolean; onOpen: () => void; onGone: () => void }) {
  const [doing, setDoing] = useState<"rename" | "remove" | null>(null);
  const [title, setTitle] = useState(row.title);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>, then?: () => void) => {
    setError(null);
    try {
      await work();
      setDoing(null);
      then?.();
    } catch (err) {
      setError(plainError(err));
    }
  };
  return (
    <li className={`rounded-md ${on ? "bg-picked" : "hover:bg-hover"}`}>
      {doing === "rename" ? (
        <form
          className="flex flex-col gap-2 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => client.request("contexts.rename", { id: row.id, title }));
          }}
        >
          <TextField
            autoFocus
            aria-label="Name"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault(); // else the whole dialog closes
              e.stopPropagation();
              setDoing(null);
            }}
            className="text-sm"
          />
          <div className="flex justify-end gap-1.5">
            <Button look="quiet" onClick={() => setDoing(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={title.trim() === ""}>
              Save
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-start">
          <button type="button" aria-current={on} onClick={onOpen} className="flex min-w-0 flex-1 flex-col gap-0.5 px-2 py-2 text-left">
            <span className="line-clamp-2 text-sm [overflow-wrap:anywhere]">{row.title}</span>
            <span className="text-xs text-quiet">{aboutRow(row)}</span>
          </button>
          <Menu
            label={`More for ${row.title}`}
            className="mt-1.5 mr-1"
            items={[
              {
                text: "Rename",
                onPick: () => {
                  setTitle(row.title);
                  setDoing("rename");
                },
              },
              { text: "Remove", tone: "bad", onPick: () => setDoing("remove") },
            ]}
          />
        </div>
      )}
      {doing === "remove" && (
        <Confirm title={`Remove “${row.title}”?`} yes="Remove" work={() => client.request("contexts.remove", { id: row.id })} then={onGone} onClose={() => setDoing(null)}>
          It goes from this list. Chats it was added to keep it.
        </Confirm>
      )}
      <div className="px-2">
        <ErrorText>{error}</ErrorText>
      </div>
    </li>
  );
}
