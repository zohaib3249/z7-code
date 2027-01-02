import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { MethodName, MethodParams, MethodResult } from "../../../../shared/protocol.ts";
import type { ServerTunnel, Tone } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import { ON_MAC } from "../../logic/os.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, IconButton } from "../bits.tsx";
import { useAnswer, useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";

/** For buttons in a dense row. */
export const SMALL = "min-h-7! px-2.5! pointer-coarse:min-h-10!";
export const Bar = ({ children }: { children: ReactNode }) => <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-3 py-1.5">{children}</div>;

const DOT: Record<Tone, string> = { good: "bg-good", ask: "bg-ask", bad: "bg-bad", quiet: "bg-quiet/50" };
export const Dot = ({ tone, title }: { tone: Tone; title?: string }) => <span title={title} className={`size-1.5 shrink-0 rounded-full ${DOT[tone]}`} />;
/** A state: the dot, and its word in colour only when it needs somebody. */
export const State = ({ tone, children }: { tone: Tone; children: string }) => (
  <span className="flex min-w-0 items-center gap-2">
    <Dot tone={tone} />
    <span className={`truncate ${tone === "bad" ? "text-bad" : tone === "ask" ? "text-ask" : "text-quiet"}`}>{children}</span>
  </span>
);

/** Full from 90 percent on is worth a look. */
export const Meter = ({ value, label }: { value: number; label: string }) => (
  <span role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} className="block h-1 w-full overflow-hidden rounded-full bg-hover">
    <span className={`block h-full rounded-full ${value >= 90 ? "bg-bad" : value >= 75 ? "bg-ask" : "bg-accent"}`} style={{ width: `${value}%` }} />
  </span>
);

/** What these said last is shown at once when they are opened again, until the new answer is there. Never what is filled in or confirmed from it. */
const AGAIN: ReadonlySet<MethodName> = new Set<MethodName>(["cluster.overview", "cluster.rows", "docker.look", "docker.usage", "servers.folder", "servers.overview"]);
const KEPT = 30;
const before = new Map<string, { data: unknown; at: number }>();
function keep(key: string, data: unknown, at: number) {
  before.delete(key);
  before.set(key, { data, at });
  if (before.size > KEPT) before.delete(before.keys().next().value!);
}

/** Asked again after each answer, while somebody looks at it. `every` null = only when `refresh` is called. */
export function useLive<M extends MethodName>(client: WsClient, method: M, params: MethodParams<M> | null, every: number | null) {
  const key = JSON.stringify([method, params]);
  const last = (AGAIN.has(method) && params !== null ? before.get(key) : undefined) as { data: MethodResult<M>; at: number } | undefined;
  const [state, setState] = useState<{ key: string; data: MethodResult<M> | null; error: string | null; at: number | null }>({ key, data: null, error: null, at: null });
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const connected = useConnection(client) === "open";
  const nothing = params === null;
  useEffect(() => {
    if (!connected || nothing) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      setBusy(true);
      const [m, p] = JSON.parse(key) as [M, MethodParams<M>];
      let failed = false;
      try {
        const data = await client.request(m, p);
        const at = Date.now();
        if (AGAIN.has(m)) keep(key, data, at);
        // The same answer stays the same thing, so no list is sorted and drawn anew for it.
        if (!gone) setState((s) => ({ key, data: s.key === key && s.data !== null && JSON.stringify(s.data) === JSON.stringify(data) ? s.data : data, error: null, at }));
      } catch (err) {
        failed = true;
        if (!gone) setState((s) => ({ key, data: s.key === key ? s.data : null, error: plainError(err), at: s.key === key ? s.at : null }));
      }
      if (gone) return;
      setBusy(false);
      // What does not work is not asked for all the time.
      if (every !== null) timer = setTimeout(next, failed ? Math.max(every, 30_000) : every);
    };
    const next = () => (document.hidden ? document.addEventListener("visibilitychange", next, { once: true }) : void ask());
    void ask();
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", next);
      setBusy(false);
    };
  }, [client, key, every, round, connected, nothing]);
  const mine = state.key === key && (state.data !== null || state.error !== null) ? state : { data: last?.data ?? null, error: null, at: last?.at ?? null };
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  return { data: mine.data, error: mine.error, at: mine.at, busy, refresh };
}

/** Of what time it is, again, and pause. */
export function Freshness({ at, busy, paused, onPause, onRefresh, brief = false }: { at: number | null; busy: boolean; /** Without the time. */ brief?: boolean; paused: boolean; onPause: (paused: boolean) => void; onRefresh: () => void }) {
  return (
    <span className="flex items-center gap-0.5 text-xs text-quiet">
      {at !== null && !brief && <span className="tabular-nums max-sm:hidden">{paused ? "Paused at" : "As of"} {new Date(at).toLocaleTimeString("en-GB")}</span>}
      <IconButton icon={paused ? "play" : "pause"} label={paused ? "Go on refreshing" : "Stop refreshing"} onClick={() => onPause(!paused)} className="ml-1 size-7!" />
      <IconButton icon="refresh" label="Refresh now" disabled={busy} onClick={onRefresh} className="size-7!" />
    </span>
  );
}

export function Find({ label, value, onChange, className = "" }: { label: string; value: string; onChange: (text: string) => void; className?: string }) {
  return (
    <label className={`field flex min-h-7! items-center gap-1.5 px-2! pointer-coarse:min-h-10! ${className}`}>
      <Icon name="search" size={13} className="text-quiet" />
      <input type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
    </label>
  );
}

/** What was just done or did not work; goes away by itself. */
export function useSaid() {
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), said.bad ? 9_000 : 4_000);
    return () => clearTimeout(timer);
  }, [said]);
  const say = useCallback((text: string, bad = false) => setSaid({ text, bad }), []);
  const line = said && (
    <p role={said.bad ? "alert" : "status"} className={`fixed bottom-14 left-1/2 z-50 max-w-[90vw] -translate-x-1/2 rounded-md border border-edge bg-float px-3 py-2 text-sm shadow-float [overflow-wrap:anywhere] ${said.bad ? "text-bad" : ""}`}>
      {said.text}
    </p>
  );
  return { say, line };
}
export type Say = ReturnType<typeof useSaid>["say"];
/** Does it, and says in either case what became of it. */
export async function doing(say: Say, work: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await work();
    if (done) say(done);
    return true;
  } catch (err) {
    say(plainError(err), true);
    return false;
  }
}

// ---------- a list with columns ----------

export interface Column<R> {
  id: string;
  head: string;
  /** Of a grid: "minmax(0,1fr)", "90px". */
  width: string;
  /** It is only there when the list is at least so wide. */
  from?: number;
  right?: boolean;
  sort?: boolean;
  cell: (row: R) => ReactNode;
}
export interface Sort {
  by: string;
  down: boolean;
}
const ROW = 32;
const HEAD = 28;

/** Draws only what can be seen, so thousands of rows stay quick. Arrows move, Enter opens, a press opens. */
export function Table<R>({ label, rows, keyOf, columns, sort, onSort, open, picked, onPick, onOpen, onMenu, onKey, menu, empty }: {
  label: string;
  rows: readonly R[];
  keyOf: (row: R) => string;
  columns: readonly Column<R>[];
  sort?: Sort;
  onSort?: (sort: Sort) => void;
  /** Its details are shown beside. */
  open?: string | null;
  picked?: ReadonlySet<string>;
  /** With it a press only picks, and a double press opens. */
  onPick?: (keys: ReadonlySet<string>) => void;
  onOpen?: (row: R) => void;
  onMenu?: (row: R, x: number, y: number) => void;
  onKey?: (e: KeyboardEvent, row: R | undefined) => void;
  /** At the end of a row. */
  menu?: (row: R) => ReactNode;
  empty: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  const [top, setTop] = useState(0);
  const [at, setAt] = useState<string | null>(null);
  const from = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const watcher = new ResizeObserver(() => el.clientWidth > 0 && setSize({ width: el.clientWidth, height: el.clientHeight }));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  const shown = columns.filter((c) => (c.from ?? 0) <= size.width);
  const grid = `${shown.map((c) => c.width).join(" ")}${menu ? " 32px" : ""}`;
  const row = matchMedia("(pointer: coarse)").matches ? 44 : ROW;
  const first = Math.max(0, Math.floor(top / row) - 6);
  const seen = rows.slice(first, first + Math.ceil(size.height / row) + 14);
  const keys = useMemo(() => rows.map(keyOf), [rows, keyOf]);
  const index = at === null ? -1 : keys.indexOf(at);

  const go = (i: number, more = false) => {
    const next = Math.max(0, Math.min(rows.length - 1, i));
    const key = keys[next];
    if (key === undefined) return;
    setAt(key);
    if (onPick) pick(key, more ? "to" : "one");
    const el = box.current!;
    if (next * row < el.scrollTop) el.scrollTop = next * row;
    else if ((next + 1) * row + HEAD > el.scrollTop + el.clientHeight) el.scrollTop = (next + 1) * row + HEAD - el.clientHeight;
  };
  const pick = (key: string, how: "one" | "add" | "to") => {
    if (!onPick) return;
    if (how === "to" && from.current !== null && keys.includes(from.current)) {
      const [a, b] = [keys.indexOf(from.current), keys.indexOf(key)];
      return onPick(new Set(keys.slice(Math.min(a, b), Math.max(a, b) + 1)));
    }
    from.current = key;
    if (how !== "add") return onPick(new Set([key]));
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    onPick(next);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const page = Math.max(1, Math.floor(size.height / row) - 2);
    const to = { ArrowDown: index + 1, ArrowUp: index < 0 ? 0 : index - 1, PageDown: index + page, PageUp: index - page, Home: 0, End: rows.length - 1 }[e.key];
    // ⌘ or, off a Mac, Alt with an arrow is for what the list is in (up a folder).
    if (to !== undefined && !e.metaKey && !(e.altKey && !ON_MAC)) (e.preventDefault(), go(to, e.shiftKey));
    else if (e.key === "Enter" && rows[index]) (e.preventDefault(), onOpen?.(rows[index]));
    else if (e.key === "a" && (e.metaKey || e.ctrlKey) && onPick) (e.preventDefault(), onPick(new Set(keys)));
    else onKey?.(e, rows[index]);
  };
  const id = `list-${label.replace(/\W+/g, "-")}`;
  return (
    <div ref={box} role="grid" aria-label={label} aria-rowcount={rows.length} aria-multiselectable={onPick !== undefined} aria-activedescendant={index < 0 ? undefined : `${id}-${index}`} tabIndex={0} onKeyDown={onKeyDown} onScroll={(e) => setTop(e.currentTarget.scrollTop)} onFocus={(e) => e.target === e.currentTarget && index < 0 && keys[0] !== undefined && setAt(keys[0])} className="group/list min-h-0 flex-1 overflow-y-auto overflow-x-hidden text-sm outline-none">
      <div role="row" className="sticky top-0 z-10 grid items-center gap-x-3 border-b border-line bg-page px-3 text-xs text-quiet" style={{ gridTemplateColumns: grid, height: HEAD }}>
        {shown.map((c) => {
          const on = sort?.by === c.id;
          return (
            <span key={c.id} role="columnheader" aria-sort={on ? (sort.down ? "descending" : "ascending") : undefined} className={`flex min-w-0 ${c.right ? "justify-end" : ""}`}>
              {c.sort && onSort ? (
                <button type="button" onClick={() => onSort({ by: c.id, down: on ? !sort.down : false })} className={`flex min-w-0 items-center gap-1 hover:text-ink ${on ? "text-ink" : ""}`}>
                  <span className="truncate">{c.head}</span>
                  {on && <Icon name={sort.down ? "down" : "up"} size={11} />}
                </button>
              ) : (
                <span className="truncate">{c.head}</span>
              )}
            </span>
          );
        })}
      </div>
      {rows.length === 0 ? (
        <div className="p-6 text-center text-quiet">{empty}</div>
      ) : (
        <div className="relative" style={{ height: rows.length * row }}>
          {seen.map((r, i) => {
            const n = first + i;
            const key = keys[n]!;
            const on = picked ? picked.has(key) : open === key;
            return (
              <div
                key={key}
                id={`${id}-${n}`}
                role="row"
                aria-rowindex={n + 1}
                aria-selected={on}
                onClick={(e) => {
                  setAt(key);
                  if (onPick) pick(key, e.shiftKey ? "to" : e.metaKey || e.ctrlKey ? "add" : "one");
                  else onOpen?.(r);
                }}
                onDoubleClick={() => onPick && onOpen?.(r)}
                onContextMenu={(e) => {
                  if (!onMenu) return;
                  e.preventDefault();
                  setAt(key);
                  if (onPick && !picked?.has(key)) pick(key, "one");
                  onMenu(r, e.clientX, e.clientY);
                }}
                className={`absolute inset-x-0 grid items-center gap-x-3 border-b border-line/60 px-3 ${onOpen ? "cursor-pointer" : ""} ${on ? "bg-picked" : "hover:bg-raised"} ${key === at ? "group-focus-visible/list:shadow-[inset_2px_0_0_var(--color-accent)]" : ""}`}
                style={{ gridTemplateColumns: grid, top: n * row, height: row }}
              >
                {shown.map((c) => (
                  <span key={c.id} role="gridcell" className={`min-w-0 truncate ${c.right ? "text-right tabular-nums" : ""}`}>
                    {c.cell(r)}
                  </span>
                ))}
                {menu && (
                  <span onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                    {menu(r)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Beside a list, or over it where both don't fit. */
export function Side({ title, about, over, onClose, children, actions }: { title: string; about?: ReactNode; over: boolean; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  return (
    <aside aria-label={title} onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && (e.target as Element).closest("dialog, [role=menu]") === null && onClose()} className={`flex min-h-0 min-w-0 flex-col bg-page ${over ? "absolute inset-0 z-20" : "w-[min(480px,46%)] shrink-0 border-l border-line"}`}>
      <header className="flex items-start gap-2 border-b border-line py-2 pr-1.5 pl-4">
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 className="font-medium [overflow-wrap:anywhere]">{title}</h2>
          {about && <div className="text-xs text-quiet">{about}</div>}
        </div>
        {actions}
        <IconButton icon="close" label="Close the details" onClick={onClose} />
      </header>
      {children}
    </aside>
  );
}

/** Ports of a place that are open on this computer. */
export function OpenPorts({ client, place, say }: { client: WsClient; place: string; say: Say }) {
  const { data } = useAnswer(client, "servers.tunnels", {}, ["servers"]);
  const mine = data?.tunnels.filter((t) => t.place === place) ?? [];
  if (mine.length === 0) return null;
  const at = (t: ServerTunnel) => `127.0.0.1:${t.here}`;
  return (
    <ul aria-label="Open on this computer" className="shrink-0 border-b border-line bg-raised px-3 py-1 text-sm">
      {mine.map((t) => (
        <li key={t.id} className="flex min-h-8 flex-wrap items-center gap-x-2">
          <span className="font-mono text-xs">{at(t)}</span>
          <span className="min-w-0 flex-1 truncate text-quiet">leads to {t.to}</span>
          <Button look="quiet" className={SMALL} onClick={() => void navigator.clipboard.writeText(at(t)).then(() => say("Copied."))}>
            Copy
          </Button>
          <a href={`http://${at(t)}`} target="_blank" rel="noreferrer" className="px-1 text-accent">
            Open in browser
          </a>
          <Button look="quiet" className={SMALL} onClick={() => void doing(say, () => client.request("servers.closePort", { tunnelId: t.id }), "Closed.")}>
            Close
          </Button>
        </li>
      ))}
    </ul>
  );
}
