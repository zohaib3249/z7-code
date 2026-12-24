import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { MethodResult } from "../../../../shared/protocol.ts";
import { bytesText } from "../../logic/database/grid.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Icon } from "../icons.tsx";

/** Picks one file of this computer. */
export function FilePicker({ client, title, like, onPick, onClose }: { client: WsClient; title: string; like: "sqlite" | "csv"; onPick: (path: string) => void; onClose: () => void }) {
  const [list, setList] = useState<MethodResult<"db.files"> | null>(null);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const go = useCallback(
    async (to: string | null) => {
      const mine = ++latest.current;
      setError(null);
      try {
        const next = await client.request("db.files", { path: to, like });
        if (mine === latest.current) (setList(next), setPath(next.path));
      } catch (err) {
        if (mine === latest.current) setError(plainError(err));
      }
    },
    [client, like],
  );
  useEffect(() => void go(null), [go]);
  const row = "flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-10";
  return (
    <Dialog title={title} onClose={onClose} className="h-[min(36rem,90dvh)]">
      <form onSubmit={(e: FormEvent) => (e.preventDefault(), void go(path.trim() || null))} className="flex gap-2 border-b border-line p-3">
        <TextField aria-label="Folder" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} autoComplete="off" className="flex-1 font-mono text-xs!" />
        <Button type="submit">Go</Button>
        <Button disabled={!list?.parent} onClick={() => list?.parent && void go(list.parent)}>
          Up
        </Button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <ErrorText>{error}</ErrorText>
        {!list && !error && <p className="p-2 text-sm text-quiet">Loading…</p>}
        {list?.folders.map((f) => (
          <button key={f.path} type="button" className={`${row} text-quiet`} onClick={() => void go(f.path)}>
            <Icon name="folder" size={14} />
            <span className="truncate">{f.name}</span>
          </button>
        ))}
        {list?.files.map((f) => (
          <button key={f.path} type="button" className={row} onClick={() => onPick(f.path)}>
            <Icon name="file" size={14} className="text-quiet" />
            <span className="min-w-0 flex-1 truncate">{f.name}</span>
            <span className="text-xs text-quiet">{bytesText(f.bytes)}</span>
          </button>
        ))}
        {list && list.files.length === 0 && <p className="p-2 text-sm text-quiet">{like === "csv" ? "No CSV files in this folder." : "No database files in this folder."}</p>}
      </div>
    </Dialog>
  );
}
