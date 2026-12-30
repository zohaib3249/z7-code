import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button, ErrorText } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { atWork } from "../../../../shared/states.ts";
import { useWho } from "../../logic/who.ts";
import type { Spot } from "../../rpc/kept.ts";

const NEAR = 40;
type SpotIn = Omit<Spot, "chat">;

/** The first message in sight, and how far below the top it is. */
function spotIn(area: HTMLElement): SpotIn | null {
  const from = area.getBoundingClientRect().top;
  for (const el of area.querySelectorAll<HTMLElement>("[data-item]")) {
    const at = el.getBoundingClientRect();
    if (at.bottom > from && at.height > 0) return { item: el.dataset.item!, top: Math.round(at.top - from) };
  }
  return null;
}

/** Follows new text only while the user is at the bottom. */
export function Scroller({ asking, working, waitsFor, older, cut = false, rest = false, hidden = false, live = true, spot = null, onSpot, children }: { asking: boolean; working: boolean; waitsFor?: readonly string[] | undefined; older: (() => Promise<void>) | null; /** Older ones are not kept on this device. */ cut?: boolean; /** They are on their way by themselves. */ rest?: boolean | undefined; /** `older` only has to draw them. */ hidden?: boolean; /** What is shown is so now. */ live?: boolean; /** Where it was read last time; only looked at when it opens. */ spot?: SpotIn | null; /** Null = at the newest message. */ onSpot?: (at: SpotIn | null) => void; children: ReactNode }) {
  const who = useWho();
  /** Nothing comes in above any more, but for what the user scrolls to. */
  const settled = live && !rest;
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const [mark, setMark] = useState<HTMLDivElement | null>(null);
  const [away, setAway] = useState(false);
  const following = useRef(true);
  const lastTop = useRef(0);
  const loading = useAction({ again: true });

  const look = useCallback(() => {
    if (!area || area.clientHeight === 0) return; // not on the screen
    following.current = area.scrollHeight - area.scrollTop - area.clientHeight < NEAR;
    lastTop.current = area.scrollTop;
    setAway(!following.current);
  }, [area]);
  /** Set until everything is there: which message has to stay where. */
  const pinned = useRef(spot);
  /** It was found, so it moves with the user. */
  const isPinned = useRef(false);
  const saving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const said = useRef(onSpot);
  said.current = onSpot;
  const note = useCallback(() => {
    if (!area || area.clientHeight === 0) return;
    if (!settled && (isPinned.current || pinned.current === null)) {
      pinned.current = following.current ? null : spotIn(area);
      isPinned.current = pinned.current !== null;
    }
    clearTimeout(saving.current);
    saving.current = setTimeout(() => said.current?.(following.current ? null : spotIn(area)), 200);
  }, [area, settled]);
  useEffect(() => () => clearTimeout(saving.current), []);
  /** The message being read was put back in this very drawing. */
  const placed = useRef(false);
  // What is new came in above or below; the message being read stays where it is.
  useLayoutEffect(() => {
    const at = pinned.current;
    if (!area || !at) return;
    // The browser would move it too.
    area.style.overflowAnchor = "none";
    const el = area.querySelector<HTMLElement>(`[data-item="${CSS.escape(at.item)}"]`);
    if (el && area.clientHeight > 0) {
      following.current = false;
      isPinned.current = placed.current = true;
      area.scrollTop += el.getBoundingClientRect().top - area.getBoundingClientRect().top - at.top;
      look();
    }
    if (!settled) return;
    pinned.current = null;
    isPinned.current = false;
    requestAnimationFrame(() => (area.style.overflowAnchor = ""));
  });
  /** Only going up is the user leaving. Without that, the bottom moved: text came in, or something above it shrank. */
  const onScroll = useCallback(() => {
    if (area && (!following.current || area.scrollTop < lastTop.current)) look();
    note();
  }, [area, look, note]);
  const toBottom = useCallback(() => {
    if (!area || area.clientHeight === 0) return;
    area.scrollTop = area.scrollHeight;
    look();
  }, [area, look]);

  useEffect(() => {
    if (!area || !content) return;
    const watcher = new ResizeObserver(() => (following.current ? toBottom() : look()));
    watcher.observe(content);
    watcher.observe(area);
    return () => watcher.disconnect();
  }, [area, content, toBottom, look]);

  /** What the user unfolds must stay under the pointer, not be pushed up. */
  const onClick = (e: MouseEvent) => {
    if (!(e.target as Element).closest("summary, [aria-expanded]")) return;
    following.current = false;
    requestAnimationFrame(() => requestAnimationFrame(look));
  };
  /** Set while older ones are on their way: the first message shown, and how far down it was. */
  const held = useRef<{ first: HTMLElement | null; top: number; height: number } | null>(null);
  const loadOlder = () =>
    loading.run(async () => {
      if (!area) return;
      const first = mark?.nextElementSibling as HTMLElement | null;
      held.current = { first, top: first?.offsetTop ?? 0, height: area.scrollHeight };
      // The browser would move it too.
      area.style.overflowAnchor = "none";
      try {
        await older!();
        await new Promise(requestAnimationFrame);
      } finally {
        held.current = null;
        area.style.overflowAnchor = "";
      }
    });
  // What is on the screen stays where it is, also when the user went on scrolling meanwhile.
  useLayoutEffect(() => {
    const was = held.current;
    const isPlaced = placed.current;
    placed.current = false;
    if (!was || !area) return;
    const grown = was.first?.isConnected ? was.first.offsetTop - was.top : area.scrollHeight - was.height;
    if (grown <= 0) return;
    held.current = null;
    if (!isPlaced) area.scrollTop += grown;
  });
  // Near the top the next ones come by themselves. A new watcher after each load says again if it is still near.
  const load = useRef(loadOlder);
  load.current = loadOlder;
  const canLoad = (hidden ? live : settled) && older !== null && loading.phase === "ready" && loading.error === null;
  useEffect(() => {
    if (!area || !mark || !canLoad) return;
    const watcher = new IntersectionObserver(([e]) => e?.isIntersecting && void load.current(), { root: area, rootMargin: "800px 0px 0px 0px" });
    watcher.observe(mark);
    return () => watcher.disconnect();
  }, [area, mark, canLoad]);
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={setArea} onScroll={onScroll} onClickCapture={onClick} tabIndex={0} role="region" aria-label="Messages" className="relative h-full overflow-y-auto focus-visible:outline-offset-[-2px]">
        <div ref={setContent} className="mx-auto flex w-full max-w-(--chat-width) flex-col gap-4 px-5 py-5">
          {(older || cut) && (
            <div ref={setMark} className="flex min-h-8 flex-col items-center justify-center gap-2 text-sm text-quiet">
              {!live ? (
                "Older messages come when Z7 Code is connected."
              ) : loading.error === null ? (
                "Loading older messages…"
              ) : (
                <>
                  <ErrorText>{loading.error}</ErrorText>
                  <Button look="quiet" onClick={() => void loadOlder()}>
                    Try again
                  </Button>
                </>
              )}
            </div>
          )}
          {children}
        </div>
      </div>
      {away && (
        <Button className={`absolute bottom-3 left-1/2 -translate-x-1/2 shadow-float ${asking ? "border-ask!" : ""}`} onClick={toBottom}>
          {asking ? `${who} needs you. Show it` : "Go to the newest message"}
        </Button>
      )}
      <p role="status" className="sr-only">
        {!live ? "" : asking ? `${who} is asking you something.` : working ? `${atWork(who, waitsFor)}.` : ""}
      </p>
    </div>
  );
}
