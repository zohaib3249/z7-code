import { useEffect, useState, type ReactNode } from "react";
import type { DbCell, DbRows } from "../../../../shared/database.ts";
import { bytesText, cellLine, countText, isWhole, readable } from "../../logic/database/grid.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, ErrorText, IconButton } from "../bits.tsx";
import { SMALL, useBench } from "./desk.tsx";

/** One value, whole. JSON is laid out. `whole` gets a long one; `onSet` = it can be changed here. */
export function CellValue({ name, type, cell, whole, onSet }: { name: string; type: string; cell: DbCell; whole?: () => Promise<string | null>; onSet?: (value: string | null) => void }) {
  const { say } = useBench();
  const [got, setGot] = useState<{ value: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [written, setWritten] = useState<string | null>(null);
  const [asIs, setAsIs] = useState(false);
  const cut = !isWhole(cell);
  useEffect(() => {
    if (!cut || !whole) return;
    let gone = false;
    whole().then(
      (value) => gone || setGot({ value }),
      (err: unknown) => gone || setError(plainError(err)),
    );
    return () => void (gone = true);
  }, []);
  const value = isWhole(cell) ? cell : got ? got.value : null;
  const known = !cut || got !== null;
  const text = known ? value : "cut" in cell ? cell.cut : null;
  const pretty = text === null ? null : readable(text);
  const shown = pretty !== null && !asIs ? pretty : (text ?? "");
  return (
    <section aria-label={`Value of ${name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-line pr-1 pl-3 text-sm">
        <span className="min-w-0 truncate font-mono text-xs font-medium">{name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-quiet">{type}</span>
        {text !== null && <IconButton icon="artifact" label="Copy the value" className="size-7!" onClick={() => void navigator.clipboard.writeText(text).then(() => say(known ? "Copied" : "Copied, but only its beginning"))} />}
      </header>
      <ErrorText>{error}</ErrorText>
      {written === null ? (
        // Its text can be marked and scrolled with the keyboard.
        <pre tabIndex={0} aria-label="The value" className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {known && value === null ? <span className="text-quiet italic">NULL</span> : text === "" ? <span className="text-quiet">Empty text</span> : text === null ? (!isWhole(cell) && "bytes" in cell ? <span className="text-quiet">{bytesText(cell.bytes)} that are no text</span> : <span className="text-quiet">Loading…</span>) : shown}
        </pre>
      ) : (
        <textarea aria-label={`New value of ${name}`} autoFocus value={written} spellCheck={false} onChange={(e) => setWritten(e.target.value)} className="min-h-0 flex-1 resize-none bg-page p-3 font-mono text-xs leading-[1.6] outline-none" />
      )}
      <footer className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-line px-3 py-1 text-xs text-quiet">
        {written === null ? (
          <>
            <span className="flex-1">{text !== null && text !== "" && (known ? countText(text.length, "letter") : whole && !error ? "Loading the rest…" : `Only the beginning${!isWhole(cell) && "length" in cell ? ` of ${countText(cell.length, "letter")}` : ""}`)}</span>
            {pretty !== null && (
              <button type="button" onClick={() => setAsIs(!asIs)} className="hover:text-ink">
                {asIs ? "Lay it out" : "As it is"}
              </button>
            )}
            {onSet && known && (
              <Button className={SMALL} onClick={() => setWritten(value ?? "")}>
                Change it
              </Button>
            )}
          </>
        ) : (
          <>
            <Button look="quiet" className={SMALL} onClick={() => (onSet?.(null), setWritten(null))}>
              Set to NULL
            </Button>
            <span className="flex-1" />
            <Button className={SMALL} onClick={() => setWritten(null)}>
              Cancel
            </Button>
            <Button look="main" className={SMALL} onClick={() => (onSet?.(written), setWritten(null))}>
              Take it over
            </Button>
          </>
        )}
      </footer>
    </section>
  );
}

export type Beside = "value" | "row";
/** Beside the grid: the value of the marked cell, or its whole row with a line for each column. */
export function BesideGrid({ view, wide, row, rows, from = 0, onRow, onView, onClose, children }: { view: Beside; wide: boolean; row: number; rows: number; /** The number of the first row, from 0. */ from?: number; onRow: (row: number) => void; onView: (view: Beside) => void; onClose: () => void; children: ReactNode }) {
  return (
    <div onKeyDown={(e) => e.key === "Escape" && !(e.target as Element).closest("textarea") && (e.stopPropagation(), onClose())} className={wide ? "flex w-[38%] max-w-xl min-w-64 flex-col border-l border-line" : "absolute inset-0 z-30 flex flex-col bg-page"}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line bg-canvas pr-1 pl-2">
        <div className="segments">
          {(["value", "row"] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => onView(v)} className="min-h-[24px]! text-xs! pointer-coarse:min-h-[34px]!">
              {v === "value" ? "Value" : "Row"}
            </button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate px-1 text-xs text-quiet tabular-nums">Row {new Intl.NumberFormat("en-US").format(from + row + 1)}</span>
        <IconButton icon="up" label="The row before" className="size-7!" disabled={row === 0} onClick={() => onRow(row - 1)} />
        <IconButton icon="arrowDown" label="The next row" className="size-7!" disabled={row >= rows - 1} onClick={() => onRow(row + 1)} />
        <IconButton icon="close" label="Close this side" className="size-7!" onClick={onClose} />
      </div>
      {children}
    </div>
  );
}

export function RowValues({ columns, cells, on, onPick }: { columns: DbRows["columns"]; cells: readonly DbCell[]; /** The marked one. */ on: number; onPick: (col: number) => void }) {
  return (
    <ul aria-label="Values of this row" className="min-h-0 flex-1 overflow-y-auto">
      {columns.map((c, i) => {
        const cell = cells[i] ?? null;
        return (
          <li key={i}>
            <button type="button" title="Show the whole value" onClick={() => onPick(i)} className={`flex w-full flex-col gap-0.5 border-b border-line/70 px-3 py-1.5 text-left ${i === on ? "bg-picked" : "hover:bg-hover"}`}>
              <span className="flex w-full items-baseline gap-2 font-mono text-[11px] text-quiet">
                <span className="truncate">{c.name}</span>
                <span className="ml-auto shrink-0 opacity-80">{c.type}</span>
              </span>
              <span className="line-clamp-3 w-full font-mono text-xs [overflow-wrap:anywhere]">{cell === null ? <span className="text-quiet italic">NULL</span> : cell === "" ? <span className="text-quiet">Empty text</span> : cellLine(cell)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
