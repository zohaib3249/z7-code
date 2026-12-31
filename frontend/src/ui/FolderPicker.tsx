import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { FolderList } from "../../../shared/protocol.ts";
import { plainError } from "../logic/errors.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "./bits.tsx";
import { useAction } from "./hooks.ts";
import { useScrolled } from "./long.tsx";

interface BrowserProps {
  client: WsClient;
  label?: string;
  hint: string;
  /** Where to begin. Left out = the home folder. */
  start?: string | null | undefined;
  disabled?: boolean;
  /** The folder that is shown now. Null = none, or another one is on its way. */
  onAt: (list: FolderList | null) => void;
  /** At the end of a row. */
  action?: (folder: FolderList["folders"][number]) => ReactNode;
}

/** Walks through the folders of this computer. */
export function FolderBrowser({ client, label = "Folder", hint, start = null, disabled = false, onAt, action }: BrowserProps) {
  const [list, setList] = useState<FolderList | null>(null);
  const [path, setPath] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const drawn = useScrolled(list?.folders.length ?? 0, list?.path);
  const latest = useRef(0);
  const at = useRef(onAt);
  at.current = onAt;

  const go = useCallback(
    async (to: string | null) => {
      const mine = ++latest.current;
      setLoading(true);
      setError(null);
      at.current(null);
      try {
        const next = await client.request("folders.list", { path: to });
        if (mine !== latest.current) return; // the user has already gone elsewhere
        setList(next);
        setPath(next.path);
        at.current(next);
      } catch (err) {
        if (mine === latest.current) setError(plainError(err));
      }
      if (mine === latest.current) setLoading(false);
    },
    [client],
  );
  const first = useRef(start);
  useEffect(() => {
    void go(first.current);
    return () => {
      latest.current += 1;
    };
  }, [go]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void go(path.trim() || null);
  };

  return (
    <>
      <div className="border-b border-line p-4">
        <p className="text-quiet">{hint}</p>
        <form onSubmit={submit} className="mt-3 flex flex-wrap gap-2">
          <TextField aria-label={label} value={path} disabled={disabled} onChange={(e) => setPath(e.target.value)} spellCheck={false} autoComplete="off" className="flex-1 basis-60 font-mono text-sm" />
          <Button type="submit" disabled={disabled}>
            Go
          </Button>
          <Button disabled={disabled || !list?.parent} onClick={() => list?.parent && void go(list.parent)}>
            Up one folder
          </Button>
        </form>
      </div>
      <div key={list?.path} onScroll={drawn.onScroll} className="min-h-0 flex-1 overflow-y-auto p-2" aria-busy={loading}>
        {error && (
          <div className="p-2">
            <ErrorText>{error}</ErrorText>
          </div>
        )}
        {!list && !error && <p className="p-2 text-quiet">Loading…</p>}
        {list?.folders.length === 0 && <p className="p-2 text-quiet">There are no folders in here.</p>}
        <ul>
          {list?.folders.slice(0, drawn.most).map((f) => (
            <li key={f.path} className="flex items-center gap-2 rounded-md hover:bg-raised">
              <button type="button" disabled={disabled} onClick={() => void go(f.path)} className="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left">
                {f.name}
                {f.isRepo && " "}
                {f.isRepo && <span className="ml-1 text-xs text-good">Repo</span>}
              </button>
              {action?.(f)}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** `onPick` does what the folder is for; its error is shown here and another folder can be tried. */
export function FolderPicker({ client, title, hint, start, any = false, onClose, onPick }: { client: WsClient; title: string; hint: string; start?: string | null; /** It needs no git. */ any?: boolean; onClose: () => void; onPick: (path: string) => Promise<unknown> }) {
  const [list, setList] = useState<FolderList | null>(null);
  const opening = useAction();
  const open = (folder: string) => opening.run(() => onPick(folder));
  const busy = opening.phase !== "ready";

  return (
    <Dialog title={title} onClose={onClose} className="h-[min(40rem,90dvh)]">
      <FolderBrowser
        client={client}
        hint={hint}
        start={start}
        onAt={setList}
        action={(f) =>
          (any || f.isRepo) && (
            <Button className="my-0.5 mr-1 py-1" disabled={busy} aria-label={`Open ${f.name}`} onClick={() => void open(f.path)}>
              Open
            </Button>
          )
        }
      />
      <footer className="flex flex-col gap-2 border-t border-line p-4">
        <ErrorText>{opening.error}</ErrorText>
        <div className="flex items-center justify-end gap-2">
          {list && !list.isRepo && <p className="mr-auto text-quiet">{any ? "The folder shown has no git: agents work in it, without branches and undo." : "The folder shown is not a repo."}</p>}
          <Button onClick={onClose}>Cancel</Button>
          <Button look="main" disabled={!list || !(any || list.isRepo) || busy} onClick={() => list && void open(list.path)}>
            {busy ? "Opening…" : "Open this folder"}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}
