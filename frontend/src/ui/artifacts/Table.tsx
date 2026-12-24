import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ArtifactSpot } from "../../../../shared/protocol.ts";
import { numberIn, readCsv, type Sort, tableRows } from "../../logic/artifacts.ts";
import { Icon } from "../icons.tsx";

const ROW = 34;
const SPARE = 12;
const MOST_COLUMNS = 200;

/** Rows of a CSV. Only what is on the screen exists, so a big one stays quick. */
export function Table({ text, marking, onSpot }: { text: string; marking: boolean; onSpot: (spot: ArtifactSpot) => void }) {
  const slow = useDeferredValue(text);
  const { names, rows, widths, numbers } = useMemo(() => {
    const [first = [], ...rest] = readCsv(slow);
    const count = Math.min(MOST_COLUMNS, Math.max(first.length, ...rest.slice(0, 200).map((r) => r.length)));
    const columns = Array.from({ length: count }, (_, i) => i);
    const some = rest.slice(0, 200);
    return {
      names: columns.map((i) => first[i]?.trim() || `Column ${i + 1}`),
      rows: rest,
      widths: columns.map((i) => Math.min(36, Math.max(7, (first[i]?.length ?? 0) + 4, ...some.map((r) => (r[i]?.length ?? 0) + 1)))),
      numbers: columns.map((i) => some.length > 0 && some.every((r) => (r[i] ?? "").trim() === "" || numberIn(r[i]!) !== null)),
    };
  }, [slow]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort | null>(null);
  const words = useDeferredValue(search);
  const shown = useMemo(() => tableRows(rows, words, sort), [rows, words, sort]);
  const area = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ top: 0, height: 700 });
  useLayoutEffect(() => {
    const el = area.current!;
    const look = () => setSeen({ top: el.scrollTop, height: el.clientHeight });
    const watcher = new ResizeObserver(look);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  useEffect(() => void area.current?.scrollTo({ top: 0 }), [words, sort]);
  const from = Math.max(0, Math.min(shown.length, Math.floor(seen.top / ROW)) - SPARE);
  const to = Math.min(shown.length, Math.ceil((seen.top + seen.height) / ROW) + SPARE);
  const grid = { gridTemplateColumns: widths.map((w) => `minmax(${w}ch, 1fr)`).join(" ") };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3.5 py-2">
        <label className="flex min-w-40 flex-1 items-center gap-2 rounded-md border border-line bg-card px-2.5 text-quiet focus-within:border-edge">
          <Icon name="search" size={14} />
          <input aria-label="Search in the table" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search in the table" className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-quiet" />
        </label>
        <p aria-live="polite" className="text-sm text-quiet">
          {shown.length === rows.length ? `${rows.length.toLocaleString("en")} ${rows.length === 1 ? "row" : "rows"}` : `${shown.length.toLocaleString("en")} of ${rows.length.toLocaleString("en")} rows`}
        </p>
      </div>
      <div ref={area} onScroll={(e) => setSeen({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })} className="min-h-0 flex-1 overflow-auto">
        <div role="table" aria-rowcount={shown.length + 1} className="min-w-max text-sm">
          <div role="row" className="sticky top-0 z-10 grid border-b border-line bg-raised" style={grid}>
            {names.map((name, i) => {
              const on = sort?.column === i;
              return (
                <div key={i} role="columnheader" aria-sort={on ? (sort.down ? "descending" : "ascending") : "none"}>
                  <button type="button" title={`Sort by ${name}`} onClick={() => setSort(on ? (sort.down ? null : { column: i, down: true }) : { column: i, down: false })} className={`flex h-9 w-full min-w-0 items-center gap-1 px-3 font-medium hover:bg-hover ${numbers[i] ? "justify-end" : ""}`}>
                    <span className="truncate">{name}</span>
                    {on && <Icon name={sort.down ? "down" : "up"} size={12} className="shrink-0 text-accent" />}
                  </button>
                </div>
              );
            })}
          </div>
          <div style={{ height: from * ROW }} />
          {shown.slice(from, to).map((r) => {
            const row = rows[r]!;
            return (
              <div key={r} role="row" className={`grid h-[34px] border-b border-line/60 ${marking ? "cursor-crosshair hover:bg-picked" : "hover:bg-hover"}`} style={grid} onClick={() => marking && onSpot({ what: `row ${r + 1}`, text: names.map((n, i) => `${n}: ${row[i] ?? ""}`).join("\n").slice(0, 3000) })}>
                {names.map((_, i) => (
                  <div key={i} role="cell" title={(row[i]?.length ?? 0) > 34 ? row[i] : undefined} className={`self-center truncate px-3 ${numbers[i] ? "text-right tabular-nums" : ""}`}>
                    {row[i]}
                  </div>
                ))}
              </div>
            );
          })}
          <div style={{ height: (shown.length - to) * ROW }} />
        </div>
        {rows.length > 0 && shown.length === 0 && <p className="p-6 text-center text-quiet">No row has all of these words.</p>}
        {rows.length === 0 && <p className="p-6 text-center text-quiet">This table has no rows yet.</p>}
      </div>
    </div>
  );
}
