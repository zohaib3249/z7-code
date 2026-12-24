import { useEffect, useState, type ReactNode } from "react";
import { Divider, useSize } from "../Divider.tsx";
import { useWidth } from "../hooks.ts";

/** What each of both needs to be of use. */
const LEAST_CHAT = 380;
const LEAST_BESIDE = 340;
/** Kept as a share, so it fits another window too. In parts of 10,000. */
const HALF = 5000;
/** They do something else with Escape. */
const OWN_ESCAPE = "dialog, input, textarea, select, [contenteditable], .xterm";

/** The place beside the chat. Its width can be dragged, and it can fill the window: it stays the same element, so a page in it is not loaded again. */
export function Beside({ both, full, leaveFull, children }: { /** The chat is on the screen too. */ both: boolean; full: boolean; leaveFull: () => void; children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const room = useWidth(el?.parentElement ?? null);
  const [share, setShare] = useSize("beside-chat", HALF, 1, () => 9999);
  const bounded = (px: number) => Math.round(Math.max(LEAST_BESIDE, Math.min(room - LEAST_CHAT, px)));

  useEffect(() => {
    if (!full || !el) return;
    // What lies under it is out of reach for the keyboard too.
    const off: HTMLElement[] = [];
    for (let at = el; at.parentElement && at !== document.body; at = at.parentElement)
      for (const other of at.parentElement.children)
        if (other !== at && other instanceof HTMLElement && !other.inert) {
          other.inert = true;
          off.push(other);
        }
    return () => off.forEach((o) => (o.inert = false));
  }, [full, el]);
  useEffect(() => {
    if (!full) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target as Element | null)?.closest?.(OWN_ESCAPE)) return;
      e.preventDefault();
      leaveFull();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [full, leaveFull]);

  return (
    <>
      {both && <Divider label="Width of what is beside the chat" size={bounded((share / 10_000) * room)} onSize={(px) => setShare((bounded(px) / room) * 10_000)} onUsual={() => setShare(HALF)} grows="left" />}
      <aside ref={setEl} aria-label="Beside the chat" data-full={full || undefined} className={full ? "fixed inset-0 z-40 flex flex-col bg-page" : `isolate flex min-w-0 flex-col ${both ? "" : "flex-1"}`} style={both && !full ? { flex: `0 0 ${share / 100}%`, minWidth: LEAST_BESIDE, maxWidth: `calc(100% - ${LEAST_CHAT}px)` } : undefined}>
        {children}
      </aside>
    </>
  );
}
