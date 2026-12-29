import { type ReactNode, useState } from "react";
import type { DecisionRow, WatchedEvent, WatchedView } from "../../../../shared/protocol.ts";
import { timeText } from "../../logic/automations.ts";
import { HREF } from "../../logic/route.ts";
import { settingsHref } from "../../logic/settingsPages.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { goTo, useAnswer, useNow, useOnce } from "../hooks.ts";
import { ReplyText, replyKey } from "../inbox/DecisionView.tsx";
import { useKept } from "../inbox/kept.ts";
import { useSay } from "../inbox/parts.tsx";
import { Said } from "../reviews/parts.tsx";

const INK: Record<WatchedEvent["tone"], string> = { person: "text-ink", agent: "text-accent", bad: "text-bad", quiet: "text-quiet" };
/** What the user finds behind the button. */
const OPEN: Partial<Record<DecisionRow["kind"], string>> = { plan: "Open the plan", ticket: "Decide about the ticket", question: "Answer the question" };
/** Of what happened, this many are shown at first. */
const NEWEST = 6;
export const CARD = "flex flex-col gap-4 rounded-lg border border-line bg-card p-4";
export const BUTTON = "inline-flex min-h-8 items-center gap-2 rounded-md border border-edge bg-card px-3 text-sm hover:border-quiet hover:bg-hover";
export const PILL = { ask: "ask", good: "good", bad: "bad", quiet: "quiet" } as const;

/** While it loads, or when it can't be shown. */
export function Empty({ error, again, close }: { error: string | null; again: () => void; close: () => void }) {
  return (
    <section aria-label="Selected" className={CARD}>
      {error ? (
        <>
          <ErrorText>{error}</ErrorText>
          <span className="flex gap-2">
            <Button onClick={again}>Try again</Button>
            {error.includes("Settings") && <Button onClick={() => goTo(settingsHref("apps"))}>Open Settings</Button>}
            <Button onClick={close}>Close</Button>
          </span>
        </>
      ) : (
        <p className="py-6 text-center text-quiet">Loading…</p>
      )}
    </section>
  );
}

/** Lets the agent write an answer to the last thing somebody said. */
export function DraftReply({ client, id, view, connected }: { client: WsClient; id: string; view: WatchedView; connected: boolean }) {
  const draft = useOnce();
  if (!view.canDraft || view.decisionId !== null) return null;
  return (
    <>
      <Button disabled={draft.busy || !connected} onClick={() => draft.run((commandId) => client.request("automations.reply", { key: id, commandId }))}>
        Draft a reply
      </Button>
      <ErrorText>{draft.error}</ErrorText>
    </>
  );
}

function Event({ e, now }: { e: WatchedEvent; now: Date }) {
  const [whole, setWhole] = useState(false);
  // What a person wrote has lists and code in it. What the app says about it is one plain line.
  const person = e.tone === "person";
  const text = visible(e.text);
  const long = text.length > 420 || text.split("\n").length > 6;
  return (
    <li className="flex flex-wrap gap-x-3 gap-y-0.5">
      <span className={`w-[104px] shrink-0 truncate pt-px text-sm font-medium ${INK[e.tone]}`} title={e.who}>
        {e.who}
      </span>
      <div className="min-w-0 flex-[1_1_240px]">
        {person ? (
          <div className={long && !whole ? "max-h-32 overflow-hidden mask-b-from-60%" : ""}>
            <Said exact={e.key.startsWith("jira:")}>{e.text}</Said>
          </div>
        ) : (
          <span className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${long && !whole ? "line-clamp-5" : ""} ${e.tone === "quiet" ? "text-quiet" : ""}`}>{text}</span>
        )}
        {long && (
          <button type="button" onClick={() => setWhole(!whole)} className="text-sm text-quiet underline underline-offset-2 hover:text-ink">
            {whole ? "Show less" : "Show all of it"}
          </button>
        )}
      </div>
      <span className="pt-0.5 text-xs whitespace-nowrap text-quiet">
        {e.url && /^https?:/.test(e.url) ? (
          <a href={e.url} target="_blank" rel="noopener noreferrer" className="hover:text-ink hover:underline">
            {timeText(e.at, now)}
          </a>
        ) : (
          timeText(e.at, now)
        )}
      </span>
    </li>
  );
}

/** What happened, oldest first. */
export function Story({ events }: { events: readonly WatchedEvent[] }) {
  const [all, setAll] = useState(false);
  const now = new Date(useNow());
  const shown = all ? events : events.slice(-NEWEST);
  return (
    <>
      {events.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="self-start text-sm text-quiet underline underline-offset-2 hover:text-ink">
          Show {events.length - shown.length} older
        </button>
      )}
      <ol className="flex flex-col gap-2.5">
        {shown.map((e) => (
          <Event key={e.key} e={e} now={now} />
        ))}
      </ol>
    </>
  );
}

const Yellow = ({ children }: { children: ReactNode }) => <div className="flex flex-col gap-2.5 rounded-lg border border-ask/60 bg-page p-3.5">{children}</div>;

/** What waits for the user here. `events` = what stands near it. */
export function Waits({ client, id, connected, events }: { client: WsClient; id: string; connected: boolean; events: readonly WatchedEvent[] }) {
  const { data: d, error } = useAnswer(client, "decision.get", { id }, ["decisions"]);
  if (!d) return <ErrorText>{error}</ErrorText>;
  if (d.kind === "reply") return <Reply client={client} d={d} connected={connected} shown={events.slice(-NEWEST)} />;
  return (
    <Yellow>
      <p className="[overflow-wrap:anywhere]">{visible(d.title)}</p>
      <div>
        <Button look="main" onClick={() => goTo(`${HREF.inbox}/${encodeURIComponent(d.id)}`)}>
          {OPEN[d.kind] ?? "Open it in the Inbox"}
        </Button>
      </div>
    </Yellow>
  );
}

/** The same draft as in the Inbox, also what was changed in it and not sent. */
function Reply({ client, d, connected, shown }: { client: WsClient; d: Extract<DecisionRow, { kind: "reply" }>; connected: boolean; shown: readonly WatchedEvent[] }) {
  const { draft, by, because, from, message } = d.details;
  const [text, setText, forget] = useKept(replyKey(d.id), draft);
  const [editing, setEditing] = useState(text !== draft);
  const { say, off, error } = useSay(client, d, forget);
  return (
    <Yellow>
      <span className="text-sm font-medium">
        {by} wrote this reply to {from}. Nothing is sent until you press Send.
      </span>
      {/* Asked before the app began to look, or folded away above. */}
      {!shown.some((e) => e.text.trim() === message.trim()) && (
        <p className="line-clamp-4 border-l-2 border-edge pl-3 text-sm whitespace-pre-wrap text-quiet [overflow-wrap:anywhere]">
          <span className="font-medium text-ink">{from}:</span> {visible(message)}
        </p>
      )}
      {editing ? (
        <div className="rounded-md border border-edge bg-card px-3 py-2 focus-within:border-accent">
          <ReplyText text={text} onChange={setText} disabled={off} />
        </div>
      ) : (
        <p className="text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{visible(text)}</p>
      )}
      {because && <p className="text-sm text-quiet [overflow-wrap:anywhere]">How Claude knows: {visible(because)}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button look="main" disabled={off || !connected || text.trim() === ""} onClick={() => say({ choice: "send", text })}>
          Send
        </Button>
        <Button onClick={() => setEditing(!editing)}>{editing ? "Done" : "Edit"}</Button>
        <Button look="quiet" disabled={off || !connected} onClick={() => say({ choice: "skip" })}>
          Skip
        </Button>
        {text !== draft && (
          <Button look="quiet" onClick={() => setText(draft)}>
            Back to {by}’s text
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
    </Yellow>
  );
}
