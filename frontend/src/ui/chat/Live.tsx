import { useMemo, useState } from "react";
import type { ThreadData } from "../../rpc/threadStore.ts";
import type { Run } from "../../../../shared/protocol.ts";
import { isWhole } from "../../logic/loaded.ts";
import { liveOf, ranText, thinkingWord } from "../../logic/live.ts";
import { useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";

/**
 * Under a chat that is at work: one line with what is done right now and for how long. Pressed it says more. Its agents
 * have their own places. `words` = said in place of what it does.
 */
export function Live({ data, run, who, words }: { data: ThreadData; run: Run; who: string; words: string | null }) {
  const live = useMemo(() => liveOf(data.items, run, data.thread.waitsFor, data.thread.worktreePath), [data.items, run, data.thread.waitsFor, data.thread.worktreePath]);
  /** Of an answer that is not all here yet the number would be too low. */
  const allHere = useMemo(() => isWhole(data, run), [data, run]);
  const [open, setOpen] = useState(false);
  const now = useNow(1_000);
  const said = words ?? (live.thinks ? thinkingWord(run.id, now - Date.parse(live.since)) : live.words);
  const detail = words === null ? live.detail : null;
  const beside = live.beside.length === 0 || live.waits ? null : live.beside.length === 1 ? `Beside it runs: ${live.beside[0]}` : `Beside it run: ${live.beside.join(", ")}`;
  const more = [live.waits ? `${who} goes on when that is done` : null, beside, live.steps > 0 && allHere ? (live.steps === 1 ? "1 step so far" : `${live.steps} steps so far`) : null].filter((t) => t !== null);
  const opens = detail !== null || more.length > 0;
  return (
    <section aria-label={`What ${who} is doing`} className="flex min-w-0 flex-col">
      <button type="button" disabled={!opens} aria-expanded={opens ? open : undefined} onClick={() => setOpen(!open)} className="group/live flex min-h-7 max-w-full min-w-0 items-center gap-2 self-start text-left pointer-coarse:min-h-11">
        <span aria-hidden className="live-mark size-3 shrink-0 rounded-full" />
        <span key={said} className="live-words relative min-w-0 animate-appear truncate">
          {said}
          <span aria-hidden className="live-light absolute inset-0 overflow-hidden">
            <span className="block truncate text-ink">{said}</span>
          </span>
        </span>
        <span aria-hidden className="shrink-0 text-xs text-quiet tabular-nums">{ranText(now - Date.parse(live.since))}</span>
        {opens && <Icon name={open ? "down" : "right"} size={13} className={`shrink-0 text-quiet group-hover/live:opacity-100 group-focus-visible/live:opacity-100 pointer-coarse:opacity-100 ${open ? "" : "opacity-0"}`} />}
      </button>
      {open && opens && (
        <div className="ml-[5.5px] flex min-w-0 flex-col gap-0.5 border-l border-line py-0.5 pl-[13.5px] text-sm text-quiet">
          {detail !== null && <p className="font-mono text-xs [overflow-wrap:anywhere]">{detail}</p>}
          {more.map((t) => (
            <p key={t} className="[overflow-wrap:anywhere]">{t}</p>
          ))}
        </div>
      )}
    </section>
  );
}
