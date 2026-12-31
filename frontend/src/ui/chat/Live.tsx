import { useMemo, useState } from "react";
import type { ThreadData } from "../../rpc/threadStore.ts";
import type { Run } from "../../../../shared/protocol.ts";
import { isWhole } from "../../logic/loaded.ts";
import { liveOf, ranText, thinkingWord } from "../../logic/live.ts";
import { useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Face } from "./Talk.tsx";

const AT_FIRST = 4;

/** Under a chat that is at work: what is done right now, for how long, and which agents are at it. `words` = said in place of what it does. */
export function Live({ data, run, who, words, open }: { data: ThreadData; run: Run; who: string; words: string | null; open: (agent: string) => void }) {
  const live = useMemo(() => liveOf(data.items, run, data.thread.waitsFor, data.thread.worktreePath), [data.items, run, data.thread.waitsFor, data.thread.worktreePath]);
  /** Of an answer that is not all here yet the number would be too low. */
  const allHere = useMemo(() => isWhole(data, run), [data, run]);
  const [all, setAll] = useState(false);
  const now = useNow(1_000);
  const shown = all ? live.agents : live.agents.slice(-AT_FIRST);
  const ran = (since: string) => ranText(now - Date.parse(since));
  const said = words ?? (live.thinks ? thinkingWord(run.id, now - Date.parse(live.since)) : live.words);
  return (
    <section aria-label={`What ${who} is doing`} className="live relative min-w-0 rounded-xl border border-line bg-card">
      <div className="flex min-w-0 items-center gap-3 px-3.5 py-3">
        <span aria-hidden className="live-mark relative flex size-9 shrink-0 items-center justify-center rounded-full bg-raised text-accent">
          <Icon key={words === null ? live.icon : "gear"} name={words === null ? live.icon : "gear"} size={16} className="animate-appear" />
        </span>
        <div className="min-w-0 flex-1">
          <p key={said} className="animate-appear truncate font-medium">
            <span className="live-words">{said}</span>
          </p>
          <p className="truncate text-sm text-quiet">
            {live.detail !== null && words === null ? <span className="font-mono">{live.detail}</span> : live.waits ? `${who} goes on when ${live.agents.length > 1 ? "they are" : "it is"} done` : live.agents.length > 0 ? `${live.agents.length === 1 ? "An agent works" : `${live.agents.length} agents work`} beside ${who}` : `${who} is on it`}
          </p>
        </div>
        <div aria-hidden className="shrink-0 text-right">
          <p className="font-medium tabular-nums">{ran(live.since)}</p>
          {live.steps > 0 && allHere && <p className="text-xs text-quiet tabular-nums">{live.steps === 1 ? "1 step" : `${live.steps} steps`}</p>}
        </div>
      </div>
      {live.agents.length > 0 && (
        <ul className="border-t border-line px-1.5 py-1.5">
          {shown.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => open(a.id)} title={a.task} aria-label={`${a.name}: ${a.task}. Open it beside the chat`} className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-hover pointer-coarse:min-h-11">
                <Face name={a.name} small />
                <span className="max-w-[45%] shrink-0 truncate font-medium">{a.name}</span>
                <span className="min-w-0 flex-1 truncate text-quiet">{a.doing ?? a.task}</span>
                <span aria-hidden className="shrink-0 text-xs text-quiet tabular-nums">{ran(a.since)}</span>
              </button>
            </li>
          ))}
          {live.agents.length > AT_FIRST && (
            <li>
              <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="rounded-md px-2 py-1.5 text-sm text-quiet hover:text-ink pointer-coarse:min-h-11">
                {all ? "Show fewer" : `Show ${live.agents.length - AT_FIRST} more`}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
