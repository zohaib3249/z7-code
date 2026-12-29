import type { FeedRow } from "../../../../shared/protocol.ts";
import { watchedHref } from "../../logic/route.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ButtonLink, ErrorText, Pill } from "../bits.tsx";
import { BUTTON, DraftReply, PILL, Story, Waits } from "../automations/parts.tsx";
import { useAnswer } from "../hooks.ts";
import { Part } from "./parts.tsx";

/** A pull request, an issue or a discussion in the Inbox: what was said, and where to go on. */
export function Subject({ client, r, connected }: { client: WsClient; r: FeedRow; connected: boolean }) {
  const watched = useAnswer(client, "automations.watched", r.watched ? { key: r.key } : null, ["automations", "decisions"]);
  const about = useAnswer(client, "inbox.about", r.watched ? null : { key: r.key }, ["automations"]);
  const view = watched.data?.view ?? null;
  const events = view?.events ?? about.data?.events ?? null;
  const error = watched.error ?? about.error;
  return (
    <article className="flex flex-col gap-6 pt-1">
      <header className="flex flex-col gap-2.5">
        <p className="text-sm text-quiet">{r.place}</p>
        <h2 className="text-xl leading-tight font-medium [overflow-wrap:anywhere]">{visible(r.title)}</h2>
        {view && (
          <div>
            <Pill tone={PILL[view.row.state.tone]}>{view.row.state.text}</Pill>
          </div>
        )}
      </header>
      {view && view.decisionId !== null && <Waits client={client} id={view.decisionId} connected={connected} events={view.events} />}
      <Part title="What happened">
        {events ? events.length === 0 ? <p className="text-quiet">Nobody wrote anything yet.</p> : <Story events={events} /> : error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>}
      </Part>
      <div className="flex flex-wrap items-center gap-2">
        {r.watched && (
          <ButtonLink look="main" href={watchedHref(r.key)}>
            {r.needs ? "Review it" : "Open the pull request"}
          </ButtonLink>
        )}
        {view && <DraftReply client={client} id={r.key} view={view} connected={connected} />}
        {r.url && /^https?:/.test(r.url) && (
          <a href={r.url} target="_blank" rel="noopener noreferrer" className={BUTTON}>
            Open on GitHub
          </a>
        )}
      </div>
    </article>
  );
}
