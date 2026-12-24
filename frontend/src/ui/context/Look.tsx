import { useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, ContextView, ContextWhat } from "../../../../shared/protocol.ts";
import { clock, linesText, partOf, seconds, WHOLE, type MeetingPart } from "../../../../shared/meeting.ts";
import { lengthText, LONG, speakers, whenText } from "../../logic/context.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, TextField } from "../bits.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Said } from "./Said.tsx";

const FIRST = 40;

/** What was understood, and which part of it goes along. */
export function Look({ client, id, onBack, onAdd }: { client: WsClient; id: string; onBack: () => void; onAdd: (files: Attachment[]) => void }) {
  const { data, error } = useAnswer(client, "contexts.get", { id }, ["contexts", "jobs"]);
  return (
    <div className="flex min-w-0 flex-col md:min-h-0 md:flex-1">
      <div className="px-3 pt-3">
        <Button look="quiet" autoFocus className="px-2!" onClick={onBack}>
          <Icon name="back" size={14} />
          Back
        </Button>
      </div>
      {data ? <Loaded client={client} c={data} onAdd={onAdd} /> : <div className="p-5">{error ? <ErrorText>{error}</ErrorText> : <p className="text-quiet">Loading…</p>}</div>}
    </div>
  );
}

function Loaded({ client, c, onAdd }: { client: WsClient; c: ContextView; onAdd: (files: Attachment[]) => void }) {
  const [title, setTitle] = useState(c.title);
  const [part, setPart] = useState<MeetingPart>(WHOLE);
  const [what, setWhat] = useState<readonly ContextWhat[]>(["all"]);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const talk = useMemo(() => speakers(c.lines), [c.lines]);
  const meeting = c.kind === "meeting";
  const text = useMemo(() => (meeting ? linesText(partOf(c.lines, part)) : c.text), [meeting, c.lines, c.text, part]);
  const rows = useMemo(() => text.split("\n").length, [text]);
  const last = c.lines.findLast((l) => l.t !== null)?.t ?? null;
  // One that was just written is what the user asked for.
  const had = useRef(c.summary);
  useEffect(() => {
    if (had.current === null && c.summary !== null) setWhat((w) => [...new Set<ContextWhat>([...w, "summary"])]);
    had.current = c.summary;
  }, [c.summary]);
  const picked = what.filter((w) => w === "all" || c.summary !== null);
  const toggle = (w: ContextWhat) => setWhat(what.includes(w) ? what.filter((x) => x !== w) : [...what, w]);
  const isPart = part.people !== null || part.from !== null || part.to !== null;
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      onAdd((await client.request("contexts.attach", { id: c.id, title, part, what: [...picked] })).files);
    } catch (err) {
      setError(plainError(err));
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 pt-2 pb-5 md:min-h-0 md:flex-1 md:overflow-y-auto">
        <label className="flex flex-col gap-1.5 text-sm text-quiet">
          Name
          <TextField value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-quiet [overflow-wrap:anywhere]">
          <span>{c.place}</span>
          <span>{c.at ? whenText(c.at) : "No date in it"}</span>
          {last !== null && last > 0 && <span>{clock(last).replace(/^00:/, "")} long</span>}
          <span>{c.people.length === 0 ? "Nobody is named in it" : c.people.length === 1 ? "1 person" : `${c.people.length} people`}</span>
          <span>{lengthText(c.size)}</span>
          {c.link && (
            <a href={c.link} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
              Open in {meeting ? "Google Docs" : "Slack"}
            </a>
          )}
        </p>
        {c.note && <p className="text-sm text-ask">{c.note}</p>}

        {meeting && talk.length > 1 && <Who talk={talk} picked={part.people} onPick={(people) => setPart({ ...part, people })} />}
        {meeting && last !== null && last > 0 && <When last={last} onPick={(from, to) => setPart((p) => ({ ...p, from, to }))} />}

        <section aria-label="What goes along" className="rounded-lg border border-line bg-page p-3.5">
          {text === "" ? (
            <p className="text-sm text-ask">Nothing was said in this part. Pick more people or a longer time.</p>
          ) : (
            <>
              <Said text={text} people={c.people} {...(all ? {} : { most: FIRST })} />
              {!all && rows > FIRST && (
                <button type="button" onClick={() => setAll(true)} className="mt-2.5 text-sm text-accent underline underline-offset-2">
                  Show the other {(rows - FIRST).toLocaleString("en-GB")} lines
                </button>
              )}
            </>
          )}
        </section>
        <Summary client={client} c={c} />
      </div>

      <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-card px-5 py-3 max-md:sticky max-md:bottom-0">
        <Tick on={what.includes("all")} onChange={() => toggle("all")}>
          {meeting ? (isPart ? "This part" : "Every word") : "The messages"} <span className="text-quiet">{lengthText(text.length)}</span>
        </Tick>
        {c.summary !== null && (
          <Tick on={what.includes("summary")} onChange={() => toggle("summary")}>
            The summary
          </Tick>
        )}
        <Button look="main" className="ml-auto" disabled={busy || picked.length === 0 || title.trim() === "" || (picked.includes("all") && text === "")} onClick={() => void add()}>
          {busy ? "Adding…" : "Add to the message"}
        </Button>
        {picked.includes("all") && text.length > LONG && <p className="w-full text-xs text-quiet">This is long. Claude gets the beginning at once and reads the rest when it needs it.</p>}
        <ErrorText>{error}</ErrorText>
      </footer>
    </>
  );
}

const Tick = ({ on, onChange, children }: { on: boolean; onChange: () => void; children: React.ReactNode }) => (
  <label className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
    <input type="checkbox" checked={on} onChange={onChange} />
    <span>{children}</span>
  </label>
);

function Who({ talk, picked, onPick }: { talk: { name: string; percent: number }[]; picked: string[] | null; onPick: (people: string[] | null) => void }) {
  const toggle = (name: string) => {
    // From "everybody" the first press means: only this one.
    const next = picked === null ? [name] : picked.includes(name) ? picked.filter((p) => p !== name) : [...picked, name];
    onPick(next.length === 0 || next.length === talk.length ? null : next);
  };
  const look = (on: boolean) => `min-h-8 rounded-md px-2.5 text-sm ${on ? "bg-picked" : "text-quiet hover:bg-hover hover:text-ink"}`;
  return (
    <div role="group" aria-label="What these people said" className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-sm text-quiet">What</span>
      <button type="button" aria-pressed={picked === null} onClick={() => onPick(null)} className={look(picked === null)}>
        Everybody
      </button>
      {talk.slice(0, 30).map((t) => (
        <button key={t.name} type="button" aria-pressed={picked?.includes(t.name) ?? false} title={`${t.percent} % of what was said`} onClick={() => toggle(t.name)} className={look(picked?.includes(t.name) ?? false)}>
          {t.name}
        </button>
      ))}
      <span className="ml-1 text-sm text-quiet">said</span>
    </div>
  );
}

function When({ last, onPick }: { last: number; onPick: (from: number | null, to: number | null) => void }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const read = (typed: string) => (typed.trim() === "" ? null : seconds(typed));
  const wrong = (typed: string) => typed.trim() !== "" && seconds(typed) === null;
  const change = (nextFrom: string, nextTo: string) => {
    setFrom(nextFrom);
    setTo(nextTo);
    if (!wrong(nextFrom) && !wrong(nextTo)) onPick(read(nextFrom), read(nextTo));
  };
  const field = "w-[92px] text-center font-mono text-sm";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-quiet">
      <label className="flex items-center gap-2">
        From
        <TextField value={from} onChange={(e) => change(e.target.value, to)} placeholder="00:00" aria-invalid={wrong(from)} className={field} />
      </label>
      <label className="flex items-center gap-2">
        to
        <TextField value={to} onChange={(e) => change(from, e.target.value)} placeholder={clock(last).replace(/^00:/, "")} aria-invalid={wrong(to)} className={field} />
      </label>
      {wrong(from) || wrong(to) ? <span className="text-ask">Write a time like 12:30</span> : from === "" && to === "" ? <span>The whole time</span> : <Button look="quiet" className="px-2!" onClick={() => change("", "")}>The whole time</Button>}
    </div>
  );
}

function Summary({ client, c }: { client: WsClient; c: ContextView }) {
  const once = useOnce();
  const running = c.job?.status === "running";
  const make = () => once.run((commandId) => client.request("contexts.sum", { id: c.id, commandId }));
  if (c.summary !== null)
    return (
      <section aria-label="Summary">
        <h3 className="mb-1 text-sm font-medium">Summary by Claude</h3>
        <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{c.summary}</p>
      </section>
    );
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button disabled={once.busy || running} onClick={make}>
        {running ? "Claude reads it…" : "Make a short summary"}
      </Button>
      {running ? (
        <Button look="quiet" onClick={() => void client.request("jobs.stop", { id: c.job!.id }).catch(() => {})}>
          Stop
        </Button>
      ) : (
        <p className="flex-[1_1_220px] text-sm text-quiet">What was decided, what is open, and who does what. It uses a little of your Claude limit.</p>
      )}
      <ErrorText>{once.error ?? (c.job?.status === "failed" ? c.job.error : null)}</ErrorText>
    </div>
  );
}
