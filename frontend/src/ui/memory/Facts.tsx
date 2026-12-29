import { type FormEvent, useState } from "react";
import type { MemoryFact, MemoryPriority } from "../../../../shared/protocol.ts";
import { PRIORITIES, PRIORITY_WORDS } from "../../../../shared/memory.ts";
import { type MemoryPlace, placeKey, WHEN } from "../../logic/memory.ts";
import { chatHref } from "../../logic/route.ts";
import { atWords } from "../../logic/backups.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Link, TextField } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** What a new one starts with, or the one that is changed. */
export type FactDraft = Pick<MemoryFact, "topic" | "text" | "priority" | "level" | "owner"> & { id: number | null };

/** What is remembered, each with its buttons. `off` = only to read. */
export function Facts({ client, facts, places, inChat, off = false, priority = false }: { client: WsClient; facts: readonly MemoryFact[]; places: readonly MemoryPlace[]; /** The chat it is shown beside: no link to itself. */ inChat?: string; off?: boolean; /** Say it with each one. */ priority?: boolean }) {
  const [open, setOpen] = useState<MemoryFact | null>(null);
  const [gone, setGone] = useState<MemoryFact | null>(null);
  const act = useAction({ again: true });
  return (
    <>
      {gone && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 py-1 text-sm text-quiet">
          <span className="min-w-0 [overflow-wrap:anywhere]">“{gone.topic}” is forgotten.</span>
          <button type="button" className="underline underline-offset-2 hover:text-ink" onClick={() => void act.run(async () => (await client.request("memory.back", { id: gone.id }), setGone(null)))}>
            Bring it back
          </button>
        </p>
      )}
      <ErrorText>{act.error}</ErrorText>
      {facts.length > 0 && (
        <ul className="rows">
          {facts.map((f) => (
            <Fact key={f.id} f={f} inChat={inChat} off={off} priority={priority} onChange={() => setOpen(f)} onRemove={() => void act.run(async () => (await client.request("memory.remove", { id: f.id }), setGone(f)))} />
          ))}
        </ul>
      )}
      {open && <FactDialog client={client} draft={open} places={places} onClose={() => setOpen(null)} />}
    </>
  );
}

function Fact({ f, inChat, off, priority, onChange, onRemove }: { f: MemoryFact; inChat: string | undefined; off: boolean; priority: boolean; onChange: () => void; onRemove: () => void }) {
  const who = useWho();
  const [past, setPast] = useState(false);
  return (
    <li className="flex flex-col gap-0.5 py-2.5">
      <div className="flex flex-wrap items-start gap-x-3">
        <div className="min-w-0 flex-[1_1_220px]">
          <p className="text-sm text-quiet [overflow-wrap:anywhere]">{f.topic}</p>
          <p className="pt-0.5 [overflow-wrap:anywhere]">{f.text}</p>
          <p className="pt-0.5 text-xs text-quiet [overflow-wrap:anywhere]">
            {priority && `${PRIORITY_WORDS[f.priority]} · `}
            {f.by === "user" ? "You said this" : `${who} found this`}, {atWords(f.at)}
            {f.from && f.from.threadId !== inChat && (
              <>
                {" in "}
                <Link href={chatHref(f.from.threadId)} className="underline underline-offset-2 hover:text-ink">
                  {f.from.title}
                </Link>
              </>
            )}
            {f.before.length > 0 && (
              <>
                {" · "}
                <button type="button" aria-expanded={past} className="underline underline-offset-2 hover:text-ink" onClick={() => setPast(!past)}>
                  {past ? "Hide what it said before" : "What it said before"}
                </button>
              </>
            )}
          </p>
        </div>
        {!off && (
          <span className="-mr-3 -ml-2 flex shrink-0">
            <Button look="quiet" className="px-2!" aria-label={`Change: ${f.topic}`} onClick={onChange}>
              Change
            </Button>
            <Button look="quiet" className="px-2!" aria-label={`Forget: ${f.topic}`} onClick={onRemove}>
              Forget
            </Button>
          </span>
        )}
      </div>
      {f.changed.length > 0 && <p className="text-xs text-ask [overflow-wrap:anywhere]">{f.changed.join(", ")} changed since. Agents check this before they use it.</p>}
      {past && (
        <ul className="flex flex-col gap-1 border-l border-line pt-1 pl-3 text-sm text-quiet">
          {f.before.map((b, i) => (
            <li key={i} className="[overflow-wrap:anywhere]">
              {b.text} <span className="text-xs">({b.by === "user" ? "you" : who}, {atWords(b.at)})</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function FactDialog({ client, draft, places, onClose, then }: { client: WsClient; draft: FactDraft; places: readonly MemoryPlace[]; onClose: () => void; then?: (place: MemoryPlace) => void }) {
  const [topic, setTopic] = useState(draft.topic);
  const [text, setText] = useState(draft.text);
  const [priority, setPriority] = useState<MemoryPriority>(draft.priority);
  const [at, setAt] = useState(placeKey(draft));
  const save = useAction({ again: true });
  const place = places.find((p) => placeKey(p) === at) ?? places[0]!;
  const go = (e: FormEvent) => {
    e.preventDefault();
    void save.run(async () => {
      await client.request("memory.save", { id: draft.id, level: place.level, owner: place.owner, topic, text, priority });
      then?.(place);
      onClose();
    });
  };
  return (
    <Dialog title={draft.id === null ? "Remember something" : "Change what is remembered"} onClose={onClose}>
      <form onSubmit={go} className="flex flex-col gap-4 overflow-y-auto p-4">
        <label className="flex flex-col gap-1.5">
          <span className="text-sm">What it is about</span>
          <TextField autoFocus={draft.topic === ""} autoComplete="off" maxLength={80} placeholder="Export separator" value={topic} onChange={(e) => setTopic(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-sm">What agents should know</span>
          <textarea value={text} maxLength={400} placeholder="Exports use a semicolon, because Excel here reads it." onChange={(e) => setText(e.target.value)} className="field min-h-20 field-sizing-content max-h-[40vh] resize-none" />
          <span className="text-sm text-quiet">One or two sentences. No passwords or keys.</span>
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm">When agents get it</span>
          <Select aria-label="When agents get it" value={priority} options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_WORDS[p] }))} onPick={setPriority} />
          <span className="text-sm text-quiet">{WHEN[priority]}</span>
        </div>
        {places.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm">Holds for</span>
            <Select aria-label="Holds for" value={placeKey(place)} options={places.map((p) => ({ value: placeKey(p), label: p.title }))} onPick={setAt} />
          </div>
        )}
        <ErrorText>{save.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={save.phase !== "ready" || topic.trim() === "" || text.trim() === ""}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
