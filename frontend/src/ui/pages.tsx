import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pages, type PagesState } from "../logic/pages.ts";
import { Button, ErrorText } from "./bits.tsx";

/** The first page from `useAnswer`, and the next ones as they are opened. `of` = which list it is: another one starts over. */
export function usePages<P>(of: string, first: P | null, ask: (after: string) => Promise<P>, nextOf: (page: P) => string | null): PagesState<P> & { open: () => void; restart: () => void } {
  const latest = useRef({ ask, nextOf });
  latest.current = { ask, nextOf };
  const pages = useMemo(() => new Pages<P>((after) => latest.current.ask(after), (page) => latest.current.nextOf(page)), [of]);
  const state = useSyncExternalStore(pages.onChange, pages.getState);
  useLayoutEffect(() => {
    if (first !== null) pages.first(first);
  }, [pages, first]);
  return { ...state, open: pages.more, restart: pages.restart };
}

export const MorePages = ({ of, children, className = "" }: { of: Pick<ReturnType<typeof usePages>, "more" | "busy" | "error" | "open">; children: string; className?: string }) =>
  of.more ? (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <Button look="quiet" disabled={of.busy} onClick={of.open}>
        {of.busy ? "Loading…" : children}
      </Button>
      <ErrorText>{of.error}</ErrorText>
    </div>
  ) : null;

/** What was typed, a moment after the last letter. */
export function useTyped(text: string, ms: number): string {
  const [typed, setTyped] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setTyped(text), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return typed;
}
