import { useMemo, useState } from "react";
import type { ArchiveEntry } from "../../../../../shared/protocol.ts";
import { sizeText } from "../../../logic/artifacts.ts";
import { plainError } from "../../../logic/errors.ts";
import { folderOf, nameOf } from "../../../logic/tree.ts";
import { rawHref, unpackedName } from "../../../logic/viewer.ts";
import type { WsClient } from "../../../rpc/socket.ts";
import { Blank, Button, ErrorText, IconButton } from "../../bits.tsx";
import { useAnswer } from "../../hooks.ts";
import { Icon } from "../../icons.tsx";
import { FileKind } from "../FileKind.tsx";
import { Bar, SaveCopy, type Source } from "./parts.tsx";
import { ViewFile } from "./View.tsx";

const MOST = 2000;

/** What is in a zip, rar, 7z and the like: folders to go through, files to look at, and all of it unpacked with one press. */
export default function Archive({ client, threadId, path, version, source, locked, reveal }: { client: WsClient; threadId: string; path: string; version: string; source: Source; locked: boolean; reveal: (path: string, isFolder: boolean) => void }) {
  const { data, error } = useAnswer(client, "files.archive", { threadId, path }, ["files"]);
  const [folder, setFolder] = useState("");
  const [file, setFile] = useState<ArchiveEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ words: string; bad: boolean } | null>(null);
  const rows = useMemo(() => (data?.entries ?? []).filter((e) => folderOf(e.path) === folder).sort((a, b) => Number(b.folder) - Number(a.folder) || nameOf(a.path).localeCompare(nameOf(b.path), "en", { numeric: true })), [data, folder]);
  if (error) return <Blank title="This archive can't be opened"><ErrorText>{error}</ErrorText><SaveCopy href={source.href} name={source.name} /></Blank>;
  if (!data) return <Blank title="Loading…" />;
  const unpack = async (own: boolean) => {
    setBusy(true);
    setSaid(null);
    try {
      const made = await client.request("code.unpack", { threadId, path, own });
      setSaid({ words: unpackedText(made), bad: false });
      reveal(made.path, made.folder);
    } catch (err) {
      setSaid({ words: plainError(err), bad: true });
    }
    setBusy(false);
  };
  const files = data.entries.filter((e) => !e.folder);
  const up = file ? () => setFile(null) : folder !== "" ? () => setFolder(folderOf(folder)) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        {up && <IconButton icon="back" label="Back" className="size-7!" onClick={up} />}
        <p className="min-w-32 flex-1 truncate px-1">{file?.path ?? (folder !== "" ? folder : `${(files.length + data.more).toLocaleString("en")} ${files.length + data.more === 1 ? "file" : "files"}, ${sizeText(files.reduce((n, f) => n + (f.sizeBytes ?? 0), 0))} unpacked`)}</p>
        {!locked && (
          <>
            <Button look="main" className="min-h-7!" disabled={busy} title={`Into a new folder “${unpackedName(path)}” beside it`} onClick={() => void unpack(true)}>{busy ? "Unpacking…" : "Unpack"}</Button>
            <Button className="min-h-7!" disabled={busy} title="Right beside the archive, without a new folder" onClick={() => void unpack(false)}>Unpack here</Button>
          </>
        )}
      </Bar>
      {said && <p role={said.bad ? "alert" : "status"} className={`border-b border-line px-3 py-2 text-sm ${said.bad ? "text-bad" : "text-quiet"}`}>{said.words}</p>}
      {file ? (
        <ViewFile key={file.path} client={client} threadId={threadId} path={file.path} source={{ name: nameOf(file.path), href: rawHref(threadId, path, version, file.path), sizeBytes: file.sizeBytes }} inside />
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto py-1 text-sm">
          {rows.slice(0, MOST).map((e) => (
            <li key={e.path}>
              <button type="button" onClick={() => (e.folder ? setFolder(e.path) : setFile(e))} className="flex min-h-7 w-full items-center gap-2 px-3 text-left hover:bg-hover pointer-coarse:min-h-10">
                {e.folder ? <Icon name="right" size={14} className="mx-px shrink-0 text-quiet" /> : <FileKind path={e.path} />}
                <span className="min-w-0 flex-1 truncate">{nameOf(e.path)}</span>
                {!e.folder && e.sizeBytes !== null && <span className="shrink-0 text-xs text-quiet tabular-nums">{sizeText(e.sizeBytes)}</span>}
              </button>
            </li>
          ))}
          {rows.length === 0 && <li className="px-3 py-2 text-quiet">There is nothing in here.</li>}
          {(rows.length > MOST || data.more > 0) && <li className="px-3 py-2 text-quiet">There is more than is listed here. Unpack it to see everything.</li>}
        </ul>
      )}
    </div>
  );
}

export const unpackedText = ({ path, folder, skipped }: { path: string; folder: boolean; skipped: number }): string =>
  `Unpacked: “${path}”${folder ? "" : " and what else was in it"}.${skipped > 0 ? ` ${skipped === 1 ? "1 thing was" : `${skipped} things were`} left out, because ${skipped === 1 ? "it" : "they"} could change files elsewhere or run programs.` : ""}`;
