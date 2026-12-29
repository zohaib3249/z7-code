import type { FeedRow } from "../../../../shared/protocol.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText } from "../bits.tsx";
import { BUTTON, Story } from "../automations/parts.tsx";
import { useAnswer } from "../hooks.ts";
import { Part } from "./parts.tsx";

/** An issue, a discussion or a pull request the user is not part of: what was said, and where to go on. */
export function Subject({ client, r }: { client: WsClient; r: FeedRow }) {
  const { data, error } = useAnswer(client, "inbox.about", { key: r.key }, ["automations"]);
  return (
    <article className="flex flex-col gap-6 pt-1">
      <header className="flex flex-col gap-2.5">
        <p className="text-sm text-quiet">{r.place}</p>
        <h2 className="text-xl leading-tight font-medium [overflow-wrap:anywhere]">{visible(r.title)}</h2>
      </header>
      <Part title="What happened">
        {data ? data.events.length === 0 ? <p className="text-quiet">Nobody wrote anything yet.</p> : <Story events={data.events} /> : error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>}
      </Part>
      {r.url && /^https?:/.test(r.url) && (
        <a href={r.url} target="_blank" rel="noopener noreferrer" className={`${BUTTON} self-start`}>
          Open on GitHub
        </a>
      )}
    </article>
  );
}
