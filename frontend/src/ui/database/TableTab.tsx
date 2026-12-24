import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DbCell, DbConnection, DbFilter, DbRows } from "../../../../shared/database.ts";
import { addRow, asEdits, changesOf, goneText, isNew, mergeInto, othersElsewhere, otherText, rowId, staleText, touched, wholeOf, type Fresh, type Step } from "../../logic/database/edits.ts";
import { project } from "../../logic/database/columns.ts";
import { countText, isWhole, type Marked, type Spot } from "../../logic/database/grid.ts";
import { firstRows, tableName } from "../../logic/database/sql.ts";
import { change, hasRows, openQuery, type TableTab as Table } from "../../logic/database/tabs.ts";
import { plainError } from "../../logic/errors.ts";
import { choices } from "../../logic/pick.ts";
import { Blank, Button, ErrorText, IconButton } from "../bits.tsx";
import { useWidth } from "../hooks.ts";
import { later } from "../later.tsx";
import { Select } from "../Select.tsx";
import { BesideGrid, CellValue, RowValues, type Beside } from "./CellValue.tsx";
import { ColumnsButton, useColumns } from "./Columns.tsx";
import { Bar, keyName, NotYet, SMALL, Stage, useBench, useCatalog, useWanted } from "./desk.tsx";
import { Grid, SumLine, type GridEdits } from "./Grid.tsx";
import { ImportDialog } from "./Import.tsx";
import { Structure } from "./Structure.tsx";

const SqlText = later(() => import("./Editor.tsx").then((m) => m.SqlText));
const PAGE = 200;
const VIEWS = { data: "Data", structure: "Structure", statement: "Statement" } as const;

export function TableTab({ tab }: { tab: Table }) {
  const { desk, connections } = useBench();
  const connection = connections.find((c) => c.id === tab.connectionId);
  const [wanted, connect] = useWanted(connection);
  const patch = (p: Partial<Table>) => desk.setTabs((t) => change<Table>(t, tab.id, p));
  if (!connection) return <Blank title="This connection is gone"><p className="text-quiet">It was removed. Close this tab.</p></Blank>;
  if (!wanted) return <NotYet connection={connection} onGo={connect} />;
  return <Opened tab={tab} connection={connection} patch={patch} />;
}

function Opened({ tab, connection, patch }: { tab: Table; connection: DbConnection; patch: (p: Partial<Table>) => void }) {
  const { desk } = useBench();
  const { fields } = connection;
  // Only what was really opened counts, not every tab that is there from last time.
  useEffect(() => desk.visit({ connectionId: tab.connectionId, database: tab.database, schema: tab.schema, name: tab.name, object: tab.object }), [desk, tab.id, tab.name]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        {hasRows(tab.object) && (
          <div className="segments mr-1.5">
            {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((v) => (
              <button key={v} type="button" aria-pressed={tab.view === v} onClick={() => patch({ view: v })} className="min-h-[26px]! pointer-coarse:min-h-[38px]!">
                {VIEWS[v]}
              </button>
            ))}
          </div>
        )}
        <span className="flex min-w-0 flex-1 basis-32 items-baseline gap-2">
        <span className="min-w-0 truncate font-mono text-xs">
          {tab.schema && <span className="text-quiet">{tab.schema}.</span>}
          {tab.name}
        </span>
        <span className="flex min-w-0 shrink-[20] items-baseline gap-2 text-xs text-quiet">
          <span className="truncate">
            {fields.name}
            {tab.database && `, ${tab.database}`}
          </span>
          <Stage stage={fields.stage} />
          {fields.may === "read" && <span className="shrink-0">Read only</span>}
        </span>
        </span>
        {hasRows(tab.object) && (
          <Button look="quiet" className={SMALL} onClick={() => desk.setTabs((t) => openQuery(t, { connectionId: tab.connectionId, database: tab.database, sql: firstRows(tab.schema, tab.name, fields.kind) }))}>
            New query
          </Button>
        )}
      </Bar>
      {tab.view === "data" && hasRows(tab.object) ? <Data key={tab.id} tab={tab} connection={connection} patch={patch} /> : tab.view === "structure" && hasRows(tab.object) ? <Structure tab={tab} connection={connection} /> : <Source tab={tab} connection={connection} />}
    </div>
  );
}

/** The statement that makes it. */
function Source({ tab, connection }: { tab: Table; connection: DbConnection }) {
  const { desk } = useBench();
  const [state, setState] = useState<{ text: string } | { error: string } | null>(null);
  const [again, setAgain] = useState(0);
  const { connectionId: id, database, schema, name, object: kind } = tab;
  useEffect(() => {
    let gone = false;
    setState(null);
    desk.client.request("db.source", { id, database, schema, name, kind }).then(
      ({ text }) => gone || setState({ text }),
      (err: unknown) => gone || setState({ error: plainError(err) }),
    );
    return () => void (gone = true);
  }, [desk, id, database, schema, name, kind, again]);
  if (!state) return <p className="p-4 text-sm text-quiet">Loading…</p>;
  if ("error" in state) return <Failed title="The statement can’t be shown" error={state.error} onAgain={() => setAgain(again + 1)} />;
  return <SqlText text={state.text} kind={connection.fields.kind} label={`The statement that makes ${name}`} />;
}

export const Failed = ({ title, error, onAgain }: { title: string; error: string; onAgain: () => void }) => (
  <Blank title={title}>
    <ErrorText>{error}</ErrorText>
    <Button onClick={onAgain}>Try again</Button>
  </Blank>
);

const NONE: DbRows["columns"] = [];
type Answer = DbRows & { key: string[]; total: number | null };
const IS: Record<DbFilter["is"], string> = { "=": "is", "!=": "is not", contains: "contains", starts: "starts with", ">": "more than", ">=": "at least", "<": "less than", "<=": "at most", null: "is NULL", "not null": "is not NULL" };

function Data({ tab, connection, patch }: { tab: Table; connection: DbConnection; patch: (p: Partial<Table>) => void }) {
  const { desk, ask, say } = useBench();
  const catalog = useCatalog();
  const { connectionId: id, database, schema, name: table, filters, sort } = tab;
  const [from, setFrom] = useState(0);
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [marked, setMarked] = useState<Marked | null>(null);
  const [open, setOpen] = useState<Beside | null>(null);
  const [finding, setFinding] = useState(false);
  const [steps, setStepsNow] = useState<Step[]>(() => desk.steps.get(tab.id) ?? []);
  const [draft, setDraft] = useState<DbFilter[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const wide = useWidth(box) > 700;
  const latest = useRef(0);
  const numbers = useRef(steps.length + 1);
  const setSteps = (next: Step[]) => {
    next.length > 0 ? desk.steps.set(tab.id, next) : desk.steps.delete(tab.id);
    setStepsNow(next);
  };

  const load = useCallback(async () => {
    const mine = ++latest.current;
    setBusy(true);
    try {
      const next = await desk.client.request("db.rows", { id, database, schema, table, filters, sort, from, limit: PAGE });
      if (mine !== latest.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine !== latest.current) return;
      setError(plainError(err));
    }
    setBusy(false);
  }, [desk, id, database, schema, table, JSON.stringify([filters, sort]), from]);
  useEffect(() => {
    setMarked(null);
    void load();
    return () => void latest.current++;
  }, [load]);
  useEffect(() => {
    const again = (...of: (string | null)[]) => void (JSON.stringify(of) === JSON.stringify([id, database, schema, table]) && load());
    desk.rows.add(again);
    return () => void desk.rows.delete(again);
  }, [desk, id, database, schema, table, load]);
  useEffect(() => void catalog.loadTable(id, database, schema, table), [catalog, id, database, schema, table]);
  const about = catalog.tableOf(id, database, schema, table).data;

  const changes = useMemo(() => changesOf(steps), [steps]);
  const readOnly = connection.fields.may === "read";
  const key = data?.key ?? [];
  const can = !readOnly && tab.object === "table" && key.length > 0;
  const columnsOf = useColumns(`t:${JSON.stringify([id, database, schema, table])}`, data?.columns ?? NONE);
  const view = useMemo(() => data && project(data, columnsOf.cols), [data, columnsOf.cols]);
  /** What is on the screen: the new rows, then those of the database with what was changed in them. */
  const shown = useMemo(() => {
    if (!data || !view) return null;
    // By all columns: the key may be hidden.
    const ids = [...changes.added, ...data.rows.map((r) => rowId(data.columns, r, key))];
    const rows = [...changes.added.map((): DbCell[] => view.columns.map(() => null)), ...view.rows].map((r, i) => {
      const set = ids[i] === null ? undefined : changes.set.get(ids[i]!);
      return set ? view.columns.map((c, n) => (set.has(c.name) ? set.get(c.name)! : (r[n] ?? null))) : r;
    });
    return { columns: view.columns, rows, ids };
  }, [data, view, changes]);

  const whole = async ({ row, col }: Spot): Promise<string | null> => {
    const id2 = shown!.ids[row]!;
    return (await desk.client.request("db.cell", { id, database, schema, table, key: JSON.parse(id2) as Record<string, string | null>, column: shown!.columns[col]!.name })).value;
  };
  /** Long values that were loaded to change them: what they were is sent along. */
  const wholes = useRef(new Map<string, string | null>());
  const why = () => (readOnly ? "This connection is read only. Change that in its settings." : tab.object !== "table" ? "A view can’t be changed here, only the tables it shows." : "This table has no key, so one row can’t be told from another. Change it with a query.");
  const edits: GridEdits = {
    start: async (at) => {
      if (!can) return say(why(), "bad"), undefined;
      const row = shown!.ids[at.row];
      const column = about?.columns.find((c) => c.name === shown!.columns[at.col]!.name);
      if (row === null || row === undefined) return say("The key of this row is too long to change it here. Use a query.", "bad"), undefined;
      if (changes.deleted.has(row)) return say("This row will be deleted. Undo that first.", "bad"), undefined;
      if (column?.generated && !isNew(row)) return say("The database works this value out itself.", "bad"), undefined;
      const cell = shown!.rows[at.row]![at.col] ?? null;
      if (isWhole(cell)) return cell;
      try {
        const value = await whole(at);
        wholes.current.set(`${row}\n${column?.name}`, value);
        return value;
      } catch (err) {
        return say(plainError(err), "bad"), undefined;
      }
    },
    set: ({ row, col }, value) => {
      const rowKey = shown!.ids[row]!;
      const column = shown!.columns[col]!.name;
      const now = shown!.rows[row]![col];
      if (now === value && !(isNew(rowKey) && value !== null)) return;
      const was = isNew(rowKey) ? undefined : (view!.rows[row - changes.added.length]![col] ?? null);
      const loaded = wholes.current.get(`${rowKey}\n${column}`);
      setSteps([...steps, { do: "set", row: rowKey, column, value, was: was !== undefined && !isWhole(was) && loaded !== undefined ? loaded : was }]);
    },
    remove: (rows) => {
      if (!can) return say(why(), "bad");
      const ids = rows.flatMap((r) => (shown!.ids[r] && !changes.deleted.has(shown!.ids[r]!) ? [shown!.ids[r]!] : []));
      if (ids.length > 0) {
        const was = Object.fromEntries(data!.rows.flatMap((r) => { const known = rowId(data!.columns, r, key); return known !== null && ids.includes(known) ? [[known, wholeOf(data!.columns, r)]] : []; }));
        setSteps([...steps, { do: "delete", rows: ids, was }]);
      }
    },
    mark: (row) => {
      const rowKey = shown?.ids[row];
      return !rowKey ? undefined : isNew(rowKey) ? "new" : changes.deleted.has(rowKey) ? "deleted" : undefined;
    },
    isChanged: ({ row, col }) => {
      const rowKey = shown?.ids[row];
      return rowKey ? (changes.set.get(rowKey)?.has(shown!.columns[col]!.name) ?? false) : false;
    },
    other: ({ row, col }) => {
      const rowKey = shown?.ids[row];
      const other = rowKey ? changes.others.get(rowKey)?.get(shown!.columns[col]!.name) : undefined;
      return other && otherText(other);
    },
  };
  const elsewhere = shown ? othersElsewhere(changes, shown.ids) : [];
  const others = [...changes.others.values()].reduce((n, m) => n + m.size, 0);
  /** The page as it is now, and each row that is changed here, also those on other pages. */
  const look = async (mine: readonly Step[]): Promise<{ page: Answer; fresh: Fresh }> => {
    const at = { id, database, schema, table };
    const page = await desk.client.request("db.rows", { ...at, filters, sort, from, limit: PAGE });
    const named = (r: readonly DbCell[], of: DbRows["columns"]) => Object.fromEntries(of.map((c, i) => [c.name, r[i] ?? null]));
    const fresh = new Map<string, Record<string, DbCell> | null>(page.rows.flatMap((r) => { const known = rowId(page.columns, r, page.key); return known === null ? [] : [[known, named(r, page.columns)]]; }));
    const saw = new Map<string, Set<string>>();
    for (const s of mine) {
      if (s.do === "set" && isWhole(s.was)) saw.set(s.row, new Set([...(saw.get(s.row) ?? []), s.column]));
      else if (s.do === "delete") for (const r of s.rows) saw.set(r, new Set([...(saw.get(r) ?? []), ...Object.keys(s.was?.[r] ?? {})]));
    }
    const rows = touched(mine);
    const one = async (row: string) => {
      const key = JSON.parse(row) as Record<string, string | null>;
      if (!fresh.has(row)) {
        const found = await desk.client.request("db.rows", { ...at, filters: Object.entries(key).map(([column, value]) => (value === null ? { column, is: "null" as const, value: "" } : { column, is: "=" as const, value })), sort: [], from: 0, limit: 1 });
        fresh.set(row, found.rows[0] ? named(found.rows[0], found.columns) : null);
      }
      const now = fresh.get(row);
      // Seen whole before, so the whole of now is needed to compare.
      if (now) for (const column of saw.get(row) ?? []) if (now[column] !== undefined && !isWhole(now[column])) now[column] = (await desk.client.request("db.cell", { ...at, key, column })).value;
    };
    for (let i = 0; i < rows.length; i += 6) await Promise.all(rows.slice(i, i + 6).map(one));
    return { page, fresh };
  };
  const review = () =>
    ask({
      title: `Save ${countText(changes.count, "change")} in ${table}?`,
      connection,
      database,
      note: changes.count > 1 ? "All of it is saved, or nothing." : undefined,
      send: (yes) => desk.client.request("db.edit", { id, database, schema, table, edits: asEdits(steps), ...yes }),
      wayOn: async () => {
        const text = staleText(mergeInto(steps, (await look(steps)).fresh));
        if (text === null) return null;
        return {
          text,
          button: "Load the table again and keep my changes",
          go: async () => {
            const { page, fresh } = await look(desk.steps.get(tab.id) ?? []);
            const next = mergeInto(desk.steps.get(tab.id) ?? [], fresh);
            latest.current++; // an older answer must not come over it
            setBusy(false);
            setError(null);
            setData(page);
            setSteps(next.steps);
            if (next.gone > 0) say(goneText(next.gone), "bad");
          },
        };
      },
      onDone: () => {
        setSteps([]);
        say(`${countText(changes.count, "change")} saved`);
        void load();
      },
    });
  // Not saved yet: the browser asks before the page goes.
  useEffect(() => {
    if (steps.length === 0) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [steps.length === 0]);

  const setFilters = (next: DbFilter[]) => {
    setFrom(0);
    patch({ filters: next });
  };
  if (!data || !shown) return error ? <Failed title="The rows can’t be shown" error={error} onAgain={() => void load()} /> : <p className="p-4 text-sm text-quiet">Loading…</p>;
  const columns = choices(Object.fromEntries(data.columns.map((c) => [c.name, c.name])));
  const spot = marked?.to;
  const cell = spot && shown.rows[spot.row]?.[spot.col];
  const last = from + data.rows.length;
  const rows = draft ?? filters;
  const complete = (f: DbFilter) => f.is === "null" || f.is === "not null" || f.value !== "";
  const apply = (next = rows) => {
    setDraft(null);
    setFilters(next.filter(complete));
  };
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-2.5 py-1.5">
        {rows.map((f, i) => {
          const set = (p: Partial<DbFilter>, now = false) => {
            const next = rows.map((r, n) => (n === i ? { ...r, ...p } : r));
            now && complete(next[i]!) ? apply(next) : setDraft(next);
          };
          return (
            <span key={i} className="flex min-w-0 items-center">
              <Select aria-label="Column" className="min-h-7! rounded-r-none! font-mono text-xs!" value={f.column} options={columns} onPick={(column) => set({ column }, true)} />
              <Select aria-label="How to compare" className="-ml-px min-h-7! rounded-none! text-xs!" value={f.is} options={choices(IS)} onPick={(is) => set({ is }, true)} />
              {f.is !== "null" && f.is !== "not null" && (
                <input aria-label="Value" autoFocus={draft !== null && f.value === ""} value={f.value} spellCheck={false} onChange={(e) => set({ value: e.target.value })} onKeyDown={(e) => e.key === "Enter" && apply()} onBlur={() => draft && f.value !== "" && apply()} className="field -ml-px min-h-7! w-32 rounded-none! font-mono text-xs!" />
              )}
              <IconButton icon="close" label="Remove this filter" className="-ml-px size-7! rounded-l-none! border border-edge [&_svg]:size-3" onClick={() => apply(rows.filter((_, n) => n !== i))} />
            </span>
          );
        })}
        <Button look="quiet" className={SMALL} disabled={data.columns.length === 0} onClick={() => setDraft([...rows, { column: spot && shown.columns[spot.col] ? shown.columns[spot.col]!.name : data.columns[0]!.name, is: "=", value: "" }])}>
          Filter
        </Button>
        <span className="flex-1" />
        {tab.object === "table" && !readOnly && (
          <>
            <Button look="quiet" className={SMALL} disabled={!can} title={can ? undefined : why()} onClick={() => (setSteps(addRow(steps, numbers.current++)), setMarked({ from: { row: changes.added.length, col: 0 }, to: { row: changes.added.length, col: 0 } }), box?.querySelector<HTMLElement>("[role=grid]")?.focus())}>
              Add a row
            </Button>
            <Button look="quiet" className={SMALL} onClick={() => setImporting(true)}>
              Read in a CSV
            </Button>
          </>
        )}
        <ColumnsButton of={columnsOf} />
        <IconButton icon="search" label={`Search in these rows (${keyName("⌘F", "Ctrl+F")})`} className="size-7!" disabled={shown.rows.length === 0} onClick={() => setFinding(!finding)} />
        <IconButton icon="refresh" label="Read the rows again" className="size-7!" disabled={busy} onClick={() => void load()} />
      </div>
      {error && (
        <div className="border-b border-line px-3 py-2">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {!can && !readOnly && tab.object === "table" && <p className="border-b border-line px-3 py-1.5 text-xs text-quiet">{why()}</p>}
      <div ref={setBox} aria-busy={busy} className="relative flex min-h-0 flex-1">
        <Grid
          result={shown}
          table={tableName(schema, table, connection.fields.kind)}
          kind={connection.fields.kind}
          label={`Rows of ${table}`}
          from={from - changes.added.length}
          marked={marked}
          onMarked={setMarked}
          onOpen={() => setOpen(open ?? "value")}
          finding={finding}
          onFinding={setFinding}
          pinned={columnsOf.pinned}
          onMove={columnsOf.onMove}
          columnItems={(c) => [
            { text: "Filter by this column", onPick: () => setDraft([...rows, { column: shown.columns[c]!.name, is: "=", value: "" }]) },
            ...columnsOf.items(c),
          ]}
          edits={readOnly || tab.object !== "table" ? undefined : edits}
          sort={{
            of: (c) => {
              const one = sort.find((s) => s.column === shown.columns[c]!.name);
              return one && (one.down ? "down" : "up");
            },
            to: (c, way, more) => {
              const column = shown.columns[c]!.name;
              const rest = more ? sort.filter((s) => s.column !== column) : [];
              setFrom(0);
              patch({ sort: way ? [...rest, { column, down: way === "down" }] : rest });
            },
          }}
          items={({ row, col }) => {
            const value = shown.rows[row]![col] ?? null;
            const column = shown.columns[col]!.name;
            const filter = (f: DbFilter) => () => setFilters([...filters, f]);
            return [
              { text: "Show the whole row", onPick: () => setOpen("row") },
              ...(isWhole(value)
                ? value === null
                  ? [{ text: "Only rows where this is NULL", onPick: filter({ column, is: "null", value: "" }) }, { text: "Only rows where this is not NULL", onPick: filter({ column, is: "not null", value: "" }) }]
                  : [{ text: "Only rows with this value", onPick: filter({ column, is: "=", value }) }, { text: "Without rows with this value", onPick: filter({ column, is: "!=", value }) }]
                : []),
            ];
          }}
        />
        {shown.rows.length === 0 && <p className="pointer-events-none absolute inset-x-0 top-12 text-center text-sm text-quiet">{filters.length > 0 ? "No rows match the filter" : from > 0 ? "No more rows" : "No rows in here yet"}</p>}
        {open && spot && cell !== undefined && (
          <BesideGrid view={open} wide={wide} row={spot.row} rows={shown.rows.length} from={from - changes.added.length} onView={setOpen} onClose={() => setOpen(null)} onRow={(row) => setMarked({ from: { row, col: spot.col }, to: { row, col: spot.col } })}>
            {open === "row" ? (
              <RowValues columns={shown.columns} cells={shown.rows[spot.row]!} on={spot.col} onPick={(col) => (setMarked({ from: { row: spot.row, col }, to: { row: spot.row, col } }), setOpen("value"))} />
            ) : (
              <CellValue key={`${shown.ids[spot.row]}:${spot.col}:${isWhole(cell) ? cell : ""}`} name={shown.columns[spot.col]!.name} type={shown.columns[spot.col]!.type} cell={cell} whole={shown.ids[spot.row] ? () => whole(spot) : undefined} onSet={can && !changes.deleted.has(shown.ids[spot.row] ?? "") ? (v) => edits.set(spot, v) : undefined} />
            )}
          </BesideGrid>
        )}
      </div>
      <footer className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-3 py-1 text-xs text-quiet">
        {changes.count > 0 ? (
          <>
            <span role="status" className="text-sm font-medium text-ask">{countText(changes.count, "change")}, not saved yet</span>
            <span title={elsewhere.join("\n\n") || undefined} className="min-w-0 flex-1 basis-32 truncate">
              {others > 0 && `${countText(others, "marked cell")} changed meanwhile`}
              {elsewhere.length > 0 && `, ${elsewhere.length} not on this page`}
            </span>
            <Button look="quiet" className={SMALL} onClick={() => setSteps(steps.slice(0, -1))}>
              Undo the last
            </Button>
            <Button className={SMALL} onClick={() => setSteps([])}>
              Throw all away
            </Button>
            <Button look="main" className={SMALL} onClick={review}>
              Save…
            </Button>
          </>
        ) : (
          <>
            <span role="status" className="tabular-nums">
              {data.rows.length > 0 && `${new Intl.NumberFormat("en-US").format(from + 1)} to ${new Intl.NumberFormat("en-US").format(last)}`}
              {data.total !== null && data.rows.length > 0 && ` of ${countText(data.total, "row")}`}
            </span>
            <SumLine result={shown} marked={marked} />
            <span className="flex-1" />
            {(from > 0 || data.more) && (
              <>
                <Button look="quiet" className={SMALL} disabled={from === 0 || busy} onClick={() => setFrom(Math.max(0, from - PAGE))}>
                  Back
                </Button>
                <Button look="quiet" className={SMALL} disabled={!data.more || busy} onClick={() => setFrom(from + PAGE)}>
                  Next
                </Button>
              </>
            )}
          </>
        )}
      </footer>
      {importing && <ImportDialog tab={tab} connection={connection} columns={data.columns.map((c) => c.name)} onClose={() => setImporting(false)} onDone={() => (setImporting(false), void load())} />}
    </>
  );
}
