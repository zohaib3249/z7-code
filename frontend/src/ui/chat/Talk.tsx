import { use, useLayoutEffect, useRef, useState } from "react";
import { clock } from "../../../../shared/clock.ts";
import { type Letter, MAIN } from "../../logic/letters.ts";
import { Icon } from "../icons.tsx";
import { OpenAgent, Reply } from "./Rows.tsx";

/** Beside the colours of the page, so that two agents are told apart at a glance. */
const COLOURS = ["bg-violet", "bg-teal", "bg-good", "bg-ask"];
const colourOf = (name: string) => COLOURS[[...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) % COLOURS.length]!;

/** The first letter of an agent's own name, in its colour. */
export function Face({ name, small = false }: { name: string; small?: boolean }) {
  const own = name.split(": ").at(-1)!;
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full font-medium select-none ${small ? "size-[18px] text-[10px]" : "size-6 text-xs"} ${name === MAIN ? "bg-main text-on-main" : `${colourOf(own)} text-page`}`}>
      {name === MAIN ? <Icon name="flows" size={small ? 11 : 14} /> : own.charAt(0)}
    </span>
  );
}

/** What the main agent and those it started wrote to each other, as a talk. An answer stands under its question. */
export function Talk({ letters }: { letters: readonly (Letter & { key: string })[] }) {
  return (
    <section aria-label="Agents talk to each other" className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-card px-3.5 py-3">
      {letters.map((l, i) => (
        <Words key={l.key} letter={l} under={l.answers !== null && letters.slice(0, i).some((q) => q.key === l.answers)} />
      ))}
    </section>
  );
}

function Words({ letter: { from, to, text, state, open, agent, at, asks }, under }: { letter: Letter; under: boolean }) {
  const show = use(OpenAgent);
  const name = from === MAIN ? to : from;
  return (
    <article aria-label={`${from} to ${to}`} className={`flex min-w-0 gap-2.5 ${under ? "ml-3 border-l-2 border-line pl-[22px]" : ""}`}>
      <Face name={from} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex min-h-6 items-center gap-2 text-sm text-quiet">
          <span className="min-w-0 truncate">
            <span className="font-medium text-ink">{from}</span> {under ? "answers" : asks ? "asks" : "to"} {!under && <span className={asks ? "" : "text-ink"}>{asks && to === MAIN ? "the main agent" : to}</span>}
          </span>
          <time dateTime={at} className="shrink-0 text-xs tabular-nums">
            {clock(at)}
          </time>
          {agent !== null && !under && (
            <button type="button" aria-label={`Open ${name} beside the chat`} className="ml-auto shrink-0 text-xs hover:text-ink pointer-coarse:min-h-10" onClick={() => show(agent)}>
              Open
            </button>
          )}
        </p>
        <Long text={text} />
        <p className={`flex items-center gap-1.5 text-xs ${open && asks ? "text-ask" : "text-quiet"}`}>
          {open ? <span aria-hidden className={`size-1.5 shrink-0 animate-pulse rounded-full motion-reduce:animate-none ${asks ? "bg-ask" : "bg-good"}`} /> : /^(Read|Answered)$/.test(state) && <Icon name="check" size={12} />}
          {state}
        </p>
      </div>
    </article>
  );
}

/** The beginning of a long one, and the rest on a press: no scroll bar inside the chat. */
function Long({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const [isLong, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || all) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 4);
    measure();
    const sees = new ResizeObserver(measure);
    sees.observe(el);
    return () => sees.disconnect();
  }, [text, all]);
  return (
    <>
      <div ref={box} className={all ? "" : `max-h-44 overflow-hidden ${isLong ? "mask-b-from-70%" : ""}`}>
        <Reply text={text} />
      </div>
      {(isLong || all) && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="self-start text-sm text-quiet hover:text-ink pointer-coarse:min-h-10">
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}
