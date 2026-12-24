import { useState } from "react";
import type { AutomationRun } from "../../../../shared/protocol.ts";
import { RUN, runHref, timeText } from "../../logic/automations.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link, Pill } from "../bits.tsx";
import { useAction, useNow } from "../hooks.ts";

/** What the automations did, the newest first. */
export function Runs({ client, runs, connected }: { client: WsClient; runs: readonly AutomationRun[]; connected: boolean }) {
  const [all, setAll] = useState(false);
  return (
    <section aria-label="Recent runs" className="flex flex-col">
      <h2 className="px-1 pb-2 font-medium">Recent runs</h2>
      {runs.length === 0 && <p className="rows px-4 py-3 text-sm text-quiet">Nothing ran yet. What agents do without you stands here, with a link to the chat.</p>}
      <ul className={runs.length === 0 ? "" : "rows"}>
        {(all ? runs : runs.slice(0, 6)).map((r) => (
          <Run key={r.id} client={client} r={r} connected={connected} />
        ))}
      </ul>
      {!all && runs.length > 6 && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 min-h-8 self-start px-1 text-sm text-quiet underline underline-offset-2 hover:text-ink">
          Show {runs.length - 6} more
        </button>
      )}
    </section>
  );
}

function Run({ client, r, connected }: { client: WsClient; r: AutomationRun; connected: boolean }) {
  const now = new Date(useNow());
  const stop = useAction({ again: true });
  const href = runHref(r);
  const inside = (
    <>
      <span className="flex min-w-0 flex-[1_1_260px] flex-col">
        <span className="[overflow-wrap:anywhere]">{visible(r.said)}</span>
        <span className="text-xs text-quiet">
          {r.state === "working" ? "Now" : timeText(r.endedAt ?? r.at, now)}, {r.automation}
        </span>
      </span>
      <Pill tone={RUN[r.state].tone}>{RUN[r.state].words}</Pill>
    </>
  );
  const row = "flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 py-2";
  return (
    <li className="flex items-center gap-1">
      {href === null ? (
        <span className={row}>{inside}</span>
      ) : href.startsWith("/") ? (
        <Link href={href} className={`${row} hover:bg-hover`}>
          {inside}
        </Link>
      ) : (
        <a href={href} target="_blank" rel="noopener noreferrer" className={`${row} hover:bg-hover`}>
          {inside}
        </a>
      )}
      {/* A chat has its own stop. */}
      {(r.state === "waiting" || (r.state === "working" && r.threadId === null)) && (
        <Button look="quiet" disabled={stop.phase !== "ready" || !connected} onClick={() => void stop.run(() => client.request("automations.stop", { id: r.id }))}>
          Stop
        </Button>
      )}
      <ErrorText>{stop.error}</ErrorText>
    </li>
  );
}
