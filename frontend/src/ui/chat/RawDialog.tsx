import { useState } from "react";
import type { RawEntry, RawHelper } from "../../../../shared/context.ts";
import { fits, grouped, type Group, ROLES, sizeText, type Shows } from "../../logic/rawContext.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Segments } from "../database/ConnectionForm.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";

const COLOR: Record<RawEntry["role"], string> = { system: "text-quiet", user: "text-accent", assistant: "text-good", tool: "text-ask" };
const NAME: Record<RawEntry["role"], string> = { system: "System", user: "User", assistant: "Assistant", tool: "Tool" };

/** All of a chat word for word, from its first message on: on top what the model has in view now, on a ground of its own, below what it had before, then what its helpers had. Only shown when it is turned on in Settings. */
export function RawDialog({ client, threadId, name, onClose }: { client: WsClient; threadId: string; name: string; onClose: () => void }) {
  const { data, error, refresh } = useAnswer(client, "thread.raw", { threadId }, []);
  const [shows, setShows] = useState<Shows>("all");
  const [words, setWords] = useState("");
  const now = (data?.entries ?? []).filter((e) => fits(e, shows, words));
  const past = (data?.past ?? []).filter((e) => fits(e, shows, words));
  const helpers = (data?.helpers ?? []).filter((h) => h.name.toLowerCase().includes(words.trim().toLowerCase()));
  const empty = data !== null && data !== undefined && data.entries.length + data.past.length === 0;
  const row = (e: RawEntry) => <Entry key={e.id} client={client} threadId={threadId} e={e} />;
  return (
    <Dialog title="Raw context" onClose={onClose} className="h-[92dvh] w-[min(64rem,96vw)]!">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Segments label="Show" value={shows} all={ROLES} onPick={setShows} />
        <TextField aria-label="Find in it" placeholder="Find" value={words} onChange={(e) => setWords(e.target.value)} className="min-w-32 flex-1" />
        <Button onClick={refresh}>Refresh</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-6">
        <ErrorText>{error}</ErrorText>
        {!data && !error && <p className="text-quiet">Loading…</p>}
        {empty && <p className="text-quiet">Nothing yet. Send a message first, then look again.</p>}
        {data && !empty && now.length + past.length + helpers.length === 0 && <p className="text-quiet">Nothing here has these words. Longer parts are only searched at their beginning.</p>}
        {data && now.length > 0 && (
          <Part whole title="In view now" about={data.from === "sent" ? `All that ${name} gets with your next message, oldest first.` : `What the app sent ${name} and what came back, oldest first. What ${name} adds itself, like its own instructions, is not known here.`} entries={now} look="bg-said" words={words} row={row} />
        )}
        {data && past.length > 0 && <Part title="Before, no longer in view" about={`${name} does not see this any more: the chat was made shorter, went on from an earlier one, a message was taken back, or the instructions changed since. Oldest first${span(past)}.`} entries={past} look="border border-line" words={words} row={row} />}
        {data && helpers.length > 0 && (
          <section aria-label="Helpers" className="mb-4 rounded-lg border border-line px-3 pt-2.5 pb-1">
            <div className="flex items-baseline gap-2">
              <h3 className="flex-1 font-medium">Helpers (sub-agents)</h3>
              <span className="text-xs text-quiet tabular-nums">{helpers.length}</span>
            </div>
            <p className="pb-1.5 text-sm text-quiet">Each had a context of its own. {name} only got its answer. Open one to see all of it.</p>
            <ul>{helpers.map((h) => <Helper key={h.id} client={client} threadId={threadId} helper={h} shows={shows} />)}</ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
function span(entries: readonly RawEntry[]): string {
  const days = entries.flatMap((e) => (e.at === null ? [] : [day(e.at)]));
  return days.length === 0 ? "" : days[0] === days.at(-1) ? `, from ${days[0]}` : `, from ${days[0]} to ${days.at(-1)}`;
}

function Helper({ client, threadId, helper, shows }: { client: WsClient; threadId: string; helper: RawHelper; shows: Shows }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role="assistant" label="Helper" what={helper.name} side={day(helper.at)} />
      {open && <OfHelper client={client} threadId={threadId} helper={helper.id} shows={shows} />}
    </li>
  );
}

function OfHelper({ client, threadId, helper, shows }: { client: WsClient; threadId: string; helper: string; shows: Shows }) {
  const { data, error } = useAnswer(client, "thread.rawHelper", { threadId, helper }, []);
  const entries = (data?.entries ?? []).filter((e) => fits(e, shows, ""));
  return (
    <div className="pb-2 pl-5">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="py-1.5 text-quiet">Loading…</p>}
      {data && entries.length === 0 && <p className="py-1.5 text-quiet">Nothing of this kind is here.</p>}
      <Rows entries={entries} words="" row={(e) => <Entry key={e.id} client={client} threadId={threadId} helper={helper} e={e} />} />
    </div>
  );
}

/** A very long chat has tens of thousands. */
const AT_ONCE = 300;

function Part({ title, about, entries, look, words, row, whole = false }: { whole?: boolean; title: string; about: string; entries: readonly RawEntry[]; look: string; words: string; row: (e: RawEntry) => React.ReactNode }) {
  return (
    <section aria-label={title} className={`mb-4 rounded-lg px-3 pt-2.5 pb-1 ${look}`}>
      <div className="flex items-baseline gap-2">
        <h3 className="flex-1 font-medium">{title}</h3>
        <span className="text-xs text-quiet tabular-nums">{entries.length === 1 ? "1 part" : `${entries.length} parts`}, {sizeText(entries.reduce((n, e) => n + e.letters, 0))}</span>
      </div>
      <p className="pb-1.5 text-sm text-quiet">{about}</p>
      <Rows whole={whole} entries={entries} words={words} row={row} />
    </section>
  );
}

/** Of a long list the newest, or from the very first one on when asked. */
function Rows({ entries, words, row, whole = false }: { whole?: boolean; entries: readonly RawEntry[]; words: string; row: (e: RawEntry) => React.ReactNode }) {
  const [most, setMost] = useState(AT_ONCE);
  const [first, setFirst] = useState(false);
  const hidden = whole ? 0 : Math.max(0, entries.length - most);
  const turn = (to: boolean) => {
    setFirst(to);
    setMost(AT_ONCE);
  };
  const more = <Button look="quiet" onClick={() => setMost(most + AT_ONCE)}>Show {Math.min(hidden, AT_ONCE)} {first ? "newer" : "older"} ones of {hidden.toLocaleString()}</Button>;
  return (
    <>
      {!whole && entries.length > AT_ONCE && (
        <div className="flex flex-wrap items-center gap-2 pb-1">
          <Button look="quiet" onClick={() => turn(!first)}>{first ? "Show the newest" : "Show from the start"}</Button>
          {hidden > 0 && !first && more}
        </div>
      )}
      <ul>
        {grouped(first ? entries.slice(0, entries.length - hidden) : entries.slice(hidden)).map((g) => ("entries" in g ? <Many key={`${g.entries[0]!.id} ${words !== ""}`} group={g} open={words !== ""} row={row} /> : row(g)))}
      </ul>
      {hidden > 0 && first && more}
    </>
  );
}

const Head = ({ open, onToggle, role, what, side, label = NAME[role] }: { label?: string; open: boolean; onToggle: () => void; role: RawEntry["role"]; what: string; side: string }) => (
  <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-2 rounded-sm py-1.5 text-left hover:bg-hover">
    <Icon name="down" size={12} className={`shrink-0 text-quiet transition-transform ${open ? "" : "-rotate-90"}`} />
    <span className={`w-18 shrink-0 text-xs font-medium ${COLOR[role]}`}>{label}</span>
    <span className="min-w-0 flex-1 truncate font-medium">{what}</span>
    <span className="shrink-0 text-xs text-quiet tabular-nums">{side}</span>
  </button>
);

function Many({ group: { name, entries }, row, open: first }: { group: Group; row: (e: RawEntry) => React.ReactNode; open: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role="system" what={`${name}: ${entries.length}`} side={sizeText(entries.reduce((n, e) => n + e.letters, 0))} />
      {!open && <p className="truncate pb-1.5 pl-[6.5rem] text-sm text-quiet">{[...new Set(entries.map((e) => e.what.replace(/^Tool /, "")))].join(", ")}</p>}
      {open && <ul className="pl-5">{entries.map(row)}</ul>}
    </li>
  );
}

function Entry({ client, threadId, e, helper }: { client: WsClient; threadId: string; e: RawEntry; helper?: string }) {
  const [open, setOpen] = useState(e.role === "user" || e.what === "Says");
  const [whole, setWhole] = useState<string | null>(null);
  const load = useOnce();
  const text = whole ?? e.text;
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role={e.role} what={e.what} side={sizeText(e.letters)} />
      {!open && <p className="truncate pb-1.5 pl-[6.5rem] text-sm text-quiet">{e.text.slice(0, 200) || "Empty"}</p>}
      {open && (
        <div className="pb-3 pl-5">
          <pre className={`rounded-md bg-raised px-3 py-2 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere] ${e.bad ? "text-bad" : ""}`}>{text || "Empty"}</pre>
          {text.length < e.letters && (
            <Button look="quiet" disabled={load.busy} onClick={() => load.run(async () => setWhole((await client.request("thread.rawText", { threadId, id: e.id, ...(helper === undefined ? {} : { helper }) })).text))}>
              Show all of it, {sizeText(e.letters)}
            </Button>
          )}
          <ErrorText>{load.error}</ErrorText>
        </div>
      )}
    </li>
  );
}
