import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Divider, useSize } from "../Divider.tsx";
import { useWidth } from "../hooks.ts";
import { NOT_FOR_US } from "../WholeScreen.tsx";

/** The list has a place beside the changes from this width on. */
const BESIDE = 760;

const listKeys = (e: KeyboardEvent<HTMLElement>) => {
  if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || (e.target as HTMLElement).closest(NOT_FOR_US)) return;
  const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button[aria-expanded], [data-files] > div > button:first-child")];
  const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
};

/** The changed files, and beside them all of their changes. Without `pane` the list has the room to itself. */
export function Split({ list, pane }: { list: ReactNode; pane: ReactNode | null }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const beside = useWidth(el) >= BESIDE;
  const [width, setWidth] = useSize("changes-list-width", 300, 200, () => (el?.clientWidth ?? 800) / 2);
  const both = pane !== null && beside;
  return (
    <div ref={setEl} className="flex min-h-0 flex-1">
      {(pane === null || beside) && (
        <nav aria-label="Changed files" onKeyDown={listKeys} style={both ? { width } : undefined} className={`${both ? "shrink-0" : "min-w-0 flex-1"} overflow-y-auto px-2.5 pb-2`}>
          {list}
        </nav>
      )}
      {both && <Divider label="Width of the list of files" size={width} onSize={setWidth} grows="right" />}
      {pane}
    </div>
  );
}
