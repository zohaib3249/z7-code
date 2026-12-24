import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { DbConnection, DbKind, DbStage } from "../../../../shared/database.ts";
import { Catalog } from "../../logic/database/catalog.ts";
import { changesLists, Runs } from "../../logic/database/runs.ts";
import { deskNow } from "../../logic/database/now.ts";
import { Talks, type Question } from "../../logic/database/talks.ts";
import { lately, samePlace, type Place } from "../../logic/database/tree.ts";
import type { Layout } from "../../logic/database/columns.ts";
import { keepTabs, keptTabs, withoutConnection, type Tabs } from "../../logic/database/tabs.ts";
import type { Step } from "../../logic/database/edits.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button } from "../bits.tsx";
import type { Ask } from "./Approve.tsx";

const PLACES = "z7:db:places";
const LAYOUTS = "z7:db:columns";
const read = <T,>(key: string, none: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? none;
  } catch {
    return none;
  }
};
const keep = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only not kept.
  }
};
/** The editor of the tab that is open, for what comes from beside it. */
export interface Pen { now: () => string | null; put: (sql: string, how: "instead" | "below") => void }

/** What is kept while another page is looked at: open tabs, their results and what is not saved. */
export class Desk {
  readonly client: WsClient;
  readonly catalog: Catalog;
  readonly runs: Runs;
  readonly talks: Talks;
  /** Being disconnected: what is open must not ask for something and so connect again. */
  readonly leaving = new Set<string>();
  /** Null = the open tab has no editor. */
  pen: Pen | null = null;
  /** Changes in the grid that are not saved, by tab. */
  readonly steps = new Map<string, Step[]>();
  /** Connections the user opened himself since the page was loaded. Others are not connected to by what was open last time. */
  readonly wanted = new Set<string>();
  /** Where the user was last in the tree: a new query runs there. */
  place: { connectionId: string; database: string | null } | null = null;
  /** Open tables that show rows: they read them again when the user asks for it in the tree. */
  readonly rows = new Set<(id: string, database: string | null, schema: string | null, table: string) => void>();
  /** Pinned tables, and those opened before this visit: a list that grew with each click would move the tree under the pointer. */
  places: { pinned: Place[]; recent: Place[] };
  /** How the columns were put, by table or by the columns of a result. */
  private readonly layouts = new Map<string, Layout>(read<[string, Layout][]>(LAYOUTS, []));
  private tabs: Tabs = keptTabs(sessionStorage, localStorage);
  private readonly listeners = new Set<() => void>();
  constructor(client: WsClient) {
    this.client = client;
    this.catalog = new Catalog(client);
    this.runs = new Runs(client);
    this.talks = new Talks(client);
    const { pinned = [], recent = [] } = read<Partial<Desk["places"]>>(PLACES, {});
    this.places = { pinned, recent };
    this.runs.onEnd = ({ asked }) => changesLists(asked.sql) && this.catalog.changed(asked.id, asked.database);
    keepTabs(this.tabs, sessionStorage, localStorage);
  }
  getTabs = (): Tabs => this.tabs;
  onTabs = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  visit(place: Place): void {
    keep(PLACES, { pinned: this.places.pinned, recent: lately(read<Partial<Desk["places"]>>(PLACES, {}).recent ?? [], place) });
  }
  pin(place: Place): void {
    const { pinned } = this.places;
    const rest = pinned.filter((p) => !samePlace(p, place));
    this.places = { ...this.places, pinned: rest.length < pinned.length ? rest : [...pinned, place] };
    keep(PLACES, { ...this.places, recent: read<Partial<Desk["places"]>>(PLACES, {}).recent ?? [] });
    for (const l of this.listeners) l();
  }
  layout = (key: string): Layout | undefined => this.layouts.get(key);
  setLayout(key: string, layout: Layout | null): void {
    this.layouts.delete(key);
    if (layout) this.layouts.set(key, layout);
    keep(LAYOUTS, [...this.layouts].slice(-100));
  }
  setTabs = (change: (tabs: Tabs) => Tabs): void => {
    const next = change(this.tabs);
    if (next === this.tabs) return;
    // The last thing he turned to counts: this tab, or what he clicks in the tree after it.
    if (next.open !== null && next.open !== this.tabs.open) this.place = null;
    this.tabs = next;
    keepTabs(next, sessionStorage, localStorage);
    for (const l of this.listeners) l();
  };
}
let desk: Desk | undefined;
export function deskOf(client: WsClient): Desk {
  if (desk?.client === client) return desk;
  const made = (desk = new Desk(client));
  deskNow.removed = (id) => (made.catalog.forget(id), made.setTabs((t) => withoutConnection(t, id)));
  return made;
}

export interface Bench {
  desk: Desk;
  connections: readonly DbConnection[];
  /** Shows the statement for something, and runs it after a yes. */
  ask: (ask: Ask) => void;
  /** Null = a new one. */
  form: (connection: DbConnection | null) => void;
  connect: (id: string) => void;
  disconnect: (id: string) => void;
  remove: (connection: DbConnection) => void;
  /** Opens Claude beside the tab, and asks when there is a question. */
  claude: (question?: Question) => void;
  /** A line that goes away by itself. */
  say: (text: string, tone?: "quiet" | "bad") => void;
}
export const BenchContext = createContext<Bench | null>(null);
export const useBench = (): Bench => useContext(BenchContext)!;
export const useTabs = (desk: Desk): Tabs => useSyncExternalStore(desk.onTabs, desk.getTabs);
export const usePlaces = (desk: Desk): Desk["places"] => useSyncExternalStore(desk.onTabs, () => desk.places);
export const useCatalog = (): Catalog => {
  const { catalog } = useBench().desk;
  useSyncExternalStore(catalog.onChange, catalog.version);
  return catalog;
};

/** In place of what needs the connection, until the user wants it. */
export function NotYet({ connection, onGo }: { connection: DbConnection; onGo: () => void }) {
  const { name, stage } = connection.fields;
  return (
    <Blank title="Not connected">
      <p className="text-quiet">
        This is on {name}, <Stage stage={stage} />.
      </p>
      <Button look="main" onClick={onGo}>
        Connect
      </Button>
    </Blank>
  );
}
export function useWanted(connection: DbConnection | undefined): [boolean, () => void] {
  const { desk } = useBench();
  const [, redraw] = useState(0);
  const ok = connection !== undefined && ((connection.state !== "off" && !desk.leaving.has(connection.id)) || desk.wanted.has(connection.id));
  if (ok) desk.wanted.add(connection.id);
  return [ok, () => connection && (desk.wanted.add(connection.id), redraw((n) => n + 1))];
}

/** Which database it is, so nobody takes one for another. Only prod has a colour. */
export const Stage = ({ stage }: { stage: DbStage }) => <span className={`shrink-0 text-xs font-medium ${stage === "prod" ? "text-ask" : "text-quiet"}`}>{stage}</span>;

const SHORT: Record<DbKind, [letters: string, name: string]> = { postgres: ["Pg", "PostgreSQL"], mysql: ["My", "MySQL"], sqlite: ["Li", "SQLite"], sqlserver: ["Ms", "SQL Server"] };
export const kindName = (kind: DbKind): string => SHORT[kind][1];
/** Which kind of database, in two letters. */
export const KindMark = ({ kind }: { kind: DbKind }) => <span aria-hidden className="flex h-4 w-5 items-center justify-center rounded-sm bg-hover font-mono text-[10px] font-medium text-quiet">{SHORT[kind][0]}</span>;

export const MAC = /Mac/.test(navigator.platform);
export const keyName = (mac: string, other: string): string => (MAC ? mac : other);
/** For fingers rows are higher. */
export const COARSE = matchMedia("(pointer: coarse)").matches;

/** Which rows of a long list are on the screen. */
export function useSeen(box: HTMLElement | null, row: number, above = 0) {
  const [at, setAt] = useState({ top: 0, left: 0, height: 600, width: 1000 });
  useEffect(() => {
    if (!box) return;
    const look = () => setAt((old) => (old.top === box.scrollTop && old.left === box.scrollLeft && old.height === box.clientHeight && old.width === box.clientWidth ? old : { top: box.scrollTop, left: box.scrollLeft, height: box.clientHeight, width: box.clientWidth }));
    look();
    box.addEventListener("scroll", look, { passive: true });
    const watcher = new ResizeObserver(look);
    watcher.observe(box);
    return () => {
      box.removeEventListener("scroll", look);
      watcher.disconnect();
    };
  }, [box]);
  return useMemo(() => ({ ...at, first: Math.max(0, Math.floor((at.top - above) / row) - 6), last: Math.ceil((at.top + at.height - above) / row) + 6 }), [at, row, above]);
}

export const Bar = ({ children, className = "" }: { children: ReactNode; className?: string }) => <div className={`flex min-h-10 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-line px-2.5 py-1 ${className}`}>{children}</div>;
/** For buttons in a dense row. */
export const SMALL = "min-h-7! px-2.5! pointer-coarse:min-h-10!";
