import { useCallback, useRef, useState } from "react";
import { drawnFrom, MORE_ROWS, type Start } from "../../logic/newest.ts";
import type { TimelineRow } from "../../logic/timeline.ts";

/** The part of a chat that is drawn. `older` draws more of what is here, then asks for what is not. Null = this is the beginning of the chat. */
export function useNewest(all: readonly TimelineRow[], more: (() => Promise<void>) | null, target: string | null = null): { rows: readonly TimelineRow[]; older: (() => Promise<void>) | null; /** Some are here and not drawn. */ hidden: boolean } {
  const start = useRef<Start | null>(null);
  const [, draw] = useState(0);
  const from = drawnFrom(all, start.current, target);
  const first = all[from];
  start.current = first ? { key: first.key, count: all.length - from } : null;
  const now = useRef({ all, from });
  now.current = { all, from };
  const up = useCallback(async () => {
    const { all, from } = now.current;
    const to = Math.max(0, from - MORE_ROWS);
    start.current = { key: all[to]!.key, count: all.length - to };
    draw((n) => n + 1);
  }, []);
  return { rows: from === 0 ? all : all.slice(from), older: from > 0 ? up : more, hidden: from > 0 };
}
