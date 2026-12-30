import { createContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, IconButton } from "./bits.tsx";

/** They do something else with Escape. */
const OWN_ESCAPE = "dialog, input, textarea, select, [contenteditable], .xterm, [role=menu]";
/** A key pressed in one of these is not meant for the page around it. The whole screen itself is a page, though. */
export const NOT_FOR_US = "input, textarea, select, dialog, [popover]:not([data-page])";

/** Escape leaves it, and what lies under it is out of reach for the keyboard too. */
export function useAlone(el: HTMLElement | null, on: boolean, leave: () => void): void {
  const go = useRef(leave);
  useEffect(() => {
    go.current = leave;
  });
  useEffect(() => {
    if (!on || !el) return;
    const from = document.activeElement;
    const off: HTMLElement[] = [];
    for (let at = el; at.parentElement && at !== document.body; at = at.parentElement)
      for (const other of at.parentElement.children)
        if (other !== at && other instanceof HTMLElement && !other.inert) {
          other.inert = true;
          off.push(other);
        }
    return () => {
      off.forEach((o) => (o.inert = false));
      // Back to what was pressed to come here.
      if (from instanceof HTMLElement && from !== document.body && from.isConnected) from.focus({ preventScroll: true });
    };
  }, [on, el]);
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]") || (e.target as Element | null)?.closest?.(OWN_ESCAPE)) return;
      e.preventDefault();
      go.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [on]);
}

/** For what is inside: whether it fills the window, and how it gets there. */
export const Whole = createContext<{ on: boolean; open: () => void; close: () => void } | null>(null);

/**
 * What is inside can fill the window, as a page that is there only while it is looked at. It stays the same element, so
 * nothing in it is loaded or typed again.
 */
export function WholeScreen({ on, open, close, title, about, scrolls = false, children }: { on: boolean; open: () => void; close: () => void; title: string; /** Beside the title. */ about?: ReactNode; /** What is inside has no scroll bar of its own. */ scrolls?: boolean; children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!on || !el) return;
    // Above everything, wherever in the page it stands.
    el.popover = "manual";
    el.showPopover();
    return () => {
      el.popover = null;
    };
  }, [on, el]);
  useAlone(el, on, close);
  useEffect(() => {
    // The keys work at once.
    if (on) el?.querySelector<HTMLElement>("[data-pane]")?.focus({ preventScroll: true });
  }, [on, el]);
  const value = { on, open, close };
  return (
    <div ref={setEl} data-page={on || undefined} {...(on ? { role: "region", "aria-label": title } : {})} className={on ? "fixed inset-x-0 top-(--window-bar) bottom-0 m-0 flex h-[calc(100dvh-var(--window-bar))] max-h-none w-dvw max-w-none flex-col overflow-hidden border-0 bg-page p-0 text-ink" : "contents"}>
      {on && (
        <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-line bg-canvas px-2">
          <IconButton icon="back" label="Back (Esc)" onClick={close} />
          <h2 className="shrink-0 font-medium">{title}</h2>
          <div className="flex min-w-0 flex-1 items-center gap-2 truncate text-sm text-quiet">{about}</div>
          <Button className="px-2.5!" onClick={close}>
            Close
          </Button>
        </header>
      )}
      <div {...(on && scrolls ? { "data-pane": true, tabIndex: -1 } : {})} className={on ? `flex min-h-0 outline-none flex-1 flex-col ${scrolls ? "overflow-y-auto" : ""}` : "contents"}>
        <Whole value={value}>{children}</Whole>
      </div>
    </div>
  );
}
