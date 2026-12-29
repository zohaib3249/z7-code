import { useState } from "react";
import { laterLine, type Later, type When } from "../../../../shared/later.ts";
import { formOf, type LaterForm, saysWhen, soonChoices, startForm, whenOf } from "../../logic/later.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, IconButton, Menu, TextField } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { StartProgram } from "./Programs.tsx";

const DAYS = [1, 2, 3, 4, 5, 6, 0];
const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Beside Send: not now, or something that goes on by itself. */
export function SendLater({ client, threadId, canSend, connected, programs, onPick }: { client: WsClient; threadId: string; canSend: boolean; connected: boolean; /** One can be started here. */ programs: boolean; onPick: (when: When) => void }) {
  const [open, setOpen] = useState<"once" | "again" | "program" | null>(null);
  return (
    <>
      <Menu
        label={!programs ? "Send later" : canSend ? "Send later or start a program" : "Start a program"}
        icon="clock"
        disabled={!connected || (!canSend && !programs)}
        className="size-8! pointer-coarse:size-10!"
        items={[
          ...(!canSend
            ? []
            : [
                // Counted from the click, not from when this was drawn.
                ...soonChoices(new Date()).map(({ text }, i) => ({ text, onPick: () => onPick({ at: soonChoices(new Date())[i]!.at }) })),
                { text: "Pick a time…", onPick: () => setOpen("once") },
                { text: "Again and again…", onPick: () => setOpen("again") },
              ]),
          ...(programs ? [{ text: "Start a program…", onPick: () => setOpen("program") }] : []),
        ]}
      />
      {open === "program" && <StartProgram client={client} threadId={threadId} onClose={() => setOpen(null)} />}
      {(open === "once" || open === "again") && (
        <WhenDialog
          title="Send later"
          start={startForm(open === "again", new Date())}
          label="Plan it"
          onClose={() => setOpen(null)}
          onSave={async (when) => {
            setOpen(null);
            onPick(when);
          }}
        />
      )}
    </>
  );
}

/** What waits for its time in this chat, one line each. */
export function LaterRows({ client, threadId, connected }: { client: WsClient; threadId: string; connected: boolean }) {
  const rows = useAnswer(client, "later.list", { threadId }, ["later"]).data?.rows ?? [];
  if (rows.length === 0) return null;
  return (
    <ul aria-label="Planned for later" className="flex flex-col rounded-md border border-line">
      {rows.map((l) => (
        <Row key={l.id} client={client} l={l} connected={connected} />
      ))}
    </ul>
  );
}

function Row({ client, l, connected }: { client: WsClient; l: Later; connected: boolean }) {
  const who = useWho();
  const [changing, setChanging] = useState(false);
  const action = useAction({ again: true });
  const at = { threadId: l.threadId, id: l.id };
  const off = action.phase !== "ready" || !connected;
  const now = () => void action.run(() => client.request("later.now", at));
  return (
    <li className="border-line px-3 py-1 not-first:border-t">
      <div className="flex min-h-7 items-center gap-2">
        <Icon name="clock" size={14} className={`shrink-0 ${l.state === "missed" ? "text-ask" : "text-quiet"}`} />
        <p className="flex min-w-0 flex-1 flex-wrap gap-x-2 text-sm sm:flex-nowrap" title={l.text}>
          <span className={`max-w-full shrink-0 [overflow-wrap:anywhere] ${l.state === "missed" ? "text-ask" : ""}`}>{laterLine(l, new Date())}</span>
          <span className="min-w-0 truncate text-quiet">{l.by === "agent" ? `${who}: ${l.why ?? l.text}` : l.text || "Files and comments only"}</span>
        </p>
        {l.state === "missed" && (
          <Button className="px-2.5!" disabled={off} onClick={now}>
            Send now
          </Button>
        )}
        <Menu label="Change or send now" disabled={off} items={[{ text: "Change…", onPick: () => setChanging(true) }, ...(l.state === "missed" || l.nextAt === null ? [] : [{ text: "Send now", onPick: now }])]} />
        <IconButton icon="close" label="Remove" disabled={off} onClick={() => void action.run(() => client.request("later.remove", at))} />
      </div>
      <ErrorText>{action.error}</ErrorText>
      {changing && <WhenDialog title="Change what is planned" start={formOf(l, new Date())} text={l.text} label="Save" onClose={() => setChanging(false)} onSave={async (when, text) => {
        await client.request("later.change", { ...at, text, when });
        setChanging(false);
      }} />}
    </li>
  );
}

const UNITS = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
  { value: "days", label: "days" },
  { value: "weekdays", label: "days of the week" },
] as const;
const ENDS = [
  { value: "times", label: "After a number of times" },
  { value: "day", label: "On a day" },
] as const;

/** `text` only when it can be changed here too. */
function WhenDialog({ title, start, text: before, label, onClose, onSave }: { title: string; start: LaterForm; text?: string; label: string; onClose: () => void; onSave: (when: When, text: string) => Promise<void> }) {
  const [f, setForm] = useState(start);
  const [text, setText] = useState(before ?? "");
  const save = useAction({ again: true });
  const set = (patch: Partial<LaterForm>) => setForm({ ...f, ...patch });
  const when = whenOf(f);
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (when) void save.run(() => onSave(when, text));
        }}
      >
        {before !== undefined && <textarea aria-label="Message" rows={3} value={text} onChange={(e) => setText(e.target.value)} className="field field-sizing-content max-h-[30vh] resize-none" />}
        <div role="group" aria-label="How often" className="segments self-start">
          <button type="button" aria-pressed={!f.again} onClick={() => set({ again: false })}>
            Once
          </button>
          <button type="button" aria-pressed={f.again} onClick={() => set({ again: true })}>
            Again and again
          </button>
        </div>
        {f.again ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-12">Every</span>
              {f.unit !== "weekdays" && <TextField type="number" aria-label="How many" min={f.unit === "minutes" ? 5 : 1} step={1} value={Number.isNaN(f.n) ? "" : f.n} onChange={(e) => set({ n: e.target.valueAsNumber })} className="w-20" />}
              <Select aria-label="Minutes, hours or days" value={f.unit} options={UNITS} onPick={(unit) => set({ unit, n: unit === "minutes" ? 30 : 1 })} />
              {(f.unit === "days" || f.unit === "weekdays") && (
                <label className="flex items-center gap-2">
                  at
                  <TextField type="time" value={f.at} onChange={(e) => set({ at: e.target.value })} />
                </label>
              )}
            </div>
            {f.unit === "weekdays" && (
              <div role="group" aria-label="Days of the week" className="flex flex-wrap gap-1.5">
                {DAYS.map((d) => {
                  const on = f.days.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} aria-label={LONG[d]} onClick={() => set({ days: on ? f.days.filter((x) => x !== d) : [...f.days, d] })} className={`min-h-8 min-w-11 rounded-md border px-2 text-sm pointer-coarse:min-h-10 ${on ? "border-accent bg-picked" : "border-edge text-quiet hover:border-quiet hover:text-ink"}`}>
                      {SHORT[d]}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-12">Ends</span>
              <Select aria-label="When it ends" value={f.end} options={ENDS} onPick={(end) => set({ end })} />
              {f.end === "times" && <TextField type="number" aria-label="How many times" min={1} max={500} value={Number.isNaN(f.times) ? "" : f.times} onChange={(e) => set({ times: e.target.valueAsNumber })} className="w-20" />}
              {f.end === "day" && <TextField type="date" aria-label="Last day" value={f.lastDay} onChange={(e) => set({ lastDay: e.target.value })} />}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <TextField type="date" aria-label="Day" value={f.day} onChange={(e) => set({ day: e.target.value })} />
            <span>at</span>
            <TextField type="time" aria-label="Time" value={f.time} onChange={(e) => set({ time: e.target.value })} />
          </div>
        )}
        <div className="flex flex-col gap-1 text-sm">
          <p>{when ? saysWhen(when, new Date()) : "Fill in the empty fields."}</p>
          <p className="text-quiet">Works only while this computer is awake and Z7 Code runs.{f.again && " It also stops after three failures in a row, or when this chat reaches its limit of time."}</p>
        </div>
        <ErrorText>{save.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button type="button" look="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" look="main" disabled={when === null || save.phase !== "ready"}>
            {label}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
