import { useEffect, useState, type ReactNode } from "react";
import { Blank } from "../../bits.tsx";

/** A file to look at. `text` = as it stands in the editor, saved or not. */
export interface Source {
  name: string;
  href: string;
  sizeBytes: number | null;
  text?: string;
}

/** Bigger ones would fill up the page. */
const MOST = 150 * 1024 * 1024;

export function useBytes({ href, sizeBytes }: Source, on = true): { bytes: ArrayBuffer | null; error: string | null } {
  const [got, setGot] = useState<{ href: string; bytes: ArrayBuffer | null; error: string | null } | null>(null);
  const big = (sizeBytes ?? 0) > MOST;
  useEffect(() => {
    if (!on || big) return;
    const stop = new AbortController();
    void fetch(href, { signal: stop.signal })
      .then(async (r) => setGot(r.ok ? { href, bytes: await r.arrayBuffer(), error: null } : { href, bytes: null, error: await r.text() }))
      .catch(() => !stop.signal.aborted && setGot({ href, bytes: null, error: "This file could not be loaded. Check that Z7 Code is still running, then open it again." }));
    return () => stop.abort();
  }, [href, on, big]);
  if (big) return { bytes: null, error: "This file is too big to be shown here. Save a copy and open it in its own program." };
  // The old one stays while a newer version comes.
  return { bytes: got?.bytes ?? null, error: got?.href === href ? got.error : null };
}

export function Problem({ children, href, name }: { children: ReactNode; href: string; name: string }) {
  return (
    <Blank title="This can't be shown here">
      <p className="text-quiet">{children}</p>
      <SaveCopy href={href} name={name} />
    </Blank>
  );
}

export const SaveCopy = ({ href, name }: { href: string; name: string }) => (
  <a href={href} download={name} className="inline-flex min-h-8 items-center self-center rounded-md border border-line px-3 text-sm hover:bg-hover pointer-coarse:min-h-10">
    Save a copy
  </a>
);

/** The line above a file, for what can be done with how it is shown. */
export const Bar = ({ children }: { children: ReactNode }) => <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line px-2 py-0.5 text-sm text-quiet">{children}</div>;
