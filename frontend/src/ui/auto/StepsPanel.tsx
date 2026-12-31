import { STAGE_NAMES, type AutoRound, type AutoStep, type AutoView } from "../../../../shared/auto.ts";
import { filesText, isLive, roundTitle, stepTime, STOP_CHOICES } from "../../logic/auto.ts";
import { oneEach, taskText } from "../../logic/helpers.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { HelperState } from "../chat/AgentsPanel.tsx";
import { ChecklistLine } from "../chat/ChecklistPanel.tsx";
import { Select } from "../Select.tsx";

const DOT: Record<AutoStep["state"], string> = { done: "border-good bg-good", now: "border-good bg-page", asks: "border-ask bg-ask", failed: "border-bad bg-bad", next: "border-edge bg-page", skipped: "border-edge bg-page" };

/** Beside a chat that works by itself: how far it is, and the agents it started. */
export function StepsPanel({ client, threadId, view, connected, openPlan, openChecklist, openAgent }: { client: WsClient; threadId: string; view: AutoView; connected: boolean; openPlan: () => void; openChecklist: () => void; openAgent: (id: string) => void }) {
  const money = useAnswer(client, "thread.money", { threadId }, ["auto"]).data;
  const list = useAnswer(client, "checklist.get", { threadId }, ["checklist"]).data;
  const stop = useAction({ again: true });
  const lead = useAction({ again: true });
  const off = !connected || lead.phase !== "ready";
  const round = view.round!;
  const who = useWho();
  const { title, about } = roundTitle(round);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5">
          <header className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-lg font-medium" role="status">
                {title}
              </h2>
              {money && (
                <span className="shrink-0 text-sm text-quiet" title="What this chat cost so far">
                  ${money.used.toFixed(2)} used
                </span>
              )}
            </div>
            {about && <p className={`[overflow-wrap:anywhere] ${round.state === "asking" ? "text-ask" : "text-quiet"}`}>{about}</p>}
            {round.planReady && (
              <Button look="main" className="mt-1 self-start" onClick={openPlan}>
                Read the plan
              </Button>
            )}
          </header>
          <ol aria-label="Steps">
            {round.steps.map((s, i) => (
              <Step key={s.stage} step={s} round={round} last={i === round.steps.length - 1} open={openAgent} />
            ))}
          </ol>
          <ChecklistLine view={list} open={openChecklist} />
        </div>
      </div>
      {view.can && view.taken && (
        <footer className="border-t border-line px-5 py-3">
          <div className="mx-auto flex w-full max-w-[640px] flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="text-quiet">You lead. {who} does only what you write.</span>
            <Button disabled={off} onClick={() => void lead.run(() => client.request("auto.handBack", { threadId }))}>
              Let {who} lead again
            </Button>
            <ErrorText>{lead.error}</ErrorText>
          </div>
        </footer>
      )}
      {view.can && !view.taken && (
        <footer className="border-t border-line px-5 py-3">
          <div className="mx-auto flex w-full max-w-[640px] flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="text-quiet">Stop for me</span>
            <Select aria-label="Stop for me" value={view.stop} options={STOP_CHOICES} disabled={!connected || stop.phase !== "ready"} onPick={(to) => void stop.run(() => client.request("auto.stopFor", { threadId, stop: to }))} />
            {isLive(round) && (
              <Button look="quiet" disabled={off} title={`The steps end. ${who} then does only what you write`} onClick={() => void lead.run(() => client.request("auto.takeOver", { threadId }))}>
                I take over
              </Button>
            )}
            <ErrorText>{stop.error ?? lead.error}</ErrorText>
          </div>
        </footer>
      )}
    </div>
  );
}

function Step({ step, round, last, open }: { step: AutoStep; round: AutoRound; last: boolean; open: (id: string) => void }) {
  const { stage, state, words, command } = step;
  const helpers = oneEach(round.helpers.filter((h) => h.stage === stage));
  const time = stepTime(step, round);
  const reached = state !== "next" && state !== "skipped";
  return (
    <li className="flex gap-3" aria-current={state === "now" || state === "asks" ? "step" : undefined}>
      <span aria-hidden className="flex w-[9px] shrink-0 flex-col items-center pt-[6px]">
        <span className={`size-[9px] shrink-0 rounded-full border-2 ${DOT[state]} ${state === "now" && round.state === "running" ? "animate-pulse motion-reduce:animate-none" : ""}`} />
        {!last && <span className={`mt-1 w-px flex-1 ${state === "done" ? "bg-good/50" : "bg-line"}`} />}
      </span>
      <div className={`flex min-w-0 flex-1 flex-col gap-1 ${last ? "" : "pb-5"}`}>
        <div className="flex items-baseline justify-between gap-3">
          <h3 className={reached ? "font-medium" : "text-quiet"}>{STAGE_NAMES[stage]}</h3>
          {time && <span className={`shrink-0 text-sm ${state === "asks" ? "text-ask" : "text-quiet"}`}>{time}</span>}
        </div>
        {words && <p className="text-quiet [overflow-wrap:anywhere]">{words}</p>}
        {command && <p className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">{command}</p>}
        {helpers.length > 0 && (
          <ul aria-label={`Agents in ${STAGE_NAMES[stage]}`} className="-mx-2 mt-0.5">
            {helpers.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => open(h.id)} className="flex min-h-7 w-full items-baseline gap-2.5 rounded-md px-2 py-1 text-left text-sm hover:bg-hover">
                  <span className="shrink-0">{h.title}</span>
                  <span title={filesText(h.files) || taskText(h)} className={`min-w-0 flex-1 truncate text-quiet ${h.files.length > 0 ? "font-mono text-xs" : ""}`}>{filesText(h.files) || taskText(h)}</span>
                  <HelperState helper={h} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}
