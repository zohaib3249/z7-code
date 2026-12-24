import { stateLine } from "./steps.ts";
import type { DbColumn, DbConnection, DbObject, DbObjectKind, DbStage, DbTable } from "../../../../shared/database.ts";

export interface Loaded<T> { data: T | null; error: string | null; busy: boolean }
/** `all` = every schema there is, `schemas` = those that are shown. */
export interface Objects { schemas: string[]; all: string[]; objects: DbObject[]; cut: boolean }
export interface Databases { databases: string[]; shown: string[] }

/** A table the user pinned, or opened lately. */
export interface Place { connectionId: string; database: string | null; schema: string | null; name: string; object: DbObjectKind }
export const samePlace = (a: Place, b: Place): boolean => a.connectionId === b.connectionId && a.database === b.database && a.schema === b.schema && a.name === b.name;
/** The newest first, each once. */
export const lately = (all: readonly Place[], now: Place, most = 12): Place[] => [now, ...all.filter((p) => !samePlace(p, now))].slice(0, most);

export type Node =
  /** Over the connections of one stage, or over tables that are at hand. */
  | { kind: "head"; of: DbStage | "pinned" | "recent"; count: number }
  | { kind: "connection"; connection: DbConnection }
  | { kind: "database"; connection: DbConnection; database: string }
  | { kind: "schema"; connection: DbConnection; database: string | null; schema: string }
  | { kind: "group"; connection: DbConnection; database: string | null; schema: string | null; of: DbObjectKind; count: number }
  | { kind: "object"; connection: DbConnection; database: string | null; object: DbObject; /** In the list of pinned or recent ones. */ apart?: true }
  | { kind: "column"; connection: DbConnection; database: string | null; object: DbObject; column: DbColumn }
  /** Databases (`database` null) or the schemas in one: which of them are shown. */
  | { kind: "choose"; connection: DbConnection; database: string | null }
  | { kind: "note"; connection: DbConnection; database: string | null; text: string; tone: "quiet" | "bad"; /** Asking again may help. */ again: boolean; /** What is missing are the columns of this one. */ of?: DbObject; /** The whole of it is on the page of the connection. */ more?: boolean };
export interface TreeRow { key: string; level: number; label: string; /** Undefined = nothing to open. */ open?: boolean; node: Node }

export const GROUPS: [DbObjectKind, string][] = [["table", "Tables"], ["view", "Views"], ["materialized", "Saved views"], ["function", "Functions"], ["procedure", "Procedures"], ["sequence", "Sequences"], ["type", "Types"], ["trigger", "Triggers"]];
/** These have the databases as folders of files or names alone, and no schemas in them. */
const flat = (c: DbConnection) => c.fields.kind === "sqlite" || c.fields.kind === "mysql";

export const connectionKey = (id: string) => `c:${id}`;
export const databaseKey = (id: string, database: string | null) => `d:${id}:${database ?? ""}`;
const schemaKey = (id: string, database: string | null, schema: string) => `s:${id}:${database ?? ""}:${schema}`;
export const placeOf = ({ connection, database, object }: Pick<Extract<Node, { kind: "object" }>, "connection" | "database" | "object">): Place => ({ connectionId: connection.id, database, schema: object.schema, name: object.name, object: object.kind });
/** What to load when a row is opened. */
export const needs = (row: TreeRow): { databases?: string; objects?: { id: string; database: string | null }; table?: Place } => {
  const { node } = row;
  if (node.kind === "head") return {};
  if (node.kind === "connection") return node.connection.fields.kind === "sqlite" ? { objects: { id: node.connection.id, database: null } } : { databases: node.connection.id };
  if (node.kind === "object") return { table: placeOf(node) };
  return node.kind === "database" ? { objects: { id: node.connection.id, database: node.database } } : {};
};

/** "3 of 14 shown" */
export const shownText = (shown: number, all: number) => `${shown} of ${all} shown`;
/** Only when there is something to choose. */
export const canChoose = (shown: number, all: number) => all > 1 || shown < all;

/** Open unless closed: the first group with tables, and the usual schema. */
const STARTS_OPEN = /^(s:[^:]*:[^:]*:(public|dbo)|g:.*:table|h:.*)$/;
/** `toggled` = what the user opened or closed himself. */
export const isOpen = (key: string, toggled: ReadonlyMap<string, boolean>): boolean => toggled.get(key) ?? STARTS_OPEN.test(key);

const STAGES: [DbStage, string][] = [["local", "Local"], ["dev", "Dev"], ["qa", "QA"], ["prod", "Production"]];
const HAS_COLUMNS = new Set<DbObjectKind>(["table", "view", "materialized"]);
const RECENT = 5;

/** The tree as the lines that are seen. With words in the filter: only what has them, and what it is in. */
export function treeRows({ connections, toggled, filter, databasesOf, objectsOf, tableOf = () => ({ data: null, error: null, busy: false }), pinned = [], recent = [] }: { connections: readonly DbConnection[]; toggled: ReadonlyMap<string, boolean>; filter: string; databasesOf: (id: string) => Loaded<Databases>; objectsOf: (id: string, database: string | null) => Loaded<Objects>; tableOf?: (id: string, database: string | null, schema: string | null, name: string) => Loaded<DbTable>; pinned?: readonly Place[]; recent?: readonly Place[] }): TreeRow[] {
  const out: TreeRow[] = [];
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const filtering = words.length > 0;

  const objectRows = (key: string, level: number, connection: DbConnection, database: string | null, object: DbObject, apart?: true) => {
    const open = HAS_COLUMNS.has(object.kind) ? (toggled.get(key) ?? false) && (!apart || connection.state !== "off") : undefined;
    out.push({ key, level, label: object.name, ...(open !== undefined && { open }), node: { kind: "object", connection, database, object, ...(apart && { apart }) } });
    if (!open) return;
    const { data, error } = tableOf(connection.id, database, object.schema, object.name);
    const note = (text: string, tone: "quiet" | "bad", again: boolean) => out.push({ key: `${key}:note`, level: level + 1, label: text, node: { kind: "note", connection, database, text, tone, again, of: object } });
    if (error !== null && !data) note(error, "bad", true);
    else if (!data) note("Loading…", "quiet", false);
    else for (const column of data.columns) out.push({ key: `${key}:col:${column.name}`, level: level + 1, label: column.name, node: { kind: "column", connection, database, object, column } });
  };

  const inside = (connection: DbConnection, database: string | null, level: number, loaded: Loaded<Objects>, all: boolean) => {
    const note = (text: string, tone: "quiet" | "bad" = "quiet", again = false) => out.push({ key: `n:${connection.id}:${database ?? ""}`, level, label: text, node: { kind: "note", connection, database, text, tone, again } });
    if (loaded.error !== null) return note(loaded.error, "bad", true);
    if (!loaded.data) return filtering ? undefined : note("Loading…");
    const { schemas, all: every, objects, cut } = loaded.data;
    const groups = (schema: string | null, mine: readonly DbObject[], level: number, all: boolean) => {
      for (const [of, label] of GROUPS) {
        const group = mine.filter((o) => o.kind === of && (all || has(o.name)));
        if (group.length === 0) continue;
        const key = `g:${connection.id}:${database ?? ""}:${schema ?? ""}:${of}`;
        const open = (filtering && !all) || isOpen(key, toggled);
        out.push({ key, level, label, open, node: { kind: "group", connection, database, schema, of, count: group.length } });
        if (open) for (const object of group) objectRows(`o:${connection.id}:${database ?? ""}:${schema ?? ""}:${of}:${object.name}`, level + 1, connection, database, object);
      }
    };
    if (every.length === 0) {
      groups(null, objects, level, all);
      if (objects.length === 0 && !filtering) note("Nothing in here yet");
    } else {
      const bySchema = new Map<string, DbObject[]>(schemas.map((s) => [s, []]));
      for (const o of objects) bySchema.get(o.schema ?? "")?.push(o);
      for (const schema of schemas) {
        const mine = bySchema.get(schema) ?? [];
        const named = all || (filtering && has(schema));
        if (filtering && !named && !mine.some((o) => has(o.name))) continue;
        const key = schemaKey(connection.id, database, schema);
        const open = (filtering && !named) || isOpen(key, toggled) || (schemas.length === 1 && !toggled.has(key));
        out.push({ key, level, label: schema, open, node: { kind: "schema", connection, database, schema } });
        if (open) mine.length === 0 ? out.push({ key: `${key}:none`, level: level + 1, label: "Nothing in here yet", node: { kind: "note", connection, database, text: "Nothing in here yet", tone: "quiet", again: false } }) : groups(schema, mine, level + 1, named || !filtering);
      }
    }
    if (!filtering && canChoose(schemas.length, every.length)) out.push({ key: `p:${connection.id}:${database ?? ""}`, level, label: shownText(schemas.length, every.length), node: { kind: "choose", connection, database } });
    if (cut) out.push({ key: `more:${connection.id}:${database ?? ""}`, level, label: "", node: { kind: "note", connection, database, text: "There is more than fits here. A query reaches all of it.", tone: "quiet", again: false } });
  };

  const whole = (connection: DbConnection) => {
    const { id, fields } = connection;
    const key = connectionKey(id);
    const start = out.length;
    const named = !filtering || has(fields.name);
    const open = filtering ? isOpen(key, toggled) || connection.state === "on" : isOpen(key, toggled);
    out.push({ key, level: 1, label: fields.name, open, node: { kind: "connection", connection } });
    const line = filtering ? null : stateLine(connection);
    if (line) out.push({ key: `w:${id}`, level: 2, label: line.text, node: { kind: "note", connection, database: null, text: line.text, tone: line.bad ? "bad" : "quiet", again: false, more: true } });
    if (open && connection.state !== "failed") {
      if (fields.kind === "sqlite") inside(connection, null, 2, objectsOf(id, null), named);
      else {
        const databases = databasesOf(id);
        if (databases.error !== null && line === null) out.push({ key: `n:${id}`, level: 2, label: databases.error, node: { kind: "note", connection, database: null, text: databases.error, tone: "bad", again: true } });
        else if (!databases.data && line === null && !filtering) out.push({ key: `n:${id}`, level: 2, label: "Connecting…", node: { kind: "note", connection, database: null, text: "Connecting…", tone: "quiet", again: false } });
        for (const name of databases.data?.shown ?? []) {
          const key = databaseKey(id, name);
          const loaded = objectsOf(id, name);
          const hits = !filtering || named || has(name);
          const open = isOpen(key, toggled) || (filtering ? loaded.data !== null : databases.data!.shown.length === 1 && !toggled.has(key));
          const at = out.length;
          out.push({ key, level: 2, label: name, open, node: { kind: "database", connection, database: name } });
          if (open) inside(connection, name, 3, loaded, hits);
          if (!hits && out.length === at + 1) out.pop();
        }
        const { shown = [], databases: every = [] } = databases.data ?? {};
        if (!filtering && canChoose(shown.length, every.length)) out.push({ key: `p:${id}`, level: 2, label: shownText(shown.length, every.length), node: { kind: "choose", connection, database: null } });
      }
    }
    if (!named && out.length === start + 1) out.pop();
  };

  const under = (of: Extract<Node, { kind: "head" }>["of"], label: string, count: number, rows: () => void) => {
    const key = `h:${of}`;
    const open = filtering || isOpen(key, toggled);
    const at = out.push({ key, level: 0, label, open, node: { kind: "head", of, count } });
    if (open) rows();
    if (filtering && out.length === at) out.pop();
  };
  const apart = (of: "pinned" | "recent", label: string, places: readonly Place[]) => {
    const there = places.flatMap((p) => {
      const connection = connections.find((c) => c.id === p.connectionId);
      return connection && (!filtering || has(p.name)) ? [{ p, connection }] : [];
    });
    if (there.length > 0) under(of, label, there.length, () => there.forEach(({ p, connection }) => objectRows(`${of}:${JSON.stringify([p.connectionId, p.database, p.schema, p.name])}`, 1, connection, p.database, { schema: p.schema, name: p.name, kind: p.object, rows: null, bytes: null }, true)));
  };
  apart("pinned", "Pinned", pinned);
  // While searching, what was opened lately stands in its place below.
  if (!filtering) apart("recent", "Recent", recent.filter((r) => !pinned.some((p) => samePlace(p, r))).slice(0, RECENT));
  for (const [stage, label] of STAGES) {
    const mine = connections.filter((c) => c.fields.stage === stage);
    if (mine.length > 0) under(stage, label, mine.length, () => mine.forEach(whole));
  }
  return out;
}

/** The arrow keys. Gives the row to go to, or the one to open or close. */
export function treeKey(rows: readonly TreeRow[], at: number, key: string): { to?: number; toggle?: string } | null {
  const row = rows[at];
  if (key === "ArrowDown") return { to: Math.min(rows.length - 1, at + 1) };
  if (key === "ArrowUp") return { to: Math.max(0, at - 1) };
  if (key === "Home") return { to: 0 };
  if (key === "End") return { to: rows.length - 1 };
  if (!row) return null;
  if (key === "ArrowRight") return row.open === false ? { toggle: row.key } : row.open ? { to: Math.min(rows.length - 1, at + 1) } : {};
  if (key === "ArrowLeft") {
    if (row.open) return { toggle: row.key };
    for (let i = at - 1; i >= 0; i--) if (rows[i]!.level < row.level) return { to: i };
    return {};
  }
  return null;
}
/** Letters typed one after the other go to the next row that begins with them. */
export function treeFind(rows: readonly TreeRow[], at: number, typed: string): number | null {
  const from = typed.length > 1 ? Math.max(0, at) : at + 1;
  for (let i = 0; i < rows.length; i++) {
    const n = (from + i) % rows.length;
    if (rows[n]!.node.kind !== "note" && rows[n]!.label.toLowerCase().startsWith(typed.toLowerCase())) return n;
  }
  return null;
}
export const isFlat = flat;
