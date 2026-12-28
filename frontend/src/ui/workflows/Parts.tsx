import type { ReactNode } from "react";
import type { FlowRunRow, FlowState } from "../../../../shared/workflows.ts";
import { flowWords } from "../../../../shared/flowWords.ts";
import { timeText } from "../../logic/automations.ts";
import { workflowsHref } from "../../logic/route.ts";
import { visible } from "../../logic/tools.ts";
import { byText, FLOW, isGoing, lasted, shortSha } from "../../logic/workflows.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link, Pill } from "../bits.tsx";
import { useAction, useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";

export const FlowSign = ({ state, size = 15 }: { state: FlowState; size?: number }) => (
  <span className={`flex shrink-0 ${FLOW[state].look}`} title={flowWords(state)}>
    <Icon name={FLOW[state].icon} size={size} className={state === "running" ? "animate-spin [animation-duration:1.6s]" : ""} />
    <span className="sr-only">{flowWords(state)}</span>
  </span>
);
export const FlowPill = ({ state }: { state: FlowState }) => <Pill tone={FLOW[state].tone}>{flowWords(state)}</Pill>;

/** One run in a list; a press opens it. `named` = the list is about more than one workflow. */
export function RunRow({ client, r, named = true, connected, end, href = workflowsHref(r.projectId, r.id) }: { client: WsClient; r: FlowRunRow; named?: boolean; connected: boolean; end?: ReactNode; href?: string }) {
  const going = isGoing(r);
  const now = useNow(going ? 1_000 : 30_000);
  const stop = useAction({ again: true });
  return (
    <li className="flex flex-wrap items-center gap-x-1">
      <Link href={href} className="-ml-4 flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2 pl-4 hover:bg-hover">
        <FlowSign state={r.state} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="[overflow-wrap:anywhere]">
            {named && <span className="font-medium">{visible(r.name)} </span>}
            <span className={named ? "text-quiet" : ""}>{visible(r.title) || "Getting the code…"}</span>
          </span>
          <span className="text-xs text-quiet [overflow-wrap:anywhere]">
            {[`Run ${r.number}`, r.branch, r.sha && shortSha(r.sha), timeText(r.createdAt, new Date(now)), byText(r).toLowerCase()].filter(Boolean).join(", ")}
          </span>
        </span>
        <span className="shrink-0 text-right text-sm text-quiet tabular-nums">{lasted(r, now)}</span>
      </Link>
      {going && (
        <Button look="quiet" aria-label={`Stop ${r.name}, run ${r.number}`} disabled={stop.phase !== "ready" || !connected} onClick={() => void stop.run(() => client.request("workflows.stop", { id: r.id }))}>
          Stop
        </Button>
      )}
      {end}
      <ErrorText>{stop.error}</ErrorText>
    </li>
  );
}
