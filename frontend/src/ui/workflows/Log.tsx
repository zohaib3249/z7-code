import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FlowJob, FlowLine, FlowStep } from "../../../../shared/workflows.ts";
import { plainError } from "../../logic/errors.ts";
import { addLines, grouped, isGoing, isOpenStep, lasted, type Shown } from "../../logic/workflows.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText } from "../bits.tsx";
import { useNow } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { FlowSign } from "./Parts.tsx";

const ASK_MS = 700;
/** So many of a step are drawn, the last ones first, and so many more with each press. */
const MOST = 1_500;
const LINE: Record<FlowLine["kind"], string> = { out: "", command: "text-accent", group: "", end: "", error: "text-bad", warning: "text-ask", notice: "text-quiet" };

/** Everything a job wrote so far, by its step; it grows while the job runs. */
function useLog(client: WsClient, id: string, job: string, going: boolean): { of: ReadonlyMap<number, readonly FlowLine[]>; error: string | null } {
  const [state, setState] = useState<{ of: ReadonlyMap<number, readonly FlowLine[]>; error: string | null }>({ of: new Map(), error: null });
  const next = useRef(0);
  const all = useRef(new Map<number, FlowLine[]>());
  useEffect(() => {
    let off = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        // Once more after the end, for what was written last.
        for (;;) {
          const from = next.current;
          const got = await client.request("workflows.log", { id, job, from });
          if (off) return;
          next.current = got.next;
          if (got.lines.length > 0) {
            addLines(all.current, got.lines);
            setState({ of: all.current, error: null });
          }
          if (got.next === from) break;
        }
      } catch (err) {
        if (!off) setState((was) => ({ ...was, error: plainError(err) }));
      }
      if (!off && going) timer = setTimeout(() => void ask(), ASK_MS);
    };
    void ask();
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [client, id, job, going]);
  return state;
}

/** The steps of a job, each with what it wrote. */
export function JobLog({ client, id, job }: { client: WsClient; id: string; job: FlowJob }) {
  const going = isGoing(job);
  const { of, error } = useLog(client, id, job.key, going);
  const now = useNow(going ? 1_000 : 60_000);
  /** What the user opened or closed; the rest opens by itself. */
  const [picked, setPicked] = useState<ReadonlyMap<number, boolean>>(new Map());
  if (job.steps.length === 0) return <p className="px-4 py-3 text-sm text-quiet">{job.note ?? (going ? "Waits for its turn." : "Nothing of it was run.")}</p>;
  return (
    <div>
      {job.note && <p className={`border-b border-line px-4 py-2.5 text-sm [overflow-wrap:anywhere] ${job.state === "failed" ? "text-bad" : "text-quiet"}`}>{job.note}</p>}
      <ErrorText>{error}</ErrorText>
      <ol>
        {job.steps.map((s, i) => {
          const lines = of.get(i) ?? [];
          const open = picked.get(i) ?? isOpenStep(s);
          return (
            <li key={i} className="border-line not-first:border-t">
              <button type="button" aria-expanded={open} disabled={lines.length === 0 && s.note === null} onClick={() => setPicked(new Map(picked).set(i, !open))} className="flex min-h-10 w-full items-center gap-2.5 px-4 py-1.5 text-left enabled:hover:bg-hover">
                <Icon name="right" size={12} className={`shrink-0 text-quiet transition-transform ${open && lines.length > 0 ? "rotate-90" : ""} ${lines.length === 0 ? "invisible" : ""}`} />
                <FlowSign state={s.state} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.name}</span>
                <span className="shrink-0 text-sm text-quiet tabular-nums">{s.state === "skipped" ? "Skipped" : lasted(s, now)}</span>
              </button>
              {s.note && <p className={`pr-4 pb-2 pl-[52px] text-sm [overflow-wrap:anywhere] ${s.state === "failed" ? "text-bad" : "text-quiet"}`}>{s.note}</p>}
              {open && lines.length > 0 && <Lines lines={lines} step={s} />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Lines({ lines, step }: { lines: readonly FlowLine[]; step: FlowStep }) {
  /** The first that is drawn, as long as not too many come after it. Null = the last ones, moving on while it grows. */
  const [from, setFrom] = useState<{ line: number; most: number } | null>(null);
  const cut = Math.max(0, from?.line ?? 0, lines.length - (from?.most ?? MOST));
  const hold = (line: number) => setFrom({ line, most: lines.length - line + 3 * MOST });
  const box = useRef<HTMLDivElement>(null);
  /** Stays at the end while it grows, unless the user scrolled up. */
  const atEnd = useRef(step.state === "running" || step.state === "failed" || lines.length > MOST);
  useLayoutEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines.length]);
  /** From the bottom: what is read stays where it is when older ones come above it. */
  const held = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (held.current !== null && box.current) box.current.scrollTop = box.current.scrollHeight - held.current;
    held.current = null;
  }, [cut]);
  const older = () => {
    held.current = box.current!.scrollHeight - box.current!.scrollTop;
    atEnd.current = false;
    hold(Math.max(0, cut - MOST));
  };
  const scrolled = (el: HTMLElement) => {
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (!atEnd.current && from === null) hold(cut);
    else if (atEnd.current && step.state === "running") setFrom(null);
  };
  return (
    <div ref={box} onScroll={(e) => scrolled(e.currentTarget)} role="log" aria-label={`What “${step.name}” wrote`} aria-live="off" tabIndex={0} className="max-h-[60vh] overflow-y-auto [overflow-anchor:none] border-t border-line bg-raised py-2 font-mono text-xs leading-5">
      {cut > 0 && (
        <button type="button" onClick={older} className="px-4 pb-1 font-sans text-sm text-quiet underline underline-offset-2 hover:text-ink">
          Show older ({cut.toLocaleString("en")} lines)
        </button>
      )}
      <Rows of={grouped(lines.slice(cut))} from={cut} />
    </div>
  );
}

const Rows = ({ of, from }: { of: readonly Shown[]; from: number }) =>
  of.map((s) =>
    s.kind === "group" ? (
      <details key={s.n} className="group">
        <summary className="flex cursor-pointer list-none items-start hover:bg-hover">
          <Number n={from + s.n} />
          <Icon name="right" size={11} className="mt-1 mr-1.5 shrink-0 text-quiet transition-transform group-open:rotate-90" />
          <span className="min-w-0 flex-1 pr-4 [overflow-wrap:anywhere]">{s.title}</span>
        </summary>
        <div className="pl-4">
          <Rows of={s.lines} from={from} />
        </div>
      </details>
    ) : (
      <div key={s.n} className="flex items-start">
        <Number n={from + s.n} />
        <span className={`min-w-0 flex-1 pr-4 whitespace-pre-wrap [overflow-wrap:anywhere] ${LINE[s.line.kind]}`}>{s.line.text || " "}</span>
      </div>
    ),
  );
const Number = ({ n }: { n: number }) => (
  <span aria-hidden className="w-12 shrink-0 pr-3 text-right text-quiet select-none tabular-nums">
    {n}
  </span>
);
