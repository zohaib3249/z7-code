import { use, useEffect } from "react";
import { Seen } from "./hooks.ts";

/** Asks again `ms` after each answer, only while somebody sees it: what changes without a word from the server. */
export function useAgain({ data, error, refresh }: { data: unknown; error: string | null; refresh: () => void }, ms: number, on = true): void {
  const here = use(Seen);
  useEffect(() => {
    if (!on || !here) return;
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      if (document.hidden) return document.addEventListener("visibilitychange", ask, { once: true });
      refresh();
      // Also when the answer is the same as before, or none comes.
      timer = setTimeout(ask, 3 * ms);
    };
    timer = setTimeout(ask, ms);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [data, error, refresh, ms, on, here]);
}
