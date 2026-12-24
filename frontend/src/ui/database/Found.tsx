import { useEffect, useRef, useState } from "react";
import type { DbFound } from "../../../../shared/database.ts";
import { KINDS } from "../../logic/database/form.ts";
import { addressOf, saidOf, titleOf } from "../../logic/database/found.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText } from "../bits.tsx";
import { FolderBrowser } from "../FolderPicker.tsx";

/** Databases on this computer to pick from, over the form. What it finds is forgotten when the window closes. */
export function FoundList({ client, picked, onPick, onFolder }: { client: WsClient; picked: string | null; onPick: (found: DbFound) => void; /** Asks for a folder. Not here: it is a form of its own, and this stands in one. */ onFolder: (then: (path: string) => void) => void }) {
  const [findId] = useState(() => crypto.randomUUID());
  const [found, setFound] = useState<DbFound[]>([]);
  const [looking, setLooking] = useState(true);
  const [reading, setReading] = useState(false);
  /** What each of the two looks had to say. */
  const [notes, setNotes] = useState<{ here: string[]; files: string[] }>({ here: [], files: [] });
  const [files, setFiles] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const gone = useRef(false);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    gone.current = false;
    client.request("db.findHere", { findId }).then(
      (r) => {
        if (gone.current) return;
        // The answer about the files holds these too, and may have come first.
        setFound((old) => (old.length > r.found.length ? old : r.found));
        setNotes((n) => ({ ...n, here: r.notes }));
        setLooking(false);
      },
      (err: unknown) => gone.current || (setError(plainError(err)), setLooking(false)),
    );
    return () => {
      gone.current = true;
      client.request("db.endFind", { findId }).catch(() => {});
    };
  }, [client, findId]);

  const read = async (folder: string | null) => {
    setReading(true);
    setError(null);
    try {
      const r = await client.request("db.findInFiles", { findId, folder });
      if (gone.current) return;
      setFound(r.found);
      setNotes((n) => ({ ...n, files: r.notes }));
      setFiles(r.files);
      list.current?.scrollTo({ top: 0 });
    } catch (err) {
      if (!gone.current) setError(plainError(err));
    }
    if (!gone.current) setReading(false);
  };
  const signIn = async (id: string) => {
    setAsking(id);
    setError(null);
    try {
      const r = await client.request("db.findSignIn", { findId, id });
      if (gone.current) return;
      setFound(r.found);
      onPick(r.found.find((f) => f.id === r.id)!);
    } catch (err) {
      if (!gone.current) setError(plainError(err));
    }
    if (!gone.current) setAsking(null);
  };

  const said = [...notes.here, ...notes.files];
  const none = looking ? "Looking for databases that run on this computer…" : files === null ? "No database was found running here." : files === 0 ? "No .env files were found, and no database runs here." : `No database was found, also not in ${files === 1 ? "the one .env file" : `the ${files} .env files`}.`;
  return (
    <section aria-label="Found on this computer" className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Found on this computer{found.length > 0 && <span className="font-normal text-quiet"> ({found.length})</span>}</h3>
      {found.length > 0 ? (
        <ul ref={list} className="max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line" aria-busy={looking || reading}>
          {found.map((f) => (
            <li key={f.id} className={f.id === picked ? "bg-picked" : ""}>
              <button type="button" aria-pressed={f.id === picked} onClick={() => onPick(f)} className={`flex w-full flex-col gap-0.5 px-3 py-2 text-left -outline-offset-2 ${f.id === picked ? "" : "hover:bg-hover"}`}>
                <span className="flex w-full items-baseline gap-2 text-sm">
                  <span className="min-w-0 truncate font-medium">{titleOf(f)}</span>
                  {titleOf(f) !== KINDS[f.kind] && <span className="shrink-0 text-quiet">{KINDS[f.kind]}</span>}
                  <span className="ml-auto shrink-0 text-xs text-quiet">{f.added !== null ? <span className="text-good">Added already</span> : f.from.every((x) => x.example) ? "Example" : f.password === "found" ? "Password found" : null}</span>
                </span>
                <span className="font-mono text-xs [overflow-wrap:anywhere]">{addressOf(f)}</span>
                {/* The path of a SQLite file is said already. */}
                {f.from.filter((x) => f.file === null || x.path !== f.file).map((x) => (
                  <span key={`${x.path} ${x.text}`} title={x.path ?? undefined} className="text-xs text-quiet [overflow-wrap:anywhere]">
                    {x.text}
                    {x.example && !f.from.every((y) => y.example) && " (example)"}
                  </span>
                ))}
                {saidOf(f).map((s) => (
                  <span key={s.text} className={`text-xs [overflow-wrap:anywhere] ${s.look ? "text-ask" : "text-quiet"}`}>
                    {s.text}
                  </span>
                ))}
              </button>
              {f.password === "container" && f.added === null && (
                <button type="button" disabled={asking !== null} onClick={() => void signIn(f.id)} className="mb-2 ml-3 text-xs text-accent disabled:opacity-50 pointer-coarse:min-h-8">
                  {asking === f.id ? "Asking Docker…" : "Use the sign-in of this container"}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-sm text-quiet">
          {none}
        </p>
      )}
      {said.map((text) => (
        <p key={text} className="text-xs text-quiet">
          {text}
        </p>
      ))}
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap items-center gap-2">
        {reading ? (
          <>
            <Button onClick={() => void client.request("db.stopFind", { findId }).catch(() => {})}>Stop looking</Button>
            <span role="status" className="text-sm text-quiet">
              Looking in .env files…
            </span>
          </>
        ) : (
          <>
            <Button onClick={() => void read(null)}>{files === null ? "Look in .env files" : "Look again"}</Button>
            <Button look="quiet" onClick={() => onFolder((path) => void read(path))}>
              Pick a folder
            </Button>
          </>
        )}
      </div>
      <p className="text-xs text-quiet">Looks in the repos and folders this app knows, or in one you pick. Passwords stay on this computer and are not shown.</p>
    </section>
  );
}

export function PickFolder({ client, onPick, onClose }: { client: WsClient; onPick: (path: string) => void; onClose: () => void }) {
  const [path, setPath] = useState<string | null>(null);
  return (
    <Dialog title="Pick a folder to look in" onClose={onClose} className="h-[min(40rem,90dvh)]">
      <FolderBrowser client={client} hint="The app looks for .env files in this folder and the ones inside it." onAt={(list) => setPath(list?.path ?? null)} />
      <footer className="flex justify-end gap-2 border-t border-line p-4">
        <Button onClick={onClose}>Cancel</Button>
        <Button look="main" disabled={path === null} onClick={() => path !== null && onPick(path)}>
          Look in this folder
        </Button>
      </footer>
    </Dialog>
  );
}
