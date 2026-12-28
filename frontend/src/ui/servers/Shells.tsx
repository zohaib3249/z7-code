import { use, useRef, useState, type RefObject } from "react";
import type { SavedCommand } from "../../../../shared/servers.ts";
import type { TerminalInfo } from "../../../../shared/work.ts";
import { plainError } from "../../logic/errors.ts";
import { pickTerminal } from "../../logic/terminal.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton } from "../bits.tsx";
import { type Hands, Shell, sizeFor } from "../code/Terminals.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAnswer, useConnection } from "../hooks.ts";
import { AskHere } from "./AskAgent.tsx";
import { SMALL } from "./parts.tsx";
import { Saved, type Write } from "./Saved.tsx";

const HIDDEN = "z7:servers:saved-hidden";

export interface Shells {
  open: (request: (size: { cols: number; rows: number }) => Promise<{ id: string }>) => Promise<void>;
  busy: boolean;
  error: string | null;
  all: TerminalInfo[] | null;
  current: TerminalInfo | undefined;
  show: (id: string) => void;
  refresh: () => void;
  panel: RefObject<HTMLElement | null>;
}
/** The terminals of a server or cluster. They stay open while other parts of the page are looked at. */
export function useShells(client: WsClient, place: string): Shells {
  const list = useAnswer(client, "terminal.list", { threadId: place }, ["terminals"]);
  const [id, setId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const all = list.data?.terminals ?? null;
  return {
    all, busy, error, panel, show: setId, refresh: list.refresh,
    current: all?.find((t) => t.id === id) ?? pickTerminal(all ?? [], all?.at(-1)?.number ?? 1) ?? undefined,
    open: async (request) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const made = await request(sizeFor(panel.current));
        setId(made.id);
        list.refresh();
      } catch (err) {
        setError(plainError(err));
      }
      setBusy(false);
    },
  };
}

export function ShellPanel({ client, place, shells, onNew, onHide, none }: { client: WsClient; place: string; shells: Shells; onNew: (() => void) | null; onHide: (() => void) | null; none: string }) {
  const connected = useConnection(client) === "open";
  const { all, current } = shells;
  const [asking, setAsking] = useState<TerminalInfo | null>(null);
  const marked = useRef("");
  const [has, setHas] = useState(false);
  const [saved, setSaved] = useState(() => localStorage.getItem(HIDDEN) === null && innerWidth >= 640);
  const [keep, setKeep] = useState<Partial<SavedCommand> | null>(null);
  const showSaved = (on: boolean) => {
    setSaved(on);
    if (on) localStorage.removeItem(HIDDEN);
    else localStorage.setItem(HIDDEN, "1");
  };
  const hands = useRef(new Map<string, Hands>());
  const write = useRef<Write | null>(null);
  write.current = (text, run) => (current && hands.current.get(current.id)?.write(text, run)) ?? null;
  const ask = use(AskHere);
  const seen = useRef(new Set<string>());
  if (current) seen.current.add(current.id);
  const close = async (t: TerminalInfo) => {
    await client.request("terminal.close", { threadId: place, id: t.id });
    shells.refresh();
  };
  return (
    <section ref={shells.panel} aria-label="Terminal" className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-9 shrink-0 items-center gap-0.5 border-b border-line px-2">
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {all?.map((t) => (
            <span key={t.id} className={`flex shrink-0 items-center rounded-md ${t === current ? "bg-picked" : "text-quiet hover:text-ink"}`}>
              <button type="button" role="tab" aria-selected={t === current} onClick={() => shells.show(t.id)} className="flex min-h-7 items-center gap-1.5 pl-2.5 text-sm">
                {t.over && <span title="It has ended" className="size-1.5 rounded-full bg-bad" />}
                Terminal {t.number}
              </button>
              <IconButton icon="close" label={`Close terminal ${t.number}`} onClick={() => (t.over ? void close(t) : setAsking(t))} className="size-7! [&_svg]:size-3" />
            </span>
          ))}
        </div>
        {onNew && <IconButton icon="plus" label="Open another terminal" disabled={shells.busy || !connected} onClick={onNew} className="size-7!" />}
        <span className="flex-1" />
        {has && (
          <Button look="quiet" className={SMALL} onClick={() => (showSaved(true), setKeep({ command: marked.current.trim(), servers: null }))}>
            Save as command
          </Button>
        )}
        {ask && (
          <Button look="quiet" className={SMALL} title="With what is marked in the terminal, else its last lines" onClick={() => ask(marked.current.trim() || (current && hands.current.get(current.id)?.read(40)) || "")}>
            Ask an agent
          </Button>
        )}
        <Button look="quiet" className={SMALL} aria-pressed={saved} onClick={() => showSaved(!saved)}>
          {saved ? "Hide commands" : "Commands"}
        </Button>
        {onHide && (
          <Button look="quiet" className={SMALL} onClick={onHide}>
            Hide
          </Button>
        )}
      </header>
      {shells.error && (
        <div className="border-b border-line px-4 py-2">
          <ErrorText>{shells.error}</ErrorText>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col @2xl:flex-row">
      {saved && <Saved client={client} place={place.replace(/^server:/, "")} write={write} off={!connected || !current || current.over} keep={keep} onKeep={setKeep} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {all?.length === 0 && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
          <p className="text-quiet">{shells.busy ? "Opening it…" : none}</p>
          {onNew && !shells.busy && (
            <Button look="main" disabled={!connected} onClick={onNew}>
              Open a terminal
            </Button>
          )}
        </div>
      )}
      {all?.filter((t) => seen.current.has(t.id)).map((t) => <Shell key={t.id} threadId={place} id={t.id} shown={t === current} gone={shells.refresh} onEnd={shells.refresh} onSelect={(text) => ((marked.current = text), setHas(text.trim() !== ""))} hands={(w) => void (w ? hands.current.set(t.id, w) : hands.current.delete(t.id))} />)}
      </div>
      </div>
      {asking && (
        <Confirm title={`Close terminal ${asking.number}?`} yes="Close it" look="main" work={() => close(asking)} onClose={() => setAsking(null)}>
          What still runs in it ends at once.
        </Confirm>
      )}
    </section>
  );
}
