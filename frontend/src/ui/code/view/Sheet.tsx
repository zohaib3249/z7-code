import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { atPlace, columnName, columnWidths, fitWidth, ONE_LINE, rowHeights, type SheetData, startsOf } from "../../../logic/viewer.ts";
import { Blank, Button, IconButton } from "../../bits.tsx";
import { Bar, Problem, useBytes, type Source } from "./parts.tsx";

const ROW = 25;
const NUMBERS = 52;
/** The user wants each row in one line. */
const CUT = "z7:sheet-one-line";

/** A spreadsheet or CSV. Only what is in sight is drawn. */
export default function Sheet({ source }: { source: Source }) {
  const { bytes, error } = useBytes(source, source.text === undefined);
  const [read, setRead] = useState<{ sheets?: SheetData[]; error?: string } | null>(null);
  const [at, setAt] = useState(0);
  const { text } = source;
  useEffect(() => {
    if (text === undefined && !bytes) return;
    const worker = new Worker(new URL("../../../logic/sheet.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ sheets?: SheetData[]; error?: string }>) => (setRead(e.data), worker.terminate());
    worker.onerror = () => setRead({ error: "This table can't be read here." });
    worker.postMessage(text === undefined ? { bytes } : { text });
    return () => worker.terminate();
  }, [bytes, text]);
  const wrong = error ?? read?.error;
  if (wrong) return <Problem href={source.href} name={source.name}>{wrong}</Problem>;
  if (!read?.sheets) return <Blank title="Loading…" />;
  const sheet = read.sheets[at] ?? read.sheets[0];
  if (!sheet) return <Blank title="There is nothing in this file" />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Cells key={sheet.name} sheet={sheet} />
      {read.sheets.length > 1 && (
        <div role="tablist" aria-label="Sheets" className="flex h-9 shrink-0 items-stretch overflow-x-auto border-t border-line bg-canvas text-sm">
          {read.sheets.map((s, i) => (
            <button key={s.name} type="button" role="tab" aria-selected={s === sheet} onClick={() => setAt(i)} className={`shrink-0 border-r border-line px-3 ${s === sheet ? "bg-page" : "text-quiet hover:text-ink"}`}>
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Cells({ sheet: { rows, formulas, cut } }: { sheet: SheetData }) {
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ top: 0, left: 0, height: 600, width: 900 });
  const [mark, setMark] = useState({ r: 0, c: 0 });
  const [find, setFind] = useState("");
  const [widths, setWidths] = useState(() => {
    const w = columnWidths(rows);
    return w.length > 0 ? w : [64];
  });
  /** Those the rows are measured with: not again at every step while an edge is moved. */
  const [settled, setSettled] = useState(widths);
  const lefts = useMemo(() => startsOf(widths), [widths]);
  const [wraps, setWraps] = useState(() => localStorage.getItem(CUT) !== "yes");
  const heights = useMemo(() => (wraps ? rowHeights(rows, settled) : rows.map(() => ONE_LINE)), [rows, settled, wraps]);
  const tops = useMemo(() => startsOf(heights), [heights]);
  /** This cell shows all it has, over the others. */
  const [open, setOpen] = useState<{ r: number; c: number } | null>(null);
  const setWidth = (c: number, width: number, done: boolean) => {
    const next = widths.with(c, Math.round(Math.max(40, Math.min(1600, width))));
    setWidths(next);
    if (done) setSettled(next);
  };
  const pull = useRef<{ c: number; x: number; width: number } | null>(null);
  const onPull = (e: PointerEvent, done: boolean) => {
    const p = pull.current;
    if (!p) return;
    if (done) pull.current = null;
    setWidth(p.c, p.width + e.clientX - p.x, done);
  };
  const look = () => {
    const el = box.current;
    if (el) setSeen({ top: el.scrollTop, left: el.scrollLeft, height: el.clientHeight, width: el.clientWidth });
  };
  useEffect(() => {
    const watcher = new ResizeObserver(look);
    watcher.observe(box.current!);
    return () => watcher.disconnect();
  }, []);
  const go = (r: number, c: number) => {
    const next = { r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(widths.length - 1, c)) };
    setMark(next);
    setOpen(null);
    const el = box.current!;
    const [y, x] = [tops[next.r] ?? 0, lefts[next.c]!];
    const bottom = y + (heights[next.r] ?? ROW) + ROW;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = Math.min(y, bottom - el.clientHeight);
    if (x < el.scrollLeft) el.scrollLeft = x;
    else if (x + widths[next.c]! + NUMBERS > el.scrollLeft + el.clientWidth) el.scrollLeft = x + widths[next.c]! + NUMBERS - el.clientWidth;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const page = Math.max(1, Math.floor(seen.height / ROW) - 2);
    const step = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1], Tab: [0, e.shiftKey ? -1 : 1], Enter: [1, 0], PageDown: [page, 0], PageUp: [-page, 0] }[e.key];
    if (e.key === "Escape" && open) setOpen(null);
    else if (e.key === " " || e.key === "F2") setOpen(open ? null : mark);
    else if (e.key === "Home") go(e.metaKey || e.ctrlKey ? 0 : mark.r, 0);
    else if (e.key === "End") go(e.metaKey || e.ctrlKey ? rows.length - 1 : mark.r, widths.length - 1);
    else if ((e.metaKey || e.ctrlKey) && e.key === "c" && getSelection()?.isCollapsed !== false) void navigator.clipboard.writeText(rows[mark.r]?.[mark.c] ?? "");
    else if (step && !e.metaKey && !e.ctrlKey && !e.altKey) go(mark.r + step[0]!, mark.c + step[1]!);
    else return;
    e.preventDefault();
  };
  const [missed, setMissed] = useState(false);
  /** The next cell with these words, around the end. */
  const next = (way: 1 | -1) => {
    const words = find.toLowerCase();
    if (words === "") return;
    const across = widths.length;
    const all = rows.length * across;
    const from = mark.r * across + mark.c;
    for (let i = 1; i <= all; i++) {
      const n = (((from + way * i) % all) + all) % all;
      if (rows[Math.floor(n / across)]?.[n % across]?.toLowerCase().includes(words)) return setMissed(false), go(Math.floor(n / across), n % across);
    }
    setMissed(true);
  };
  const [top, bottom] = [Math.max(0, atPlace(tops, seen.top) - 8), Math.min(rows.length, atPlace(tops, seen.top + seen.height) + 9)];
  const first = Math.max(0, lefts.findIndex((x) => x > seen.left) - 1);
  const past = lefts.findIndex((x) => x > seen.left + seen.width);
  const last = past < 0 ? widths.length : Math.min(widths.length, past);
  const columns = Array.from({ length: Math.max(0, last - first) }, (_, i) => first + i);
  const formula = formulas[`${mark.r}:${mark.c}`];
  const total = lefts.at(-1)!;
  const cell = "absolute inset-y-0 border-r border-b border-line px-2";
  const text = wraps ? "overflow-y-auto py-0.5 leading-[20px] whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate leading-[24px] whitespace-pre";
  return (
    <>
      <Bar>
        <span className="w-14 shrink-0 text-center font-mono text-xs">{`${columnName(mark.c)}${mark.r + 1}`}</span>
        {/* Always one line: another height would move the table under the pointer. A double-click shows all of a cell. */}
        <p className="min-w-32 flex-1 truncate text-ink select-text">
          {rows[mark.r]?.[mark.c]}
          {formula !== undefined && <span className="ml-2 font-mono text-xs text-quiet">={formula}</span>}
        </p>
        <input aria-label="Find in this table" placeholder="Find" value={find} onChange={(e) => (setFind(e.target.value), setMissed(false))} onKeyDown={(e) => e.key === "Enter" && next(e.shiftKey ? -1 : 1)} className="h-7 w-32 rounded-md bg-raised px-2 text-ink outline-none placeholder:text-quiet" />
        {missed && <span role="status">Not found</span>}
        <IconButton icon="down" label="Next one" className="size-7!" onClick={() => next(1)} />
        <Button look="quiet" aria-pressed={wraps} title={wraps ? "Show each row in one line" : "Show all text of every cell"} className={`min-h-7! px-2! text-xs! ${wraps ? "bg-picked! text-ink!" : ""}`} onClick={() => (localStorage.setItem(CUT, wraps ? "yes" : "no"), setWraps(!wraps))}>
          Wrap text
        </Button>
        <span className="px-1 text-xs tabular-nums">{rows.length.toLocaleString("en")} rows{cut > 0 && `, ${cut.toLocaleString("en")} more are not shown`}</span>
      </Bar>
      <div ref={box} role="grid" aria-label="Table" aria-rowcount={rows.length} tabIndex={0} onScroll={look} onKeyDown={onKeyDown} className="relative min-h-0 flex-1 overflow-auto text-sm outline-none">
        <div style={{ width: total + NUMBERS, height: tops.at(-1)! + ROW }} className="relative">
          <div style={{ height: ROW }} className="sticky top-0 z-20 bg-canvas text-xs text-quiet">
            {columns.map((c) => (
              <div key={c} style={{ left: lefts[c]! + NUMBERS, width: widths[c] }} className={`${cell} text-center leading-[24px] ${c === mark.c ? "text-ink" : ""}`}>
                {columnName(c)}
                <span
                  role="separator"
                  aria-orientation="vertical"
                  title="Drag to make it wider. Double-click to fit it to its text"
                  onPointerDown={(e) => (e.preventDefault(), e.currentTarget.setPointerCapture(e.pointerId), (pull.current = { c, x: e.clientX, width: widths[c]! }))}
                  onPointerMove={(e) => onPull(e, false)}
                  onPointerUp={(e) => onPull(e, true)}
                  onPointerCancel={(e) => onPull(e, true)}
                  onDoubleClick={() => setWidth(c, fitWidth(rows, c), true)}
                  className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none hover:bg-accent pointer-coarse:-right-2.5 pointer-coarse:w-5"
                />
              </div>
            ))}
            <div style={{ width: NUMBERS }} className="sticky left-0 z-10 h-full border-r border-b border-line bg-canvas" />
          </div>
          {Array.from({ length: Math.max(0, bottom - top) }, (_, i) => top + i).map((r) => (
            <div key={r} role="row" aria-rowindex={r + 1} style={{ top: tops[r]! + ROW, height: heights[r], width: total + NUMBERS }} className="absolute">
              {columns.map((c) => {
                const value = rows[r]![c] ?? "";
                const isNumber = /^[-+(]?[\p{Sc}]?\s?[\d.,]+\)?\s?[%\p{Sc}]?$/u.test(value);
                return (
                  <div key={c} role="gridcell" aria-selected={r === mark.r && c === mark.c} title={!wraps && value.length > 30 ? value : undefined} onPointerDown={() => (setMark({ r, c }), setOpen(null))} onDoubleClick={() => setOpen({ r, c })} style={{ left: lefts[c]! + NUMBERS, width: widths[c] }} className={`${cell} ${text} ${isNumber ? "text-right tabular-nums" : ""} ${r === mark.r && c === mark.c ? "outline-2 -outline-offset-2 outline-accent" : ""}`}>
                    {value}
                  </div>
                );
              })}
              <div style={{ width: NUMBERS }} className={`sticky left-0 z-10 h-full border-r border-b border-line bg-canvas pr-2 text-right text-xs leading-[24px] tabular-nums ${r === mark.r ? "text-ink" : "text-quiet"}`}>
                {r + 1}
              </div>
            </div>
          ))}
          {open && rows[open.r] && (
            <div
              role="group"
              aria-label={`All of ${columnName(open.c)}${open.r + 1}`}
              style={{ top: tops[open.r]! + ROW, left: lefts[open.c]! + NUMBERS, minWidth: widths[open.c], maxWidth: Math.max(widths[open.c]!, Math.min(640, seen.width - NUMBERS - 24)) }}
              className="absolute z-10 max-h-96 w-max overflow-auto rounded-sm bg-card px-2 py-0.5 leading-[20px] whitespace-pre-wrap shadow-float outline-2 outline-accent select-text [overflow-wrap:anywhere]"
            >
              {rows[open.r]![open.c] || <span className="text-quiet">This cell is empty.</span>}
              {formulas[`${open.r}:${open.c}`] !== undefined && <p className="mt-1 border-t border-line pt-1 font-mono text-xs text-quiet">={formulas[`${open.r}:${open.c}`]}</p>}
            </div>
          )}
        </div>
        {rows.length === 0 && <p className="absolute inset-x-0 top-10 text-center text-quiet">This sheet is empty.</p>}
      </div>
    </>
  );
}
