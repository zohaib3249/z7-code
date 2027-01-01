import { useMemo, useState } from "react";
import type { ThreadData } from "../../rpc/threadStore.ts";
import type { Run } from "../../../../shared/protocol.ts";
import { isWhole } from "../../logic/loaded.ts";
import { liveOf, ranText, thinkingWord } from "../../logic/live.ts";
import { useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Face } from "./Talk.tsx";

const AT_FIRST = 3;

/**
 * Under a chat that is at work: one line with what is done right now and for how long, and under it who else is at it.
 * Pressed it shows more. `words` = said in place of what it does.
 */
export function Live({ data, run, who, words, open }: { data: ThreadData; run: Run; who: string; words: string | null; open: (agent: string) => void }) {
  const live = useMemo(() => liveOf(data.items, run, data.thread.waitsFor, data.thread.worktreePath), [data.items, run, data.thread.waitsFor, data.thread.worktreePath]);
  /** Of an answer that is not all here yet the number would be too low. */
  const allHere = useMemo(() => isWhole(data, run), [data, run]);
  const [all, setAll] = useState(false);
  const now = useNow(1_000);
  const shown = all ? live.agents : live.agents.slice(-AT_FIRST);
  const ran = (since: string) => ranText(now - Date.parse(since));
  const said = words ?? (live.thinks ? thinkingWord(run.id, now - Date.parse(live.since)) : live.words);
  const detail = words === null ? live.detail : null;
  const steps = live.steps > 0 && allHere ? (live.steps === 1 ? "1 step so far" : `${live.steps} steps so far`) : null;
  const more = [live.waits ? `${who} goes on when ${live.agents.length > 1 ? "they are" : "it is"} done` : null, steps].filter((t) => t !== null);
  const opens = detail !== null || more.length > 0 || live.agents.length > AT_FIRST;
  return (
    <section aria-label={`What ${who} is doing`} className="flex min-w-0 flex-col gap-1">
      <button type="button" disabled={!opens} aria-expanded={opens ? all : undefined} onClick={() => setAll(!all)} className="group/live -ml-1 flex min-h-8 max-w-full min-w-0 items-center gap-2.5 self-start rounded-md px-1 text-left pointer-coarse:min-h-11">
        <span aria-hidden className="live-star flex size-5 shrink-0 items-center justify-center">
          <svg viewBox="0 0 24 24" className="size-5">
            <defs>
              <linearGradient id="live-star" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0.15" stopColor="var(--color-main)" />
                <stop offset="0.9" stopColor="var(--color-second)" />
              </linearGradient>
            </defs>
            <path fill="url(#live-star)" d="M12 1c.7 6.4 4.6 10.3 11 11-6.4.7-10.3 4.6-11 11-.7-6.4-4.6-10.3-11-11 6.4-.7 10.3-4.6 11-11Z" />
          </svg>
        </span>
        <span key={said} className="live-words relative min-w-0 animate-appear truncate font-medium" data-words={said}>
          {said}
        </span>
        <span aria-hidden className="shrink-0 text-sm text-quiet tabular-nums">{ran(live.since)}</span>
        {opens && <Icon name={all ? "down" : "right"} size={13} className="shrink-0 text-quiet opacity-60 group-hover/live:opacity-100" />}
      </button>
      {all && (detail !== null || more.length > 0) && (
        <div className="ml-[9px] flex min-w-0 flex-col gap-0.5 border-l border-line py-0.5 pl-[19px] text-sm text-quiet">
          {detail !== null && <p className="font-mono text-xs [overflow-wrap:anywhere]">{detail}</p>}
          {more.length > 0 && <p>{more.join(" · ")}</p>}
        </div>
      )}
      {live.agents.length > 0 && (
        <ul className="ml-[9px] flex min-w-0 flex-col border-l border-line pl-2.5">
          {shown.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => open(a.id)} title={a.task} aria-label={`${a.name}: ${a.task}. Open it beside the chat`} className="flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-11">
                <Face name={a.name} small />
                <span className="max-w-[45%] shrink-0 truncate">{a.name}</span>
                <span className="min-w-0 flex-1 truncate text-quiet">{a.doing ?? a.task}</span>
                <span aria-hidden className="shrink-0 text-xs text-quiet tabular-nums">{ran(a.since)}</span>
              </button>
            </li>
          ))}
          {!all && live.agents.length > AT_FIRST && (
            <li>
              <button type="button" onClick={() => setAll(true)} className="min-h-7 rounded-md px-2 text-sm text-quiet hover:text-ink pointer-coarse:min-h-11">
                Show {live.agents.length - AT_FIRST} more
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
