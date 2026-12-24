import type { DbFilter, DbObjectKind } from "../../../../shared/database.ts";

export interface QueryTab { kind: "query"; id: string; title: string; connectionId: string | null; database: string | null; /** Where names without one are looked for first. Only Postgres. */ schema?: string | null; sql: string; /** Kept under this name. */ savedId: string | null }
export interface TableTab { kind: "table"; id: string; connectionId: string; database: string | null; schema: string | null; name: string; object: DbObjectKind; view: "data" | "structure" | "statement"; filters: DbFilter[]; sort: { column: string; down: boolean }[] }
export interface ManageTab { kind: "manage"; id: string; connectionId: string; view: "databases" | "logins" | "sessions" }
/** All about one connection. */
export interface AboutTab { kind: "about"; id: string; connectionId: string }
export type Tab = QueryTab | TableTab | ManageTab | AboutTab;
export interface Tabs { all: Tab[]; open: string | null }

export const NO_TABS: Tabs = { all: [], open: null };
const newId = () => crypto.randomUUID();

/** "Query 3": the lowest number that is free. */
export function nextTitle(all: readonly Tab[]): string {
  const used = new Set(all.map((t) => (t.kind === "query" ? t.title : "")));
  let n = 1;
  while (used.has(`Query ${n}`)) n++;
  return `Query ${n}`;
}

export const openQuery = (tabs: Tabs, from: Partial<Omit<QueryTab, "kind" | "id">> = {}): Tabs => {
  // What is kept under a name is opened once.
  const there = from.savedId ? tabs.all.find((t) => t.kind === "query" && t.savedId === from.savedId) : undefined;
  if (there) return { ...tabs, open: there.id };
  const tab: QueryTab = { kind: "query", id: newId(), title: nextTitle(tabs.all), connectionId: null, database: null, sql: "", savedId: null, ...from };
  return { all: [...tabs.all, tab], open: tab.id };
};

const sameTable = (t: Tab, o: Pick<TableTab, "connectionId" | "database" | "schema" | "name" | "object">) => t.kind === "table" && t.connectionId === o.connectionId && t.database === o.database && t.schema === o.schema && t.name === o.name && t.object === o.object;
/** Only these have rows. The others open with their statement. */
export const hasRows = (object: DbObjectKind): boolean => object === "table" || object === "view" || object === "materialized";

export function openTable(tabs: Tabs, o: Pick<TableTab, "connectionId" | "database" | "schema" | "name" | "object">, view?: TableTab["view"]): Tabs {
  const there = tabs.all.find((t) => sameTable(t, o));
  if (there) return { all: view ? tabs.all.map((t) => (t === there ? { ...(t as TableTab), view } : t)) : tabs.all, open: there.id };
  const tab: TableTab = { kind: "table", id: newId(), ...o, view: view ?? (hasRows(o.object) ? "data" : "statement"), filters: [], sort: [] };
  return { all: [...tabs.all, tab], open: tab.id };
}

export function openManage(tabs: Tabs, connectionId: string, view: ManageTab["view"] = "databases"): Tabs {
  const there = tabs.all.find((t) => t.kind === "manage" && t.connectionId === connectionId);
  if (there) return { all: tabs.all.map((t) => (t === there ? { ...(t as ManageTab), view } : t)), open: there.id };
  const tab: ManageTab = { kind: "manage", id: newId(), connectionId, view };
  return { all: [...tabs.all, tab], open: tab.id };
}

export function openAbout(tabs: Tabs, connectionId: string): Tabs {
  const there = tabs.all.find((t) => t.kind === "about" && t.connectionId === connectionId);
  if (there) return { ...tabs, open: there.id };
  const tab: AboutTab = { kind: "about", id: newId(), connectionId };
  return { all: [...tabs.all, tab], open: tab.id };
}

/** The one beside it opens then. */
export function closeTabs(tabs: Tabs, ids: readonly string[]): Tabs {
  const gone = new Set(ids);
  const all = tabs.all.filter((t) => !gone.has(t.id));
  if (tabs.open !== null && !gone.has(tabs.open)) return { all, open: tabs.open };
  const at = tabs.all.findIndex((t) => t.id === tabs.open);
  const next = tabs.all.slice(at + 1).find((t) => !gone.has(t.id)) ?? tabs.all.slice(0, Math.max(0, at)).findLast((t) => !gone.has(t.id));
  return { all, open: next?.id ?? null };
}

export const change = <T extends Tab>(tabs: Tabs, id: string, patch: Partial<T>): Tabs => ({ ...tabs, all: tabs.all.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)) });
/** A connection is gone: its tables too. What was written stays. */
export const withoutConnection = (tabs: Tabs, connectionId: string): Tabs => {
  const closed = closeTabs(tabs, tabs.all.filter((t) => t.kind !== "query" && t.connectionId === connectionId).map((t) => t.id));
  return { ...closed, all: closed.all.map((t) => (t.kind === "query" && t.connectionId === connectionId ? { ...t, connectionId: null, database: null, schema: null } : t)) };
};
export const renamed = (tabs: Tabs, o: Pick<TableTab, "connectionId" | "database" | "schema" | "name" | "object">, to: string | null): Tabs => {
  const there = tabs.all.find((t) => sameTable(t, o));
  return !there ? tabs : to === null ? closeTabs(tabs, [there.id]) : change<TableTab>(tabs, there.id, { name: to });
};

const isTab = (t: unknown): t is Tab => {
  if (typeof t !== "object" || t === null) return false;
  const { kind, id, sql, connectionId, name } = t as Record<string, unknown>;
  if (typeof id !== "string") return false;
  return kind === "query" ? typeof sql === "string" : (kind === "table" ? typeof name === "string" : kind === "manage" || kind === "about") && typeof connectionId === "string";
};
export function readTabs(kept: string | null): Tabs {
  try {
    const { all, open } = JSON.parse(kept ?? "") as Tabs;
    const good = all.filter(isTab).map((t) => (t.kind === "table" ? { ...t, filters: t.filters ?? [], sort: t.sort ?? [] } : t));
    return { all: good, open: good.some((t) => t.id === open) ? open : (good[0]?.id ?? null) };
  } catch {
    return NO_TABS;
  }
}

const KEY = "z7:databases";
/** Each window has its own; a new one begins with what the last one had. A tab is one session on the database, so it gets a new id there. */
export function keptTabs(mine: Storage, last: Storage): Tabs {
  const own = mine.getItem(KEY);
  if (own !== null) return readTabs(own);
  const from = readTabs(last.getItem(KEY));
  const ids = new Map(from.all.map((t) => [t.id, newId()]));
  return { all: from.all.map((t) => ({ ...t, id: ids.get(t.id)! })), open: from.open && ids.get(from.open)! };
}
/** False = the browser has no room for it. */
export function keepTabs(tabs: Tabs, mine: Storage, last: Storage): boolean {
  try {
    const text = JSON.stringify(tabs);
    mine.setItem(KEY, text);
    last.setItem(KEY, text);
    return true;
  } catch {
    return false;
  }
}
