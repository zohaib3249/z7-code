import { useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { DbCell, DbKind, DbRows } from "../../../../shared/database.ts";
import { alsoMark, boxesOf, boxOf, cellLine, copied, COPY_AS, countText, crossOf, hits, isMarked, moved, seen, sumsOf, widthsOf, type Box, type CopyAs, type Marked, type Spot } from "../../logic/database/grid.ts";
import { IconButton, Popover, type MenuItem } from "../bits.tsx";
import { Icon } from "../icons.tsx";
import { COARSE, keyName, MAC, useBench, useSeen } from "./desk.tsx";

const ROW = COARSE ? 36 : 25;
const HEAD = 30;
const NUMBERS = 48;

export interface GridEdits {
  /** Null = this cell can't be changed; why is said by `why`. */
  start: (at: Spot) => Promise<string | null | undefined>;
  set: (at: Spot, value: string | null) => void;
  remove: (rows: number[]) => void;
  mark: (row: number) => "new" | "deleted" | undefined;
  isChanged: (at: Spot) => boolean;
  /** What somebody else wrote there meanwhile, in words. */
  other: (at: Spot) => string | undefined;
}

interface Props {
  result: Pick<DbRows, "columns" | "rows">;
  /** For a copy as INSERT. */
  table: string;
  kind: DbKind;
  label: string;
  /** The number of the first row, from 0. */
  from?: number;
  marked: Marked | null;
  onMarked: (m: Marked | null) => void;
  /** By the place of the column. `more` = after what it is sorted by already. */
  sort?: { of: (col: number) => "up" | "down" | undefined; to: (col: number, way: "up" | "down" | null, more: boolean) => void };
  /** So many at the left stay in sight. */
  pinned?: number;
  onMove?: (from: number, to: number) => void;
  /** What can be done with a column. */
  columnItems?: (col: number) => MenuItem[];
  /** The line to search in what is here. */
  finding: boolean;
  onFinding: (on: boolean) => void;
  edits?: GridEdits;
  onOpen: () => void;
  /** More to do with a cell. */
  items?: (at: Spot) => MenuItem[];
}

/** Rows and columns. Only what is seen is drawn, so many thousands stay fast. */
export function Grid({ result, table, kind, label, from = 0, marked, onMarked, sort, pinned: wanted = 0, onMove, columnItems, finding, onFinding, edits, onOpen, items }: Props) {
  const { say } = useBench();
  const { columns, rows } = result;
  const id = useId();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const names = `${rows.length > 0}\n${columns.map((c) => c.name).join("\n")}`; // an empty table that gets rows is measured again
  const room = !sort ? 0 : COARSE ? 40 : 16; // for the arrow
  const [widths, setWidths] = useState(() => widthsOf(result, room));
  const shape = useRef(names);
  useLayoutEffect(() => {
    if (shape.current === names) return;
    shape.current = names;
    setWidths(widthsOf(result, room));
  }, [names, result]);
  const ends = useMemo(() => {
    let x = 0;
    return columns.map((_, i) => (x += widths[i] ?? 120));
  }, [columns, widths]);
  const total = ends.at(-1) ?? 0;
  const at = useSeen(box, ROW, HEAD);
  const pinnedAll = wanted > 0 ? (ends[wanted - 1] ?? 0) : 0;
  // Where they would leave no room for the rest, they go along.
  const pinned = pinnedAll > (at.width - NUMBERS) * 0.7 ? 0 : wanted;
  const held = pinned > 0 ? pinnedAll : 0;
  const [firstCol, lastCol] = seen(ends, at.left - 200, at.left + at.width + 200);
  const [writing, setWriting] = useState<{ at: Spot; text: string; /** It was NULL: left empty, it stays so. */ none: boolean } | null>(null);
  const open = useRef(false);
  const [menu, setMenu] = useState<{ x: number; y: number; at: Spot } | null>(null);
  const boxes = useMemo(() => (marked ? boxesOf(marked) : []), [marked]);
  const [find, setFind] = useState("");
  const looked = useDeferredValue(finding ? find : "");
  const found = useMemo(() => hits(result, looked), [result, looked]);
  const isHit = useMemo(() => new Set(found.map((s) => `${s.row}:${s.col}`)), [found]);
  const [moving, setMoving] = useState<{ from: number; to: number } | null>(null);
  /** What the marking began with. */
  const began = useRef<"cell" | "row" | "column" | null>(null);
  const first = Math.max(pinned, firstCol);
  const colsShown = Array.from({ length: Math.max(0, lastCol - first + 1) }, (_, i) => first + i);
  const colsHeld = Array.from({ length: pinned }, (_, i) => i);
  const rowsShown = Array.from({ length: Math.max(0, Math.min(rows.length - 1, at.last) - at.first + 1) }, (_, i) => at.first + i);

  const show = useCallback(
    ({ row, col }: Spot) => {
      if (!box) return;
      const [left, right] = [(ends[col] ?? 0) - (widths[col] ?? 0), ends[col] ?? 0];
      const [top, bottom] = [row * ROW, (row + 1) * ROW + HEAD];
      if (top < box.scrollTop) box.scrollTop = top;
      else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
      if (col < pinned) return;
      if (left - held < box.scrollLeft) box.scrollLeft = left - held;
      else if (right + NUMBERS > box.scrollLeft + box.clientWidth) box.scrollLeft = Math.min(left - held, right + NUMBERS - box.clientWidth);
    },
    [box, ends, widths, pinned, held],
  );
  const spotOf = (target: EventTarget | null): { row: number; col: number } | null => {
    const el = (target as Element | null)?.closest?.("[data-at]");
    if (!el) return null;
    const [row, col] = (el as HTMLElement).dataset.at!.split(":").map(Number);
    return { row: row!, col: col! };
  };
  const also = (e: PointerEvent) => e.metaKey || (e.ctrlKey && !MAC);
  // A whole column or row: the cell with the frame is the one in sight, so the keys go on from there.
  const press = (e: PointerEvent) => {
    if (e.button !== 0 || (e.ctrlKey && MAC) || (e.target as Element).closest("input, button, [data-grip]")) return;
    const spot = spotOf(e.target);
    if (!spot || rows.length === 0) return;
    const [bottom, last] = [rows.length - 1, columns.length - 1];
    const what = spot.row >= 0 && spot.col >= 0 ? "cell" : spot.row >= 0 ? "row" : "column";
    const [from, to] = what === "cell" ? [spot, spot] : what === "row" ? [{ row: spot.row, col: last }, { row: spot.row, col: 0 }] : [{ row: bottom, col: Math.max(0, spot.col < 0 ? last : spot.col) }, { row: 0, col: Math.max(0, spot.col) }];
    began.current = what;
    if (e.shiftKey && marked) return onMarked({ ...marked, from: { row: what === "column" ? bottom : marked.from.row, col: what === "row" ? last : marked.from.col }, to });
    if (also(e) && marked) {
      const next = alsoMark(marked, from, to);
      if (next.to.row !== to.row || next.to.col !== to.col) began.current = null;
      return onMarked(next);
    }
    // One that is marked already is taken along.
    if (what === "column" && spot.col >= 0 && onMove && e.pointerType === "mouse" && marked && !marked.more && boxes[0]!.top === 0 && boxes[0]!.bottom === bottom && boxes[0]!.left === spot.col && boxes[0]!.right === spot.col) return setMoving({ from: spot.col, to: spot.col });
    onMarked({ from, to });
  };
  const drag = (e: PointerEvent) => {
    if (e.buttons !== 1 || !marked || writing || e.pointerType === "touch") return;
    const spot = spotOf(e.target);
    if (!spot) return;
    if (moving) return spot.col >= 0 && spot.col !== moving.to ? setMoving({ ...moving, to: spot.col }) : undefined;
    if (began.current === null || (began.current !== "column" && spot.row < 0)) return;
    const to = began.current === "column" ? { row: 0, col: Math.max(0, spot.col) } : began.current === "row" ? { row: spot.row, col: 0 } : { row: spot.row, col: Math.max(0, spot.col) };
    if (to.row !== marked.to.row || to.col !== marked.to.col) onMarked({ ...marked, to });
  };
  useEffect(() => {
    if (!moving) return;
    const drop = () => {
      setMoving(null);
      if (moving.to === moving.from) return;
      onMove?.(moving.from, moving.to);
      onMarked({ from: { row: rows.length - 1, col: moving.to }, to: { row: 0, col: moving.to } });
    };
    window.addEventListener("pointerup", drop);
    return () => window.removeEventListener("pointerup", drop);
  }, [moving]);

  const copy = (as: CopyAs, part: readonly Box[] = boxes) => {
    if (part.length === 0) return;
    const { text, cut } = copied(result, part, as, { kind, table });
    navigator.clipboard.writeText(text).then(
      () => say(cut ? "Copied. Very long values are in it only in part." : "Copied"),
      () => say("The browser did not allow copying. Click into the page and try again.", "bad"),
    );
  };
  const start = async (spot: Spot, typed?: string) => {
    if (!edits) return onOpen();
    const now = await edits.start(spot);
    if (now === undefined) return;
    onMarked({ from: spot, to: spot });
    open.current = true;
    setWriting({ at: spot, text: typed ?? now ?? "", none: now === null });
  };
  const end = (keep: boolean, go?: "ArrowDown" | "ArrowRight" | "ArrowLeft") => {
    // Taking the field away is a blur too: what was ended is not ended again.
    if (!writing || !open.current) return;
    open.current = false;
    if (keep && edits && !(writing.none && writing.text === "")) edits.set(writing.at, writing.text);
    setWriting(null);
    if (!go && keep) return;
    box?.focus({ preventScroll: true });
    if (go && marked) move(go);
  };
  const move = (key: string, far = false, hold = false) => {
    const next = moved(marked ?? { from: { row: -1, col: 0 }, to: { row: key === "ArrowDown" ? -1 : 0, col: 0 } }, key, { far, hold, rows: rows.length, cols: columns.length, page: Math.max(1, Math.floor((at.height - HEAD) / ROW) - 1) });
    if (!next) return false;
    onMarked(next);
    show(next.to);
    return true;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (writing || rows.length === 0 || e.target !== e.currentTarget) return;
    const far = e.metaKey || e.ctrlKey;
    if (move(e.key, far, e.shiftKey)) return e.preventDefault();
    const letter = e.key.toLowerCase();
    if (far && letter === "a") onMarked({ from: { row: rows.length - 1, col: columns.length - 1 }, to: { row: 0, col: 0 } });
    else if (far && letter === "c") copy(e.shiftKey ? "head" : "tab");
    else if (far && letter === "f") onFinding(true);
    else if (!marked) return;
    else if (e.key === "Escape") onMarked(null);
    else if (e.key === "Tab" && !e.shiftKey && edits && marked.to.col < columns.length - 1) move("ArrowRight");
    else if (e.key === "Enter" || e.key === "F2") void start(marked.to);
    else if (e.key === " " && e.shiftKey) onMarked({ from: { row: boxes.at(-1)!.bottom, col: columns.length - 1 }, to: { row: boxes.at(-1)!.top, col: 0 } });
    else if (e.key === " " && e.ctrlKey) onMarked({ from: { row: rows.length - 1, col: boxes.at(-1)!.right }, to: { row: 0, col: boxes.at(-1)!.left } });
    else if (e.key === " ") onOpen();
    else if (edits && far && e.key === "Backspace") edits.remove(crossOf(boxes).rows);
    else if (edits && !far && !e.altKey && e.key.length === 1) void start(marked.to, e.key);
    else return;
    e.preventDefault();
  };
  const menuItems = (spot: Spot): MenuItem[] => {
    const copies = (part: readonly Box[]) => (Object.keys(COPY_AS) as CopyAs[]).map((as) => ({ text: as === "tab" ? `Copy (${keyName("⌘C", "Ctrl+C")})` : as === "head" ? `Copy with column names (${keyName("⇧⌘C", "Ctrl+Shift+C")})` : as === "in" ? `Copy as a list for IN (…)` : `Copy as ${COPY_AS[as]}`, onPick: () => copy(as, part) }));
    if (spot.row < 0) {
      const column = columns[spot.col]!;
      return [
        ...(sort ? [{ text: "Sort upwards", onPick: () => sort.to(spot.col, "up", false) }, { text: "Sort downwards", onPick: () => sort.to(spot.col, "down", false) }, ...(sort.of(spot.col) ? [{ text: "Don’t sort by it", onPick: () => sort.to(spot.col, null, true) }] : [])] : []),
        ...(columnItems?.(spot.col) ?? []),
        { text: "Make it as wide as its values", onPick: () => fit(spot.col) },
        { text: "Copy the name", onPick: () => void navigator.clipboard.writeText(column.name).then(() => say("Copied")) },
        ...(rows.length > 0 ? copies([{ top: 0, bottom: rows.length - 1, left: spot.col, right: spot.col }]).filter((i) => !i.text.startsWith("Copy with")) : []).map((i) => ({ ...i, text: i.text.startsWith("Copy (") ? "Copy its values" : i.text.replace("Copy as", "Copy its values as") })),
      ];
    }
    const part = isMarked(boxes, spot.row, spot.col) ? boxes : [boxOf({ from: spot, to: spot })];
    const those = crossOf(part).rows;
    const spread = those.length;
    return [
      { text: "Open the whole value", onPick: onOpen },
      ...(edits ? [{ text: "Change it", onPick: () => void start(spot) }, { text: "Set to NULL", onPick: () => void (async () => (await edits.start(spot)) !== undefined && edits.set(spot, null))() }] : []),
      ...(items?.(spot) ?? []),
      ...copies(part),
      ...(edits ? [{ text: spread > 1 ? `Delete ${spread} rows` : "Delete this row", tone: "bad" as const, onPick: () => edits.remove(those) }] : []),
    ];
  };

  const fit = (c: number) => setWidths((all) => all.map((w, i) => (i === c ? Math.min(900, widthsOf({ columns: [columns[c]!], rows: rows.map((r) => [r[c]!]) }, room)[0]!) : w)));
  const resize = (e: PointerEvent<HTMLSpanElement>, col: number) => {
    const handle = e.currentTarget;
    const start = e.clientX;
    const was = widths[col] ?? 120;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (m) => setWidths((all) => columns.map((_, i) => (i === col ? Math.max(40, was + m.clientX - start) : (all[i] ?? 120))));
    handle.onpointerup = handle.onpointercancel = () => (handle.onpointermove = handle.onpointerup = handle.onpointercancel = null);
  };
  const focus = marked?.to;
  const go = (by: number) => {
    if (found.length === 0) return;
    const here = marked ? found.findIndex((s) => s.row === marked.to.row && s.col === marked.to.col) : -1;
    // From the cell that is marked on, else from the start.
    const after = here >= 0 ? here + by : marked ? found.findIndex((s) => s.row > marked.to.row || (s.row === marked.to.row && s.col > marked.to.col)) - (by < 0 ? 1 : 0) : 0;
    const to = found[(after + found.length) % found.length]!;
    onMarked({ from: to, to });
    show(to);
  };
  const hit = marked ? found.findIndex((s) => s.row === marked.to.row && s.col === marked.to.col) : -1;

  // Another sorting or page: up again.
  useEffect(() => setWriting(null), [names, from]);

  const header = (c: number) => {
    const column = columns[c]!;
    const sorted = sort?.of(c);
    return (
      <div key={c} role="columnheader" aria-colindex={c + 1} aria-sort={sorted ? (sorted === "down" ? "descending" : "ascending") : undefined} data-at={`-1:${c}`} title={`${column.name}  ${column.type}`} style={{ left: NUMBERS + ends[c]! - (widths[c] ?? 0), width: widths[c] }} className={`group/head absolute inset-y-0 flex items-center border-r border-line pl-2 ${column.numeric ? "flex-row-reverse pr-2 pl-1" : "pr-1"} ${boxes.some((b) => c >= b.left && c <= b.right) ? "bg-hover" : ""} ${moving?.from === c ? "opacity-50" : ""} ${moving && moving.to === c && moving.from !== c ? (moving.to > moving.from ? "shadow-[inset_-2px_0_0_var(--color-accent)]" : "shadow-[inset_2px_0_0_var(--color-accent)]") : ""}`}>
        <span className={`min-w-0 flex-1 truncate font-medium ${column.numeric ? "text-right" : ""}`}>{column.name || "(no name)"}</span>
        {sort && (
          <button type="button" tabIndex={-1} aria-label={`Sort by ${column.name}`} title={`Sort by ${column.name}. With ${keyName("⌘", "Ctrl")}: after what it is sorted by already.`} onClick={(e) => sort.to(c, sorted === undefined ? "up" : sorted === "up" ? "down" : null, e.metaKey || e.ctrlKey || e.altKey)} className={`flex size-5 shrink-0 items-center justify-center rounded-sm hover:bg-hover pointer-coarse:size-8 pointer-coarse:opacity-100 ${sorted ? "text-accent" : "text-quiet opacity-0 group-hover/head:opacity-100"}`}>
            <Icon name={sorted === "down" ? "arrowDown" : "up"} size={11} />
          </button>
        )}
        <span data-grip onPointerDown={(e) => resize(e, c)} onDoubleClick={(e) => (e.stopPropagation(), fit(c))} className="absolute inset-y-0 -right-[4px] z-10 w-[7px] cursor-col-resize touch-none hover:bg-edge" />
      </div>
    );
  };
  const gridcell = (r: number, c: number, state: "new" | "deleted" | undefined) => {
    const cell = rows[r]![c] ?? null;
    const on = focus?.row === r && focus.col === c;
    const inside = isMarked(boxes, r, c);
    const changed = edits?.isChanged({ row: r, col: c });
    const other = edits?.other({ row: r, col: c });
    return (
      <div key={c} id={`${id}-${r}-${c}`} role="gridcell" aria-colindex={c + 1} aria-selected={inside} title={other} data-at={`${r}:${c}`} style={{ left: NUMBERS + ends[c]! - (widths[c] ?? 0), width: widths[c], lineHeight: `${ROW - 1}px` }} className={`absolute inset-y-0 border-r border-line/70 px-2 ${columns[c]!.numeric ? "text-right tabular-nums" : ""} ${state === "deleted" ? "line-through" : ""} ${other ? "shadow-[inset_0_0_0_1.5px_var(--color-ask)]" : ""} ${inside ? "bg-picked" : isHit.has(`${r}:${c}`) ? "bg-ask/25" : changed ? "bg-ask/15" : ""} ${on ? "outline-[1.5px] -outline-offset-[1.5px] outline-accent" : ""}`}>
        {writing?.at.row === r && writing.at.col === c ? (
          <input
            autoFocus
            aria-label={`${columns[c]!.name}, row ${from + r + 1}`}
            value={writing.text}
            spellCheck={false}
            onChange={(e) => setWriting({ ...writing, text: e.target.value })}
            onBlur={() => end(true)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") end(true, "ArrowDown");
              else if (e.key === "Tab") end(true, e.shiftKey ? "ArrowLeft" : "ArrowRight");
              else if (e.key === "Escape") end(false);
              else return;
              e.preventDefault();
            }}
            className="absolute inset-0 z-10 bg-page px-2 outline-2 -outline-offset-2 outline-accent select-text"
          />
        ) : state === "new" && !changed ? (
          <span className="text-quiet italic">default</span>
        ) : (
          <Cell cell={cell} />
        )}
      </div>
    );
  };
  const edge = held > 0 ? "border-r-2 border-edge" : "border-r border-line";

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {finding && (
        <div role="search" className="flex h-9 shrink-0 items-center gap-1 border-b border-line bg-canvas pr-1 pl-3">
          <Icon name="search" size={13} className="shrink-0 text-quiet" />
          <input
            autoFocus
            aria-label="Search in these rows"
            placeholder="Search in the rows that are here"
            value={find}
            spellCheck={false}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") go(e.shiftKey ? -1 : 1);
              else if (e.key === "Escape") (onFinding(false), box?.focus({ preventScroll: true }));
              else return;
              e.preventDefault();
            }}
            className="min-w-0 flex-1 bg-transparent px-1 text-sm outline-none"
          />
          {looked.trim() !== "" && <span role="status" className="shrink-0 px-1 text-xs text-quiet tabular-nums">{found.length === 0 ? "Not found" : `${hit >= 0 ? `${hit + 1} of ` : ""}${countText(found.length, "place")}`}</span>}
          <IconButton icon="up" label="The one before" className="size-7!" disabled={found.length === 0} onClick={() => go(-1)} />
          <IconButton icon="arrowDown" label="The next one" className="size-7!" disabled={found.length === 0} onClick={() => go(1)} />
          <IconButton icon="close" label="Close the search" className="size-7!" onClick={() => (onFinding(false), box?.focus({ preventScroll: true }))} />
        </div>
      )}
      <div
        ref={setBox}
        role="grid"
        aria-label={label}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length}
        aria-multiselectable
        aria-activedescendant={focus && `${id}-${focus.row}-${focus.col}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={press}
        onPointerOver={drag}
        onDoubleClick={(e) => {
          const spot = spotOf(e.target);
          if (spot && spot.row >= 0 && spot.col >= 0) void start(spot);
        }}
        onContextMenu={(e) => {
          // With the keyboard it is about the cell with the frame.
          const byKey = e.target === e.currentTarget && focus;
          const spot = byKey ? focus : spotOf(e.target);
          if (!spot || (spot.row < 0 && spot.col < 0)) return;
          e.preventDefault();
          if (spot.row < 0) return setMenu({ x: e.clientX, y: e.clientY, at: spot });
          const cell = { row: spot.row, col: Math.max(0, spot.col) };
          if (!isMarked(boxes, cell.row, cell.col)) onMarked(spot.col < 0 ? { from: { row: spot.row, col: columns.length - 1 }, to: cell } : { from: cell, to: cell });
          const b = byKey ? document.getElementById(`${id}-${cell.row}-${cell.col}`)?.getBoundingClientRect() : undefined;
          setMenu({ x: b?.left ?? e.clientX, y: b?.bottom ?? e.clientY, at: cell });
        }}
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain font-mono text-xs outline-none select-none focus-visible:outline-none"
      >
        <div className="relative" style={{ width: total + NUMBERS, height: HEAD + rows.length * ROW }}>
          <div role="row" className="sticky top-0 z-20 border-b border-line bg-canvas" style={{ height: HEAD, width: Math.max(total + NUMBERS, 0) }}>
            <div className={`sticky left-0 z-10 float-left h-full bg-canvas ${edge}`} style={{ width: NUMBERS + held }}>
              <div data-at="-1:-1" title="Mark everything" className={`h-full hover:bg-hover ${held > 0 ? "border-r border-line" : ""}`} style={{ width: NUMBERS }} />
              {colsHeld.map(header)}
            </div>
            {colsShown.map(header)}
          </div>
          {rowsShown.map((r) => {
            const state = edits?.mark(r);
            const tint = state === "deleted" ? "bg-removed text-removed-ink" : state === "new" ? "bg-added" : "";
            return (
              <div key={r} role="row" aria-rowindex={r + 2} className={`group/row absolute left-0 border-b border-line/70 ${tint || "hover:bg-raised"}`} style={{ top: HEAD + r * ROW, height: ROW, width: total + NUMBERS }}>
                <div className={`sticky left-0 z-10 float-left h-full ${tint || "bg-page group-hover/row:bg-raised"} ${edge}`} style={{ width: NUMBERS + held }}>
                  <div data-at={`${r}:-1`} className={`flex h-full items-center justify-end pr-2 text-[11px] text-quiet tabular-nums ${held > 0 ? "border-r border-line" : ""} ${boxes.some((b) => r >= b.top && r <= b.bottom) ? "bg-hover" : ""}`} style={{ width: NUMBERS }}>
                    {state === "new" ? "new" : from + r + 1}
                  </div>
                  {colsHeld.map((c) => gridcell(r, c, state))}
                </div>
                {colsShown.map((c) => gridcell(r, c, state))}
              </div>
            );
          })}
        </div>
        {menu && (
          <div className="font-sans">
            <Popover
              label={menu.at.row < 0 ? "This column" : "This cell"}
              items={menuItems(menu.at)}
              at={menu}
              onClose={(back) => {
                setMenu(null);
                if (back) box?.focus({ preventScroll: true });
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

const NUMBER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
/** What is marked, counted and added up. */
export function SumLine({ result, marked }: { result: Pick<DbRows, "columns" | "rows">; marked: Marked | null }) {
  const sums = useMemo(() => (marked ? sumsOf(result, boxesOf(marked)) : null), [result, marked]);
  if (!sums || sums.cells < 2) return null;
  const { cells, numbers, sum, least, most } = sums;
  return (
    <span className="tabular-nums">
      {countText(cells, "cell")} marked
      {numbers > 1 && (
        <>
          {numbers < cells && `, ${countText(numbers, "number")}`}: sum <span className="text-ink">{NUMBER.format(sum)}</span>, average <span className="text-ink">{NUMBER.format(sum / numbers)}</span>, {NUMBER.format(least)} to {NUMBER.format(most)}
        </>
      )}
    </span>
  );
}

/** NULL is a word in grey; an empty text is empty. */
function Cell({ cell }: { cell: DbCell }) {
  if (cell === null) return <span className="text-quiet/80 italic">NULL</span>;
  if (typeof cell === "object") return <span className={`block truncate ${"bytes" in cell ? "text-quiet" : ""}`}>{cellLine(cell)}</span>;
  return <span className="block truncate">{cellLine(cell)}</span>;
}
