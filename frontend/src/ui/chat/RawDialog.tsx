import { useEffect, useRef, useState } from "react";
import type { RawAsk, RawEntry, RawFound, RawHelper, RawPart, RawShows } from "../../../../shared/context.ts";
import { added, edgeOf, grouped, type Group, opened, renewed, ROLES, sameAsk, sizeText } from "../../logic/rawContext.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Segments } from "../database/ConnectionForm.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";

const COLOR: Record<RawEntry["role"], string> = { system: "text-quiet", user: "text-accent", assistant: "text-good", tool: "text-ask" };
const NAME: Record<RawEntry["role"], string> = { system: "System", user: "User", assistant: "Assistant", tool: "Tool" };

/** So long after the last letter it is looked for. */
const WAIT_MS = 250;
const WORDS_MAX = 200;
/** Of whom: the chat itself, or one of its helpers. */
interface Whose {
  client: WsClient;
  threadId: string;
  helper?: string;
}
const partsText = (n: number) => (n === 1 ? "1 part" : `${n.toLocaleString("en")} parts`);
const helpersText = (n: number) => (n === 1 ? "1 helper" : `${n} helpers`);

/** All of a chat word for word, from its first message on: on top what the model has in view now, on a ground of its own, below what it had before, then what its helpers had. Only shown when it is turned on in Settings. */
export function RawDialog({ client, threadId, name, onClose }: { client: WsClient; threadId: string; name: string; onClose: () => void }) {
  const [shows, setShows] = useState<RawShows>("all");
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setWords(typed.trim()), WAIT_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const ask: RawAsk = { shows, words };
  const { data, error, refresh } = useAnswer(client, "thread.raw", { threadId, ...ask }, []);
  const wants = shows !== "all" || words !== "";
  // They are read for it, which takes longer: what is found in the chat doesn't wait for that.
  const find = useAnswer(client, "thread.rawFind", wants && data && data.helpers.length > 0 ? { threadId, ...ask } : null, []);
  const ready = typed.trim() === words && data !== null && sameAsk(data.asked, ask);
  const looked = !wants || data?.helpers.length === 0 || sameAsk(find.data?.asked, ask);
  const helpers: (RawHelper | RawFound)[] = !data || !looked ? [] : wants && data.helpers.length > 0 ? find.data!.helpers : data.helpers;
  const count = data ? data.now.parts + data.past.parts : 0;
  const inHelpers = helpers.reduce((n, h) => n + ("hits" in h ? h.hits : 0), 0);
  const failed = error ?? (looked ? null : find.error);
  const status = failed !== null && !(ready && looked) ? "" : !data ? "Loading…" : !ready ? "Searching…" : !wants ? `${partsText(count)}${helpers.length > 0 ? `, and ${helpersText(helpers.length)}` : ""}` : !looked ? `${partsText(count)} found in the chat. Still looking in ${helpersText(data.helpers.length)}…` : `${partsText(count)} found in the chat${data.helpers.length > 0 ? `, ${partsText(inHelpers)} in its helpers` : ""}`;
  const whose = { client, threadId };
  return (
    <Dialog title="Raw context" onClose={onClose} className="h-[92dvh] w-[min(64rem,96vw)]!">
      <div className="border-b border-line px-4 pt-2.5 pb-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Segments label="Show" value={shows} all={ROLES} onPick={setShows} />
          <TextField aria-label="Find in it" placeholder="Find" maxLength={WORDS_MAX} value={typed} onChange={(e) => setTyped(e.target.value)} className="min-w-32 flex-1" />
          <Button onClick={() => (refresh(), find.refresh())}>Refresh</Button>
        </div>
        <p role="status" className="min-h-5 pt-1 text-xs text-quiet tabular-nums">{status}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-6">
        <ErrorText>{failed}</ErrorText>
        {data?.empty && <p className="text-quiet">Nothing yet. Send a message first, then look again.</p>}
        {data && !data.empty && ready && looked && count + helpers.length === 0 && <p className="text-quiet">Nothing found. Try fewer or other words{shows === "all" ? "" : ", or pick “All” above"}.</p>}
        {data && (
          <div aria-busy={!ready} className={ready ? "" : "opacity-60"}>
            {data.now.parts > 0 && <Part whose={whose} of="now" title="In view now" about={data.from === "sent" ? `All that ${name} gets with your next message, oldest first.` : `What the app sent ${name} and what came back, oldest first. What ${name} adds itself, like its own instructions, is not known here.`} part={data.now} look="bg-said" ask={data.asked} />}
            {data.past.parts > 0 && <Part whose={whose} of="past" title="Before, no longer in view" about={`${name} does not see this any more: the chat was made shorter, went on from an earlier one, a message was taken back, or the instructions changed since. Oldest first${span(data.past)}.`} part={data.past} look="border border-line" ask={data.asked} />}
          </div>
        )}
        {helpers.length > 0 && (
          <section aria-label="Helpers" className="mb-4 rounded-lg border border-line px-3 pt-2.5 pb-1">
            <div className="flex items-baseline gap-2">
              <h3 className="flex-1 font-medium">Helpers (sub-agents)</h3>
              <span className="text-xs text-quiet tabular-nums">{helpers.length}</span>
            </div>
            <p className="pb-1.5 text-sm text-quiet">Each had a context of its own. {name} only got its answer. {wants ? "Open one to see what was found in it." : "Open one to see all of it."}</p>
            <ul>{helpers.map((h) => <Helper key={h.id} whose={{ ...whose, helper: h.id }} helper={h} ask={ask} />)}</ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
function span({ from, to }: RawPart): string {
  if (from === null || to === null) return "";
  return day(from) === day(to) ? `, from ${day(from)}` : `, from ${day(from)} to ${day(to)}`;
}

function Helper({ whose, helper, ask }: { whose: Whose; helper: RawHelper | RawFound; ask: RawAsk }) {
  const [open, setOpen] = useState(false);
  const hits = "hits" in helper ? helper.hits : null;
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role="assistant" label="Helper" what={helper.name} side={hits === null ? day(helper.at) : hits === 0 ? "only its name" : `${hits.toLocaleString("en")} found`} />
      {/* Only its name has the words: then all of it is what one looks for. */}
      {open && <OfHelper whose={whose} ask={hits === 0 ? { shows: "all", words: "" } : ask} />}
    </li>
  );
}

function OfHelper({ whose, ask }: { whose: Whose; ask: RawAsk }) {
  const { data, error } = useAnswer(whose.client, "thread.rawHelper", { threadId: whose.threadId, helper: whose.helper!, ...ask }, []);
  return (
    <div className="pb-2 pl-5">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="py-1.5 text-quiet">Loading…</p>}
      {data?.part.parts === 0 && <p className="py-1.5 text-quiet">Nothing of this kind is here.</p>}
      {data && <Rows whose={whose} of={{ helper: whose.helper! }} part={data.part} ask={data.asked} />}
    </div>
  );
}

type Of = "now" | "past" | { helper: string };

function Part({ whose, of, title, about, part, look, ask }: { whose: Whose; of: Of; title: string; about: string; part: RawPart; look: string; ask: RawAsk }) {
  return (
    <section aria-label={title} className={`mb-4 rounded-lg px-3 pt-2.5 pb-1 ${look}`}>
      <div className="flex items-baseline gap-2">
        <h3 className="flex-1 font-medium">{title}</h3>
        <span className="text-xs text-quiet tabular-nums">{partsText(part.parts)}, {sizeText(part.letters)}</span>
      </div>
      <p className="pb-1.5 text-sm text-quiet">{about}</p>
      <Rows whose={whose} of={of} part={part} ask={ask} />
    </section>
  );
}

/** The instructions, then the newest of the talk with older ones on request, or the talk from its very first one on. */
function Rows({ whose, of, part, ask }: { whose: Whose; of: Of; part: RawPart; ask: RawAsk }) {
  const [list, setList] = useState(() => opened(part, ask));
  const load = useOnce();
  // A new answer came: before anything of the old one is drawn with it.
  if (list.part !== part) setList(renewed(list, part, ask));
  const get = (to: "older" | "newer", at: string | null) => whose.client.request("thread.rawMore", { threadId: whose.threadId, of, to, at, ...list.ask });
  const more = () =>
    load.run(async () => {
      const at = edgeOf(list);
      const got = await get(list.fromStart ? "newer" : "older", at);
      setList((now) => added(now, got, list.ask, at));
    });
  const turn = () =>
    load.run(async () => {
      if (list.fromStart) return setList((now) => opened(now.part, now.ask));
      const got = await get("newer", null);
      setList((now) => (sameAsk(now.ask, list.ask) && now.part.first === list.part.first ? { ...now, ...got, fromStart: true } : now));
    });
  const looks = list.ask.words !== "";
  const draw = (entries: readonly RawEntry[]) => grouped(entries).map((g) => ("entries" in g ? <Many key={`${g.entries[0]!.id} ${looks}`} group={g} open={looks} whose={whose} /> : <Entry key={g.id} whose={whose} e={g} />));
  const next = list.left > 0 && <Button look="quiet" disabled={load.busy} onClick={more}>Show {list.fromStart ? "newer" : "older"} ones, {list.left.toLocaleString("en")} left</Button>;
  return (
    <>
      {part.head.length > 0 && <ul>{draw(part.head)}</ul>}
      {part.left > 0 && (
        <div className="flex flex-wrap items-center gap-2 py-1">
          <Button look="quiet" disabled={load.busy} onClick={turn}>{list.fromStart ? "Show the newest" : "Show from the start"}</Button>
          {!list.fromStart && next}
        </div>
      )}
      <ErrorText>{load.error}</ErrorText>
      <ul>{draw(list.entries)}</ul>
      {list.fromStart && next}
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

function Many({ group: { name, entries }, whose, open: first }: { group: Group; whose: Whose; open: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role="system" what={`${name}: ${entries.length}`} side={sizeText(entries.reduce((n, e) => n + e.letters, 0))} />
      {!open && <p className="truncate pb-1.5 pl-[6.5rem] text-sm text-quiet">{[...new Set(entries.map((e) => e.what.replace(/^Tool /, "")))].join(", ")}</p>}
      {open && <ul className="pl-5">{entries.map((e) => <Entry key={e.id} whose={whose} e={e} />)}</ul>}
    </li>
  );
}

function Entry({ whose: { client, threadId, helper }, e }: { whose: Whose; e: RawEntry }) {
  const [open, setOpen] = useState(e.role === "user" || e.what === "Says");
  /** `of` = the part as it was then. */
  const [whole, setWhole] = useState<{ of: RawEntry; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const load = async () => {
    const mine = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      const { text } = await client.request("thread.rawText", { threadId, id: e.id, ...(helper === undefined ? {} : { helper }) });
      if (mine === latest.current) setWhole({ of: e, text });
    } catch (err) {
      if (mine !== latest.current) return;
      setWhole(null);
      setError(plainError(err));
    } finally {
      if (mine === latest.current) setBusy(false);
    }
  };
  const again = useRef(load);
  again.current = load;
  // It came anew, and may say something else now under the same name.
  useEffect(() => {
    if (whole !== null && whole.of !== e) void again.current();
  }, [e]);
  // Something shorter is there in full already.
  const text = whole !== null && e.text.length < e.letters ? whole.text : e.text;
  return (
    <li className="border-b border-line last:border-0">
      <Head open={open} onToggle={() => setOpen(!open)} role={e.role} what={e.what} side={sizeText(e.letters)} />
      {!open && <p className="truncate pb-1.5 pl-[6.5rem] text-sm text-quiet">{(e.found ?? e.text.slice(0, 200)) || "Empty"}</p>}
      {open && (
        <div className="pb-3 pl-5">
          {e.found !== undefined && <p className="pb-1.5 text-sm text-quiet [overflow-wrap:anywhere]">Found further down: {e.found}</p>}
          <pre className={`rounded-md bg-raised px-3 py-2 font-mono text-sm whitespace-pre-wrap [overflow-wrap:anywhere] ${e.bad ? "text-bad" : ""}`}>{text || "Empty"}</pre>
          {whole === null && e.text.length < e.letters && (
            <Button look="quiet" disabled={busy} onClick={() => void load()}>
              Show all of it, {sizeText(e.letters)}
            </Button>
          )}
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </li>
  );
}
