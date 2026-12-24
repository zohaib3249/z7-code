import { useState, type KeyboardEvent, type PointerEvent } from "react";

/** A size the user can drag, kept in this browser. */
export function useSize(key: string, first: number, min: number, max: () => number): [size: number, set: (n: number) => void] {
  const name = `z7:${key}`;
  const [size, setSize] = useState(() => Number(localStorage.getItem(name)) || first);
  const bounded = (n: number) => Math.round(Math.max(min, Math.min(max(), n)));
  return [
    bounded(size),
    (n) => {
      setSize(bounded(n));
      try {
        localStorage.setItem(name, String(bounded(n)));
      } catch {
        // Only not kept.
      }
    },
  ];
}

/** The line between two parts. `grows` = in which direction the part that has the size gets bigger, `onUsual` = a double click puts it back. */
export function Divider({ label, size, onSize, onUsual, grows }: { label: string; size: number; onSize: (n: number) => void; onUsual?: () => void; grows: "right" | "left" | "down" | "up" }) {
  const across = grows === "right" || grows === "left";
  const sign = grows === "right" || grows === "down" ? 1 : -1;
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const handle = e.currentTarget;
    const from = across ? e.clientX : e.clientY;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (m) => onSize(size + sign * ((across ? m.clientX : m.clientY) - from));
    // A page in a frame would take the pointer, see index.css.
    document.documentElement.toggleAttribute("data-dragging", true);
    handle.onpointerup = handle.onpointercancel = () => {
      document.documentElement.toggleAttribute("data-dragging", false);
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
    };
  };
  const byKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || across !== /Left|Right/.test(e.key)) return;
    e.preventDefault();
    onSize(size + sign * step * 24);
  };
  return (
    <div className={`relative z-10 shrink-0 bg-line ${across ? "w-px" : "h-px"}`}>
      <div role="separator" aria-label={label} aria-orientation={across ? "vertical" : "horizontal"} aria-valuenow={size} tabIndex={0} onPointerDown={drag} onDoubleClick={onUsual} onKeyDown={byKey} className={`absolute touch-none hover:bg-edge focus-visible:bg-accent ${across ? "inset-y-0 -left-[3px] w-[7px] cursor-col-resize" : "inset-x-0 -top-[3px] h-[7px] cursor-row-resize"}`} />
    </div>
  );
}
