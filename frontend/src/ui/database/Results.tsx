import { useMemo, useRef, useState } from "react";
import type { DbCell, DbKind, DbPart } from "../../../../shared/database.ts";
import { project, sorted } from "../../logic/database/columns.ts";
import { cellLine, copied, COPY_AS, countText, timeText, type CopyAs, type Marked } from "../../logic/database/grid.ts";
import type { RunState } from "../../logic/database/runs.ts";
import { tokens } from "../../logic/database/sql.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, IconButton, Menu } from "../bits.tsx";
import { useNow, useWidth } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { BesideGrid, CellValue, RowValues, type Beside } from "./CellValue.tsx";
import { ColumnsButton, useColumns } from "./Columns.tsx";
import { keyName, SMALL, useBench } from "./desk.tsx";
import { Grid, SumLine } from "./Grid.tsx";

/** The table a SELECT is about, as a name for a copied INSERT. */
const tableOf = (sql: string, kind: DbKind): string => {
  const all = tokens(sql, kind).filter((t) => t.type !== "comment");
  const at = all.findIndex((t) => t.value === "FROM");
  const next = all[at + 1];
  if (at < 0 || !next || (next.type !== "word" && next.type !== "quoted")) return "table_name";
  let text = next.text;
  for (let i = at + 2; all[i]?.text === "." && all[i + 1]; i += 2) text += `.${all[i + 1]!.text}`;
  return text;
};
const said = (part: DbPart): string => (part.kind === "rows" ? countText(part.result.rows.length, "row") + (part.result.more ? " read" : "") : part.kind === "error" ? "Failed" : part.changed === null ? "Done" : `${countText(part.changed, "row")} changed`);
const firstWords = (sql: string) => sql.replace(/\s+/g, " ").slice(0, 60);

/** What came back: one after the other for each statement. */
export function Results({ run, kind, picked, onPick, onStop, onMore, onGo, onFix }: { run: RunState; kind: DbKind; /** Which one is looked at. */ picked: number; onPick: (n: number) => void; onStop: () => void; onMore: (sql: string) => void; onGo: (at: number) => void; onFix: ((part: Extract<DbPart, { kind: "error" }>) => void) | null }) {
  const { connections, form } = useBench();
  const { parts } = run;
  const part = parts[Math.min(picked, parts.length - 1)];
  if (run.phase === "running") return <Running run={run} onStop={onStop} />;
  if (run.phase === "failed" || run.phase === "refused")
    return (
      <div role="alert" className="flex max-w-2xl flex-col gap-2 p-4">
        <p className="font-medium text-bad">It did not run</p>
        <p className="[overflow-wrap:anywhere]">{run.message}</p>
        {run.checks.flatMap((c, i) => (c.warning ? [<p key={i} className="text-sm text-quiet">{c.warning}</p>] : []))}
        {run.phase === "refused" && (
          <div className="pt-1">
            <Button onClick={() => form(connections.find((c) => c.id === run.asked.id) ?? null)}>Connection settings</Button>
          </div>
        )}
      </div>
    );
  if (!part) return <p className="p-4 text-sm text-quiet">{run.stopped ? "Stopped. Nothing came back." : "It ran. There was nothing to show."}</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {parts.length > 1 && (
        <div role="tablist" aria-label="Results" className="flex h-8 shrink-0 items-stretch overflow-x-auto border-b border-line bg-canvas text-xs [scrollbar-width:none]">
          {parts.map((p, i) => (
            <button key={i} type="button" role="tab" aria-selected={p === part} title={firstWords(p.sql)} onClick={() => onPick(i)} className={`flex max-w-64 shrink-0 items-center gap-2 border-r border-line px-3 ${p === part ? "bg-page" : "text-quiet hover:bg-hover hover:text-ink"}`}>
              <span className="text-quiet tabular-nums">{i + 1}</span>
              <span className="truncate font-mono">{firstWords(p.sql) || "Note"}</span>
              <span className={`shrink-0 ${p.kind === "error" ? "text-bad" : "text-quiet"}`}>{said(p)}</span>
            </button>
          ))}
        </div>
      )}
      {part.kind === "rows" ? (
        <RowsPart key={`${run.startedAt}:${parts.indexOf(part)}`} part={part} run={run} kind={kind} onMore={onMore} />
      ) : part.kind === "done" ? (
        <div role="status" className="flex flex-col gap-1.5 p-4">
          {part.sql !== "" && (
            <p>
              {said(part)} <span className="text-quiet">in {timeText(part.ms)}</span>
            </p>
          )}
          {part.notice && <p className={`text-sm whitespace-pre-wrap ${part.sql === "" ? "" : "text-quiet"}`}>{part.notice}</p>}
          {run.stopped && <p className="text-sm text-ask">You stopped it here. What stood after this did not run.</p>}
        </div>
      ) : (
        <div role="alert" className="flex min-h-0 max-w-3xl flex-col gap-3 overflow-y-auto p-4">
          <div className="flex flex-col gap-1">
            <p className="font-medium text-bad [overflow-wrap:anywhere]">{part.message}</p>
            {part.hint && <p className="[overflow-wrap:anywhere]">{part.hint}</p>}
          </div>
          {parts.length > 1 && <pre className="max-h-32 overflow-auto font-mono text-xs whitespace-pre-wrap text-quiet">{part.sql}</pre>}
          <div className="flex flex-wrap gap-2">
            {onFix && (
              <Button className={SMALL} onClick={() => onFix(part)}>
                Fix this with Claude
              </Button>
            )}
            {part.at !== null && (
              <Button look="quiet" className={SMALL} onClick={() => onGo(run.asked.at + part.at!)}>
                Go to the place
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Running({ run, onStop }: { run: RunState; onStop: () => void }) {
  const now = useNow(100);
  return (
    <div role="status" className="flex items-center gap-3 p-4 text-sm">
      <span className="size-1.5 animate-pulse rounded-full bg-accent" />
      <span className="tabular-nums">{run.stopping ? "Stopping…" : `Running for ${timeText(Math.max(0, now - run.startedAt))}`}</span>
      <Button className={SMALL} disabled={run.stopping} onClick={onStop}>
        Stop
      </Button>
    </div>
  );
}

function RowsPart({ part, run, kind, onMore }: { part: Extract<DbPart, { kind: "rows" }>; run: RunState; kind: DbKind; onMore: (sql: string) => void }) {
  const { desk, say } = useBench();
  const read = part.result;
  const [marked, setMarked] = useState<Marked | null>(null);
  const [open, setOpen] = useState<Beside | null>(null);
  const [finding, setFinding] = useState(false);
  /** Of the file that is written now. */
  const [exporting, setExporting] = useState<string | null>(null);
  const stopped = useRef(false);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const wide = useWidth(box) > 700;
  const table = useMemo(() => tableOf(part.sql, kind), [part.sql, kind]);
  const columns = useColumns(`q:${run.asked.id}:${read.columns.map((c) => c.name).join("\n")}`, read.columns);
  // By the places of the columns as they came, whatever the user did with them.
  const [sort, setSort] = useState<{ col: number; down: boolean } | null>(null);
  const [only, setOnly] = useState<{ col: number; value: DbCell; not: boolean }[]>([]);
  const result = useMemo(() => {
    const rows = sort || only.length > 0 ? sorted(read, sort, only).map((i) => read.rows[i]!) : read.rows;
    return project({ columns: read.columns, rows }, columns.cols);
  }, [read, sort, only, columns.cols]);
  const change = (then: () => void) => (setMarked(null), then());
  const spot = marked?.to;
  const cell = spot && result.rows[spot.row]?.[spot.col];
  const everything = { top: 0, left: 0, bottom: result.rows.length - 1, right: result.columns.length - 1 };
  const copyAll = (as: CopyAs) => {
    const { text, cut } = copied(result, everything, as, { kind, table });
    void navigator.clipboard.writeText(text).then(() => say(cut ? "Copied. Very long values are in it only in part." : `Copied ${countText(result.rows.length, "row")}`));
  };
  const save = async (as: "csv" | "json" | "sql") => {
    const exportId = crypto.randomUUID();
    stopped.current = false;
    setExporting(exportId);
    try {
      const { path, rows } = await desk.client.request("db.export", { id: run.asked.id, database: run.asked.database, ...(run.asked.schema && { schema: run.asked.schema }), sql: part.sql, as, exportId });
      say(`${countText(rows, "row")} saved in ${path}`);
    } catch (err) {
      say(plainError(err), stopped.current ? "quiet" : "bad");
    }
    setExporting(null);
  };
  return (
    <>
      <div ref={setBox} className="relative flex min-h-0 flex-1">
        {result.columns.length === 0 ? (
          <p className="p-4 text-sm text-quiet">It gave no columns back.</p>
        ) : (
          <Grid result={result} table={table} kind={kind} label="Rows that came back" marked={marked} onMarked={setMarked} onOpen={() => setOpen(open ?? "value")}
            finding={finding}
            onFinding={setFinding}
            pinned={columns.pinned}
            onMove={columns.onMove}
            columnItems={(c) => columns.items(c)}
            sort={{
              of: (c) => (sort?.col === columns.cols[c] ? (sort!.down ? "down" : "up") : undefined),
              to: (c, way) => change(() => setSort(way && { col: columns.cols[c]!, down: way === "down" })),
            }}
            items={({ row, col }) => {
              const add = (not: boolean) => change(() => setOnly([...only, { col: columns.cols[col]!, value: result.rows[row]![col] ?? null, not }]));
              return [{ text: "Show the whole row", onPick: () => setOpen("row") }, { text: "Only rows with this value", onPick: () => add(false) }, { text: "Without rows with this value", onPick: () => add(true) }];
            }}
          />
        )}
        {result.rows.length === 0 && result.columns.length > 0 && <p className="pointer-events-none absolute inset-x-0 top-12 text-center text-sm text-quiet">{only.length > 0 ? "None of the rows that were read match" : "No rows match"}</p>}
        {open && spot !== undefined && cell !== undefined && (
          <BesideGrid view={open} wide={wide} row={spot.row} rows={result.rows.length} onView={setOpen} onClose={() => setOpen(null)} onRow={(row) => setMarked({ from: { row, col: spot.col }, to: { row, col: spot.col } })}>
            {open === "row" ? (
              <RowValues columns={result.columns} cells={result.rows[spot.row]!} on={spot.col} onPick={(col) => (setMarked({ from: { row: spot.row, col }, to: { row: spot.row, col } }), setOpen("value"))} />
            ) : (
              <CellValue key={`${spot.row}:${spot.col}`} name={result.columns[spot.col]!.name} type={result.columns[spot.col]!.type} cell={cell} />
            )}
          </BesideGrid>
        )}
      </div>
      <footer role="status" className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 border-t border-line px-3 text-xs text-quiet">
        <span className="text-ink tabular-nums">{only.length > 0 && `${result.rows.length} of `}{countText(read.rows.length, "row")}</span>
        {only.map((o, i) => (
          <button key={i} type="button" title="Show these rows again" onClick={() => change(() => setOnly(only.filter((x) => x !== o)))} className="flex max-w-56 items-center gap-1 rounded-sm bg-hover px-1.5 font-mono text-[11px] text-ink">
            <span className="truncate">{read.columns[o.col]!.name} {o.not ? "is not" : "is"} {o.value === null ? "NULL" : cellLine(o.value)}</span>
            <Icon name="close" size={10} />
          </button>
        ))}
        {read.more && (sort || only.length > 0) && <span className="text-ask">{sort ? "Sorted" : "Looked for"} only among the rows that were read.</span>}
        {read.more && (
          <span>
            There are more.{" "}
            {run.asked.limit < 10_000 && (
              <button type="button" onClick={() => onMore(part.sql)} className="text-accent underline-offset-2 hover:underline">
                Read {countText(run.asked.limit < 2000 ? 2000 : 10_000, "row")}
              </button>
            )}
          </span>
        )}
        <span className="tabular-nums">{timeText(part.ms)}</span>
        {run.stopped && <span className="text-ask">You stopped it</span>}
        <SumLine result={result} marked={marked} />
        <span className="ml-auto flex items-center gap-1">
          <IconButton icon="search" label={`Search in these rows (${keyName("⌘F", "Ctrl+F")})`} className="size-7!" disabled={read.rows.length === 0} onClick={() => setFinding(!finding)} />
          <ColumnsButton of={columns} />
          {exporting ? (
            <>
              <span className="text-quiet">Writing the file…</span>
              <Button className={SMALL} onClick={() => ((stopped.current = true), desk.client.request("db.stopExport", { exportId: exporting }).catch((err: unknown) => say(plainError(err), "bad")))}>
                Stop
              </Button>
            </>
          ) : (
          <Menu label="Copy or save all rows" className="w-auto! gap-1 px-2 text-xs" items={[...(Object.keys(COPY_AS) as CopyAs[]).map((as) => ({ id: `c${as}`, text: `Copy the ${countText(result.rows.length, "row")}: ${COPY_AS[as]}`, onPick: () => copyAll(as) })), ...(["csv", "json", "sql"] as const).map((as) => ({ id: `s${as}`, text: `Save everything as a file: ${as === "sql" ? "INSERT" : as.toUpperCase()}`, onPick: () => void save(as) }))]}>
            Export
          </Menu>
          )}
        </span>
      </footer>
    </>
  );
}

/** The mistakes of a run, by their place in the whole text. */
export function useMistakes(run: RunState | undefined): { at: number; message: string }[] {
  const [none] = useState<{ at: number; message: string }[]>([]);
  const all = useMemo(() => (run?.phase === "ended" ? run.parts.flatMap((p) => (p.kind === "error" && p.at !== null ? [{ at: run.asked.at + p.at, message: p.message }] : [])) : []), [run]);
  return all.length === 0 ? none : all;
}
