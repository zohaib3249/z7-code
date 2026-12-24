import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button, ErrorText } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { useWho } from "../../logic/who.ts";

const NEAR = 40;

/** Follows new text only while the user is at the bottom. */
export function Scroller({ asking, working, older, children }: { asking: boolean; working: boolean; older: (() => Promise<void>) | null; children: ReactNode }) {
  const who = useWho();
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
  /** Only going up is the user leaving. Without that, the bottom moved: text came in, or something above it shrank. */
  const onScroll = useCallback(() => {
    if (area && (!following.current || area.scrollTop < lastTop.current)) look();
  }, [area, look]);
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
    if (!was || !area) return;
    const grown = was.first?.isConnected ? was.first.offsetTop - was.top : area.scrollHeight - was.height;
    if (grown <= 0) return;
    held.current = null;
    area.scrollTop += grown;
  });
  // Near the top the next ones come by themselves. A new watcher after each load says again if it is still near.
  const load = useRef(loadOlder);
  load.current = loadOlder;
  const canLoad = older !== null && loading.phase === "ready" && loading.error === null;
  useEffect(() => {
    if (!area || !mark || !canLoad) return;
    const watcher = new IntersectionObserver(([e]) => e?.isIntersecting && void load.current(), { root: area, rootMargin: "800px 0px 0px 0px" });
    watcher.observe(mark);
    return () => watcher.disconnect();
  }, [area, mark, canLoad]);
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={setArea} onScroll={onScroll} onClickCapture={onClick} tabIndex={0} role="region" aria-label="Messages" className="h-full overflow-y-auto focus-visible:outline-offset-[-2px]">
        <div ref={setContent} className="mx-auto flex w-full max-w-(--chat-width) flex-col gap-4 px-5 py-5">
          {older && (
            <div ref={setMark} className="flex min-h-8 flex-col items-center justify-center gap-2 text-sm text-quiet">
              {loading.error === null ? (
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
        {asking ? `${who} is asking you something.` : working ? `${who} is working.` : ""}
      </p>
    </div>
  );
}
