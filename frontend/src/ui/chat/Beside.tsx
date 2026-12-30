import { useState, type ReactNode } from "react";
import { Divider, useSize } from "../Divider.tsx";
import { useWidth } from "../hooks.ts";
import { useAlone } from "../WholeScreen.tsx";

/** What each of both needs to be of use. */
const LEAST_CHAT = 380;
const LEAST_BESIDE = 340;
/** Kept as a share, so it fits another window too. In parts of 10,000. */
const HALF = 5000;

/** The place beside the chat. Its width can be dragged, and it can fill the window: it stays the same element, so a page in it is not loaded again. */
export function Beside({ both, full, leaveFull, children }: { /** The chat is on the screen too. */ both: boolean; full: boolean; leaveFull: () => void; children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const room = useWidth(el?.parentElement ?? null);
  const [share, setShare] = useSize("beside-chat", HALF, 1, () => 9999);
  const bounded = (px: number) => Math.round(Math.max(LEAST_BESIDE, Math.min(room - LEAST_CHAT, px)));
  useAlone(el, full, leaveFull);

  return (
    <>
      {both && <Divider label="Width of what is beside the chat" size={bounded((share / 10_000) * room)} onSize={(px) => setShare((bounded(px) / room) * 10_000)} onUsual={() => setShare(HALF)} grows="left" />}
      <aside ref={setEl} aria-label="Beside the chat" data-full={full || undefined} className={full ? "fixed inset-x-0 top-(--window-bar) bottom-0 z-40 flex flex-col bg-page" : `isolate flex min-w-0 flex-col ${both ? "" : "flex-1"}`} style={both && !full ? { flex: `0 0 ${share / 100}%`, minWidth: LEAST_BESIDE, maxWidth: `calc(100% - ${LEAST_CHAT}px)` } : undefined}>
        {children}
      </aside>
    </>
  );
}
