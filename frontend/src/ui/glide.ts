import { isStill } from "../logic/look.ts";
import { useLayoutEffect, useRef, type RefObject } from "react";

const TIME = { duration: 180, easing: "cubic-bezier(0.22, 0.8, 0.3, 1)" };
/** More than this at once is another list, not a move. */
const MANY = 60;

/** Rows with a `data-id` slide to their new place, and new ones fade in. */
export function useGlide(list: RefObject<HTMLElement | null>): void {
  const before = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>("[data-id]")];
    // Asking where they stand makes the browser lay out all of them.
    if (rows.length > MANY) return void (before.current = null);
    // Where it stands in the list, so scrolling is no move.
    const now = new Map(rows.map((r) => [r.dataset.id!, r.offsetTop]));
    const was = before.current;
    before.current = now;
    if (was === null || was.size === 0 || isStill()) return;
    if ([...now.keys()].every((id) => !was.has(id))) return;
    for (const row of rows) {
      const [from, to] = [was.get(row.dataset.id!), now.get(row.dataset.id!)!];
      if (from === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], TIME);
      else if (from !== to) row.animate([{ transform: `translateY(${from - to}px)` }, { transform: "none" }], TIME);
    }
  });
}
