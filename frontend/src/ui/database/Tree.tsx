import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { DbConnection } from "../../../../shared/database.ts";
import { MAYS, whereText } from "../../logic/database/form.ts";
import { countText, shortCount } from "../../logic/database/grid.ts";
import { firstRows, quoteName, selectOf, tableName } from "../../logic/database/sql.ts";
import { portAddress, stateWord } from "../../logic/database/steps.ts";
import { hasRows, openAbout, openManage, openQuery, openTable, renamed, type Tabs } from "../../logic/database/tabs.ts";
import { canChoose, connectionKey, isOpen, needs, placeOf, samePlace, shownText, treeFind, treeKey, treeRows, type Place, type TreeRow } from "../../logic/database/tree.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, IconButton, Popover, type MenuItem } from "../bits.tsx";
import { TickList } from "../Select.tsx";
import { Icon, type IconName } from "../icons.tsx";
import { COARSE, KindMark, kindName, Stage, useBench, useCatalog, usePlaces, useSeen, useTabs } from "./desk.tsx";
import { NameDialog, TableDialog, useTask } from "./Dialogs.tsx";

const ROW = COARSE ? 40 : 26;
const KEY = "z7:db:open";
const readOpen = (): Map<string, boolean> => {
  try {
    return new Map(JSON.parse(localStorage.getItem(KEY) ?? "[]") as [string, boolean][]);
  } catch {
    return new Map();
  }
};
const OBJECT: Partial<Record<string, IconName>> = { table: "table", view: "eye", materialized: "eye", function: "code", procedure: "code", sequence: "plan", type: "file", trigger: "flows" };

export function Tree({ onPicked }: { /** Something was opened beside it. */ onPicked: () => void }) {
  const { desk, connections, form, connect, disconnect, remove, say } = useBench();
  const catalog = useCatalog();
  const places = usePlaces(desk);
  const tabs = useTabs(desk);
  const task = useTask();
  const [toggled, setToggled] = useState(readOpen);
  const [filter, setFilter] = useState("");
  const [at, setAt] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ row: TreeRow; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<ReactNode>(null);
  const [choice, setChoice] = useState<{ connection: DbConnection; database: string | null; all: string[]; shown: string[]; at: HTMLElement } | null>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const seen = useSeen(box, ROW);
  // Open last time is no reason to connect now.
  const opened = new Map(toggled);
  for (const c of connections) if (c.state === "off" && !desk.wanted.has(c.id)) opened.set(connectionKey(c.id), false);
  const rows = useMemo(() => treeRows({ connections, toggled: opened, filter, databasesOf: catalog.databasesOf, objectsOf: catalog.objectsOf, tableOf: catalog.tableOf, ...places }), [connections, toggled, filter, catalog, catalog.version(), places]);
  const now = rows.findIndex((r) => r.key === at);

  // What is open is loaded: after a click, a reload, or when a connection comes back.
  useEffect(() => {
    for (const row of rows) {
      if (!row.open || (filter.trim() !== "" && !isOpen(row.key, toggled))) continue;
      // One that failed is tried again when the user says so.
      if (row.node.kind === "head" || row.node.connection.state === "failed" || desk.leaving.has(row.node.connection.id)) continue;
      const { databases, objects, table } = needs(row);
      if (table && !catalog.tableOf(table.connectionId, table.database, table.schema, table.name).error) void catalog.loadTable(table.connectionId, table.database, table.schema, table.name);
      if (databases !== undefined && !catalog.databasesOf(databases).error) void catalog.loadDatabases(databases);
      if (objects && !catalog.objectsOf(objects.id, objects.database).error) void catalog.loadObjects(objects.id, objects.database);
    }
  }, [rows, toggled, catalog, filter]);

  // The search looks into everything that is connected, also where nothing was opened yet.
  const searching = filter.trim().length > 1;
  useEffect(() => {
    if (!searching) return;
    const timer = setTimeout(() => {
      for (const { id, fields, state } of connections) {
        if (state !== "on" || desk.leaving.has(id)) continue;
        if (fields.kind === "sqlite") void catalog.loadObjects(id, null);
        else void catalog.loadDatabases(id).then((d) => d?.shown.slice(0, 12).forEach((name) => void catalog.loadObjects(id, name)));
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [searching, connections, catalog]);

  const toggle = (row: TreeRow, open = !row.open) => {
    if (open && row.node.kind === "connection") desk.wanted.add(row.node.connection.id);
    const next = new Map(toggled).set(row.key, open);
    setToggled(next);
    try {
      localStorage.setItem(KEY, JSON.stringify([...next].slice(-300)));
    } catch {
      // Only not kept.
    }
    const { node } = row;
    if (!open) return;
    if (node.kind === "connection" && node.connection.state === "failed") return connect(node.connection.id);
    if (node.kind === "object" && node.connection.state !== "on") return connect(node.connection.id);
    // What did not come before is asked for again.
    const { databases, objects, table } = needs(row);
    if (table && catalog.tableOf(table.connectionId, table.database, table.schema, table.name).error) void catalog.loadTable(table.connectionId, table.database, table.schema, table.name, true);
    if (databases !== undefined && catalog.databasesOf(databases).error) void catalog.loadDatabases(databases, true);
    if (objects && catalog.objectsOf(objects.id, objects.database).error) void catalog.loadObjects(objects.id, objects.database, true);
  };
  const again = (row: TreeRow) => {
    const { node } = row;
    if (node.kind !== "note") return;
    if (node.of) return void catalog.loadTable(node.connection.id, node.database, node.of.schema, node.of.name, true);
    if (node.database === null && node.connection.fields.kind !== "sqlite") void catalog.loadDatabases(node.connection.id, true);
    else void catalog.loadObjects(node.connection.id, node.database, true);
  };
  const query = (connection: DbConnection, database: string | null, sql = "") => {
    desk.setTabs((t) => openQuery(t, { connectionId: connection.id, database, sql }));
    onPicked();
  };
  /** Which databases, or which schemas of one, are shown. */
  const choose = ({ key, node }: TreeRow) => {
    const at = document.getElementById(`db:${key}`);
    if (!at || !("connection" in node)) return;
    const { connection } = node;
    const database = "database" in node ? node.database : null;
    const lists = database === null ? catalog.databasesOf(connection.id).data : catalog.objectsOf(connection.id, database).data;
    if (!lists) return;
    setChoice({ connection, database, at, ...("databases" in lists ? { all: lists.databases, shown: lists.shown } : { all: lists.all, shown: lists.schemas }) });
  };
  const chosen = (names: string[] | null) => {
    setChoice(null);
    box?.focus({ preventScroll: true });
    if (!choice || names === null) return;
    const { connection: { id }, database } = choice;
    void desk.client.request("db.show", { id, database, names }).then(
      () => {
        if (database === null) return void catalog.loadDatabases(id, true);
        // A query without a database of its own works in the first one, which may be this.
        catalog.changed(id, database);
        catalog.changed(id, null);
      },
      (err: unknown) => say(plainError(err), "bad"),
    );
  };
  const about = (connection: DbConnection) => (desk.setTabs((t) => openAbout(t, connection.id)), onPicked());
  /** What is known of this part is asked for again; the old stays until the new is there. */
  const refresh = ({ node }: TreeRow) => {
    if (node.kind === "head") return;
    const { id } = node.connection;
    if (node.kind === "connection") return refreshAll([node.connection]);
    const database = "database" in node ? node.database : null;
    void catalog.loadObjects(id, database, true);
    if (node.kind !== "object") return catalog.changed(id, database);
    const { schema, name } = node.object;
    void catalog.loadTable(id, database, schema, name, true);
    for (const read of desk.rows) read(id, database, schema, name);
  };
  const refreshAll = (which: readonly DbConnection[]) => {
    for (const { id, fields } of which) {
      if (fields.kind !== "sqlite") void catalog.loadDatabases(id, true);
      catalog.changed(id);
    }
  };
  const open = (row: TreeRow) => {
    const { node } = row;
    if (node.kind === "head") return toggle(row);
    if (node.kind === "connection" || (node.kind === "note" && node.more)) return about(node.connection);
    if (node.kind === "note") return node.again && again(row);
    if (node.kind === "choose") return choose(row);
    if (node.kind !== "object" && node.kind !== "column") return toggle(row);
    const { connection, database, object } = node;
    // He asked for it himself, so it may connect.
    desk.wanted.add(connection.id);
    desk.setTabs((t) => openTable(t, { connectionId: connection.id, database, schema: object.schema, name: object.name, object: object.kind }));
    onPicked();
  };
  const note = ({ node }: TreeRow) => {
    if (node.kind === "head") return;
    desk.place = { connectionId: node.connection.id, database: "database" in node ? node.database : null };
  };
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => say("Copied"));
  const some = (shown: string[] | undefined, all: string[] | undefined) => shown !== undefined && all !== undefined && canChoose(shown.length, all.length);
  const items = (row: TreeRow): MenuItem[] => {
    const { node } = row;
    if (node.kind === "head") return [];
    if (node.kind === "choose") return [{ text: "Choose", onPick: () => choose(row) }];
    if (node.kind === "note" || node.kind === "group") {
      if (node.kind === "note") return node.again ? [{ text: "Try again", onPick: () => again(row) }] : node.more ? items({ ...row, node: { kind: "connection", connection: node.connection } }) : [];
      return [{ text: "Refresh", onPick: () => refresh(row) }, ...(node.of !== "table" || node.connection.fields.may === "read" ? [] : [newTable(node.connection, node.database, node.schema)])];
    }
    const { connection } = node;
    const { fields, id } = connection;
    // The line under a connection has the same entries.
    const treeRow = { ...row, key: connectionKey(id) };
    const can = fields.may !== "read";
    const close = () => setDialog(null);
    if (node.kind === "connection")
      return [
        ...(connection.state === "on" ? [{ text: "Refresh", onPick: () => refresh(row) }] : connection.state === "connecting" ? [{ text: "Stop", onPick: () => disconnect(id) }] : [{ text: connection.state === "failed" || connection.failed ? "Try again" : "Connect", onPick: () => (toggle(treeRow, true), connection.state !== "failed" && connect(id)) }]),
        { text: "About this connection", onPick: () => about(connection) },
        { text: "New query", onPick: () => query(connection, null) },
        { text: "Databases, logins, sessions", onPick: () => (desk.setTabs((t) => openManage(t, id)), onPicked()) },
        ...(some(catalog.databasesOf(id).data?.shown, catalog.databasesOf(id).data?.databases) && row.open ? [{ text: "Choose databases", onPick: () => choose(row) }] : []),
        ...(connection.state === "on" ? [{ text: "Disconnect", onPick: () => disconnect(id) }] : []),
        ...(connection.port === null ? [] : [{ text: "Copy address for other programs", onPick: () => copy(portAddress(connection.port!)) }]),
        ...(connection.fields.claude ? [{ text: "Stop Claude from reading rows", onPick: () => void desk.talks.may(id, false).then(() => say(`Claude no longer reads rows of ${fields.name}. What it had read is forgotten.`), (err: unknown) => say(plainError(err), "bad")) }] : []),
        { text: "Change this connection", onPick: () => form(connection) },
        { text: "Remove", tone: "bad", onPick: () => remove(connection) },
      ];
    if (node.kind === "database")
      return [
        { text: "Refresh", onPick: () => refresh(row) },
        { text: "New query", onPick: () => query(connection, node.database) },
        { text: "Copy name", onPick: () => copy(node.database) },
        ...(some(catalog.objectsOf(id, node.database).data?.schemas, catalog.objectsOf(id, node.database).data?.all) ? [{ text: "Choose schemas", onPick: () => choose(row) }] : []),
        ...(can
          ? [
              newTable(connection, node.database, null),
              ...(fields.kind === "mysql" ? [] : [{ text: "New schema", onPick: () => setDialog(<NameDialog title={`New schema in ${node.database}`} onClose={close} onGo={(name) => task(connection, node.database, { do: "schema.create", name }, `Make the schema ${name}?`, `${name} is there`, close)} />) }, { text: "Rename", onPick: () => setDialog(<NameDialog title={`Rename ${node.database}`} value={node.database} hint="Programs that use the old name no longer find it." onClose={close} onGo={(to) => task(connection, null, { do: "database.rename", name: node.database, to }, `Rename ${node.database}?`, `It is called ${to} now`, close)} />) }]),
              { text: "Drop", tone: "bad" as const, onPick: () => task(connection, null, { do: "database.drop", name: node.database }, `Drop the database ${node.database}?`, `${node.database} is gone`) },
            ]
          : []),
      ];
    if (node.kind === "schema")
      return [
        { text: "Refresh", onPick: () => refresh(row) },
        { text: "New query", onPick: () => query(connection, node.database) },
        { text: "Copy name", onPick: () => copy(node.schema) },
        ...(can ? [newTable(connection, node.database, node.schema), { text: "Drop", tone: "bad" as const, onPick: () => task(connection, node.database, { do: "schema.drop", name: node.schema }, `Drop the schema ${node.schema}?`, `${node.schema} is gone`) }] : []),
      ];
    const { object, database } = node;
    if (node.kind === "column") {
      const [name, table] = [quoteName(node.column.name, fields.kind), tableName(object.schema, object.name, fields.kind)];
      return [
        { text: "Open the rows", onPick: () => open(row) },
        { text: "Count each value", onPick: () => query(connection, database, `SELECT ${name}, count(*) AS n\nFROM ${table}\nGROUP BY ${name}\nORDER BY n DESC;`) },
        { text: "Copy name", onPick: () => copy(name) },
        { text: "Copy type", onPick: () => copy(node.column.type) },
      ];
    }
    const place = placeOf(node);
    const isPinned = places.pinned.some((p) => samePlace(p, place));
    const where = { connectionId: id, database, schema: object.schema, name: object.name, object: object.kind };
    const show = (view: "data" | "structure" | "statement") => (desk.setTabs((t) => openTable(t, where, view)), onPicked());
    const table = object.kind === "table";
    return [
      ...(hasRows(object.kind) ? [{ text: "Open the rows", onPick: () => show("data") }, { text: "Structure", onPick: () => show("structure") }, { text: "New query here", onPick: () => query(connection, database, firstRows(object.schema, object.name, fields.kind)) }, { text: isPinned ? "Take off the pinned ones" : "Pin", onPick: () => desk.pin(place) }] : [{ text: "Open", onPick: () => show("statement") }]),
      { text: "Copy name", onPick: () => copy(tableName(object.schema, object.name, fields.kind)) },
      ...(hasRows(object.kind)
        ? [
            { text: "Copy SELECT with all columns", onPick: () => void catalog.loadTable(id, database, object.schema, object.name).then((t) => (t ? copy(selectOf(object.schema, object.name, t.columns.map((c) => c.name), fields.kind)) : say("The columns could not be read. Refresh the table and try again.", "bad"))) },
            { text: "Save all rows as CSV", onPick: () => (say("Writing the file…"), void desk.client.request("db.export", { id, database, sql: `SELECT * FROM ${tableName(object.schema, object.name, fields.kind)}`, as: "csv" }).then(({ path, rows }) => say(`${countText(rows, "row")} saved in ${path}`), (err: unknown) => say(plainError(err), "bad"))) },
          ]
        : []),
      { text: "Copy the statement that makes it", onPick: () => void desk.client.request("db.source", { id, database, schema: object.schema, name: object.name, kind: object.kind }).then(({ text }) => copy(text), (err: unknown) => say(plainError(err), "bad")) },
      { text: "Refresh", onPick: () => refresh(row) },
      ...(table && can
        ? [
            { text: "Rename", onPick: () => setDialog(<NameDialog title={`Rename ${object.name}`} value={object.name} hint="Queries and programs that use the old name no longer find it." onClose={close} onGo={(to) => task(connection, database, { do: "table.rename", schema: object.schema, name: object.name, to }, `Rename ${object.name}?`, `It is called ${to} now`, () => (close(), desk.setTabs((t) => renamed(t, where, to))))} />) },
            { text: "Empty", tone: "bad" as const, onPick: () => task(connection, database, { do: "table.empty", schema: object.schema, name: object.name }, `Delete all rows of ${object.name}?`, `${object.name} is empty`, undefined, "The table itself stays.") },
            { text: "Drop", tone: "bad" as const, onPick: () => task(connection, database, { do: "table.drop", schema: object.schema, name: object.name }, `Drop the table ${object.name}?`, `${object.name} is gone`, () => desk.setTabs((t) => renamed(t, where, null))) },
          ]
        : []),
    ];
  };
  const newTable = (connection: DbConnection, database: string | null, schema: string | null): MenuItem => ({ text: "New table", onPick: () => setDialog(<TableDialog connection={connection} database={database} schema={schema} schemas={catalog.objectsOf(connection.id, connection.fields.kind === "sqlite" ? null : database).data?.schemas ?? []} onClose={() => setDialog(null)} />) });

  const show = (i: number) => {
    setAt(rows[i]?.key ?? null);
    if (rows[i]) note(rows[i]);
    if (!box) return;
    if (i * ROW < box.scrollTop) box.scrollTop = i * ROW;
    else if ((i + 1) * ROW > box.scrollTop + box.clientHeight) box.scrollTop = (i + 1) * ROW - box.clientHeight;
  };
  const typed = useRef({ text: "", at: 0 });
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const row = rows[now];
    if (row && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c" && "connection" in row.node && row.node.kind !== "note" && row.node.kind !== "choose") return e.preventDefault(), copy(row.label);
    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && e.key !== " ") {
      const text = e.timeStamp - typed.current.at < 700 ? typed.current.text + e.key : e.key;
      typed.current = { text, at: e.timeStamp };
      const to = treeFind(rows, now, text);
      if (to !== null) show(to);
      return e.preventDefault();
    }
    if (row && (e.key === "Enter" || e.key === " ")) open(row);
    else if (row && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
      const top = (box?.getBoundingClientRect().top ?? 0) + (now + 1) * ROW - (box?.scrollTop ?? 0);
      if (items(row).length > 0) setMenu({ row, x: (box?.getBoundingClientRect().left ?? 0) + 40, y: top });
    } else {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const go = now < 0 && /^Arrow|Home|End/.test(e.key) ? { to: 0 } : treeKey(rows, now, e.key);
      if (!go) return;
      if (go.to !== undefined) show(go.to);
      if (go.toggle !== undefined && row) toggle(row);
    }
    e.preventDefault();
  };
  const shown = rows.slice(seen.first, seen.last + 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-line bg-canvas pr-1 pl-3">
        <Icon name="search" size={13} className="shrink-0 text-quiet" />
        <input type="search" aria-label="Search connections and tables" placeholder="Search tables" value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => (e.key === "ArrowDown" ? (e.preventDefault(), box?.focus(), now < 0 && show(0)) : e.key === "Escape" && setFilter(""))} spellCheck={false} className="min-h-7 w-full min-w-0 bg-transparent px-1 text-sm outline-none placeholder:text-quiet" />
        <IconButton icon="refresh" label="Refresh everything that is connected" className="size-7!" disabled={!connections.some((c) => c.state === "on")} onClick={() => refreshAll(connections.filter((c) => c.state === "on"))} />
        <IconButton icon="plus" label="Add a connection" className="size-7!" onClick={() => form(null)} />
      </div>
      <div ref={setBox} role="tree" aria-label="Databases" aria-activedescendant={at === null ? undefined : `db:${at}`} tabIndex={0} onKeyDown={onKeyDown} onFocus={(e) => e.target === e.currentTarget && now < 0 && rows.length > 0 && setAt(rows[0]!.key)} className="relative min-h-0 flex-1 overflow-y-auto outline-none [&:focus-visible_[aria-selected=true]]:outline-[1.5px] [&:focus-visible_[aria-selected=true]]:-outline-offset-[1.5px] [&:focus-visible_[aria-selected=true]]:outline-accent">
        <div style={{ height: rows.length * ROW + 8 }} className="relative">
          {shown.map((row, i) => (
            <Line key={row.key} row={row} top={(seen.first + i) * ROW} on={row.key === at} find={filter} shown={shownIn(tabs, row)} onConnect={() => (setAt(row.key), row.node.kind === "connection" && (row.node.connection.state === "on" || row.node.connection.state === "connecting" ? disconnect(row.node.connection.id) : row.node.connection.state === "failed" ? connect(row.node.connection.id) : (toggle(row, true), connect(row.node.connection.id))))} onOpen={() => (setAt(row.key), note(row), open(row))} onToggle={() => (setAt(row.key), toggle(row))} onMenu={items(row).length > 0 ? (x, y) => (setAt(row.key), setMenu({ row, x, y })) : null} />
          ))}
        </div>
        {connections.length === 0 && (
          <div className="absolute inset-x-0 top-0 p-3 text-sm text-quiet">
            <p>No databases are connected.</p>
            <Button className="mt-2" onClick={() => form(null)}>
              Add a connection
            </Button>
          </div>
        )}
        {rows.length === 0 && connections.length > 0 && filter.trim() !== "" && (
          <div className="absolute inset-x-0 top-0 p-3 text-sm text-quiet">
            <p>Nothing found for “{filter.trim()}”.{connections.some((c) => c.state !== "on") ? " Only what is connected is searched: connect a database to look into it too." : ""}</p>
            <Button look="quiet" className="mt-2 -ml-3" onClick={() => setFilter("")}>
              Clear
            </Button>
          </div>
        )}
      </div>
      {menu && (
        <Popover
          label={menu.row.label}
          items={items(menu.row)}
          at={menu}
          onClose={(back) => {
            setMenu(null);
            if (back) box?.focus({ preventScroll: true });
          }}
        />
      )}
      {choice && <TickList label={choice.database === null ? `Databases of ${choice.connection.fields.name}` : `Schemas in ${choice.database}`} names={choice.all} ticked={choice.shown} at={choice.at} say={(n) => shownText(n, choice.all.length)} onClose={chosen} />}
      {dialog}
    </div>
  );
}

const DOT: Record<DbConnection["state"], string> = { on: "bg-good", off: "border border-quiet bg-page", connecting: "animate-pulse bg-accent", failed: "bg-bad" };

/** Whether this table has a tab, and whether that is the one in front. */
function shownIn({ all, open }: Tabs, { node }: TreeRow): "front" | "open" | null {
  if (node.kind !== "object") return null;
  const tab = all.find((t) => t.kind === "table" && samePlace({ ...t, object: t.object } as Place, placeOf(node)) && t.object === node.object.kind);
  return !tab ? null : tab.id === open ? "front" : "open";
}

/** With what was searched for marked in it. */
function Found({ text, find }: { text: string; find: string }) {
  const word = find.trim().toLowerCase();
  const at = word === "" ? -1 : text.toLowerCase().indexOf(word);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[2px] bg-ask/25 text-inherit">{text.slice(at, at + word.length)}</mark>
      {text.slice(at + word.length)}
    </>
  );
}

const WORDS = "shrink-0 text-xs text-quiet";
function Line({ row, top, on, find, shown, onOpen, onToggle, onMenu, onConnect }: { row: TreeRow; top: number; on: boolean; find: string; shown: "front" | "open" | null; onOpen: () => void; onToggle: () => void; onMenu: ((x: number, y: number) => void) | null; onConnect: () => void }) {
  const { node, level, label, open } = row;
  if (node.kind === "head")
    return (
      <div id={`db:${row.key}`} role="treeitem" aria-level={1} aria-expanded={open} aria-selected={on} style={{ top, height: ROW }} onClick={onToggle} className={`absolute inset-x-0 flex cursor-pointer items-end gap-1.5 px-2.5 pb-1 text-xs font-medium ${on ? "bg-picked" : ""} ${node.of === "prod" ? "text-ask" : "text-quiet hover:text-ink"}`}>
        {label}
        {!open && <span className="font-normal tabular-nums">{node.count}</span>}
      </div>
    );
  const { connection } = node;
  const c = node.kind === "connection" ? connection : null;
  const prod = connection.fields.stage === "prod";
  const icon = node.kind === "object" ? OBJECT[node.object.kind] : node.kind === "column" ? (node.column.key ? "key" : node.column.to ? "flows" : "column") : node.kind === "database" ? "database" : node.kind === "schema" ? "folder" : undefined;
  const title = c
    ? `${label}, ${stateWord(c).toLowerCase()}. ${[whereText(c.fields), c.version ?? kindName(c.fields.kind), ...c.notes].join(". ")}`
    : node.kind === "note"
      ? node.text
      : node.kind === "column"
        ? [`${label}  ${node.column.type}`, node.column.key && "part of the key", node.column.to && `points to ${node.column.to.table}.${node.column.to.column}`, !node.column.nullable && "needs a value", node.column.comment].filter(Boolean).join(", ")
        : node.kind === "object" && node.apart
          ? `${label} on ${connection.fields.name}, ${connection.fields.stage}`
          : label;
  return (
    <div
      id={`db:${row.key}`}
      role="treeitem"
      aria-level={level + 1}
      aria-expanded={open}
      aria-selected={on}
      aria-current={shown === "front" ? "page" : undefined}
      style={{ top, height: ROW, paddingLeft: 8 + (level - 1) * 14 }}
      onClick={onOpen}
      onDoubleClick={() => c && onToggle()}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      title={title}
      className={`group absolute inset-x-0 flex cursor-pointer items-center gap-1.5 pr-1 text-sm ${prod ? "shadow-[inset_2px_0_0_var(--color-ask)]" : ""} ${on ? "bg-picked" : shown === "front" ? "bg-hover" : "hover:bg-hover"}`}
    >
      {open === undefined ? <span className={node.kind === "note" ? "w-0" : "w-3.5 shrink-0"} /> : (
        <span onClick={(e) => (e.stopPropagation(), onToggle())} onDoubleClick={(e) => e.stopPropagation()} className="-m-1.5 shrink-0 p-1.5 text-quiet hover:text-ink pointer-coarse:-m-2.5 pointer-coarse:p-2.5">
          <Icon name={open ? "down" : "right"} size={14} />
        </span>
      )}
      {c && (
        <span className="relative shrink-0">
          <KindMark kind={c.fields.kind} />
          <span aria-label={stateWord(c)} role="img" className={`absolute -top-[3px] -right-[3px] size-[7px] rounded-full ring-2 ring-page ${DOT[c.state]}`} />
        </span>
      )}
      {icon && <Icon name={icon} size={13} className={`shrink-0 ${node.kind === "column" && node.column.key ? "text-accent" : shown ? "text-accent" : "text-quiet"}`} />}
      <span className={`min-w-0 truncate ${c ? "font-medium" : ""} ${node.kind === "object" || node.kind === "column" ? "font-mono text-xs" : node.kind === "group" || node.kind === "choose" || (node.kind === "note" && node.tone === "quiet") ? "text-quiet" : node.kind === "note" ? "text-bad" : ""} ${shown ? "font-medium" : ""}`}>
        <Found text={label} find={node.kind === "note" ? "" : find} />
      </span>
      {c && (
        <span className="flex shrink-0 items-baseline gap-1.5">
          {prod && <Stage stage="prod" />}
          {c.state === "connecting" ? <span className={WORDS}>Connecting…</span> : c.state === "failed" || (c.state === "off" && c.failed) ? <span className="text-xs text-bad">Failed</span> : c.fields.may === "read" && <span className={`${WORDS} group-hover:hidden ${c.state === "on" ? "" : `pointer-coarse:hidden ${on ? "hidden" : ""}`}`}>{MAYS.read}</span>}
          {c.notes.some((n) => n.includes("not encrypted")) && <span className="text-xs text-ask">not encrypted</span>}
        </span>
      )}
      <span className="flex-1" />
      {node.kind === "object" && node.apart && <span className={`min-w-0 max-w-[45%] shrink-[3] truncate pr-1 text-xs text-quiet ${onMenu ? "group-hover:hidden" : ""}`}>{connection.fields.name}</span>}
      {node.kind === "column" && <span className={`min-w-0 max-w-[50%] shrink-[20] truncate pr-1 font-mono text-[11px] text-quiet ${onMenu ? "group-hover:hidden" : ""}`}>{node.column.type}</span>}
      {node.kind === "choose" && <span className="shrink-0 pr-1 text-xs text-accent">Choose</span>}
      {node.kind === "note" && node.more && node.tone === "bad" && <span className="shrink-0 pr-1 text-xs text-accent">Details</span>}
      {node.kind === "note" && node.again && <span className="shrink-0 text-xs text-accent">Try again</span>}
      {node.kind === "group" && <span className="shrink-0 pr-1 text-xs text-quiet tabular-nums">{shortCount(node.count)}</span>}
      {node.kind === "object" && node.object.rows !== null && <span title="Rows, about" className={`shrink-0 pr-1 text-[11px] text-quiet tabular-nums ${onMenu ? "group-hover:hidden" : ""}`}>{shortCount(node.object.rows)}</span>}
      {c && (
        <button type="button" tabIndex={-1} onClick={(e) => (e.stopPropagation(), onConnect())} onDoubleClick={(e) => e.stopPropagation()} className={`h-6 shrink-0 rounded-md px-1.5 text-xs hover:bg-hover ${c.state === "on" ? "text-quiet hover:text-ink pointer-coarse:hidden!" : "text-accent pointer-coarse:block!"} ${on && c.state !== "on" ? "" : "hidden group-hover:block"}`}>
          {c.state === "on" ? "Disconnect" : c.state === "connecting" ? "Stop" : c.state === "failed" || c.failed ? "Try again" : "Connect"}
        </button>
      )}
      {onMenu && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`More for ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            const b = e.currentTarget.getBoundingClientRect();
            onMenu(b.left, b.bottom);
          }}
          className="hidden size-6 shrink-0 items-center justify-center rounded-md text-quiet group-hover:flex hover:text-ink pointer-coarse:flex"
        >
          <Icon name="more" size={14} />
        </button>
      )}
    </div>
  );
}
