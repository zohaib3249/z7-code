import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import type { RemoteFile } from "../../../../shared/servers.ts";
import { bytesText } from "../../logic/database/grid.ts";
import { ON_MAC } from "../../logic/os.ts";
import { type FileSort, filesShown, inFolder, isFolder, nameOf, parentOf, rightsText } from "../../logic/servers/view.ts";
import { dropped, picked as pickedFiles, sendAll, topNames, type Sent } from "../../logic/servers/upload.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Bones, Button, Dialog, ErrorText, IconButton, Menu, Popover, TextField, type MenuItem } from "../bits.tsx";
import { FileKind } from "../code/FileKind.tsx";
import { Confirm } from "../Confirm.tsx";
import { useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { later } from "../later.tsx";
import { Bar, doing, Find, SMALL, Table, useLive, type Column, type Say, type Sort } from "./parts.tsx";
import { Transfers } from "./Transfers.tsx";

/** The editor is by far the biggest part of the app. */
const TextEditor = later(() => import("./TextEditor.tsx").then((m) => m.TextEditor));

type Ask = { do: "folder" | "file" | "rename"; name: string } | { do: "copy" | "move"; names: string[] } | { do: "delete"; names: string[] } | { do: "mode"; files: RemoteFile[] } | { do: "upload"; all: Sent[]; there: string[] };
const nameKey = (f: RemoteFile) => f.name;
const HIDDEN = "z7:servers:hidden";
const dateText = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", ...(Date.now() - d.getTime() < 300 * 86_400_000 && { year: undefined, hour: "2-digit", minute: "2-digit" }) });
};

export function Files({ client, id, path, onPath, onTerminal, say }: { client: WsClient; id: string; /** Null = where one lands after signing in. */ path: string | null; onPath: (path: string) => void; onTerminal: (folder: string) => void; say: Say }) {
  const { data, error, busy, refresh } = useLive(client, "servers.folder", { id, path }, null);
  const here = data?.path ?? path ?? "/";
  const [typed, setTyped] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN) === "yes");
  const [sort, setSort] = useState<Sort>({ by: "name", down: false });
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [file, setFile] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [over, setOver] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const touch = matchMedia("(pointer: coarse)").matches;
  useEffect(() => {
    setPicked(new Set());
    setFind("");
    setTyped(null);
  }, [here]);
  const rows = useMemo(() => filesShown(data?.files ?? [], { find, hidden, by: sort.by as FileSort, down: sort.down }), [data, find, hidden, sort]);
  const chosen = rows.filter((f) => picked.has(f.name));
  const at = (name: string) => inFolder(here, name);

  const open = (f: RemoteFile) => {
    if (isFolder(f)) onPath(at(f.name));
    else if (f.kind === "file" || (f.kind === "link" && f.to === "file")) setFile(at(f.name));
    else say(f.kind === "link" ? "This link leads nowhere." : "This is not a file that can be opened.", true);
  };
  const download = (names: string[]) => void doing(say, () => client.request("servers.download", { id, paths: names.map(at) }));
  const send = (all: Sent[]) => {
    if (all.length === 0) return;
    const there = topNames(all).filter((n) => data?.files.some((f) => f.name === n));
    if (there.length > 0) setAsk({ do: "upload", all, there });
    else void upload(all, false);
  };
  const upload = async (all: Sent[], replace: boolean) => {
    await doing(say, () => sendAll(client, id, here, all, replace));
    refresh();
  };
  const items = (some: RemoteFile[]): MenuItem[] => {
    const names = some.map((f) => f.name);
    const one = some.length === 1 ? some[0]! : null;
    return [
      ...(one ? [{ text: "Open", onPick: () => open(one) }] : []),
      { text: "Download", onPick: () => download(names) },
      ...(one ? [{ text: "Rename", onPick: () => setAsk({ do: "rename", name: one.name }) }] : []),
      { text: "Copy to…", onPick: () => setAsk({ do: "copy", names }) },
      { text: "Move to…", onPick: () => setAsk({ do: "move", names }) },
      { text: "Change rights…", onPick: () => setAsk({ do: "mode", files: some }) },
      ...(one ? [{ text: "Copy its path", onPick: () => void navigator.clipboard.writeText(at(one.name)).then(() => say("Copied.")) }, ...(isFolder(one) ? [{ text: "Open a terminal there", onPick: () => onTerminal(at(one.name)) }] : [])] : []),
      { text: "Delete", tone: "bad", onPick: () => setAsk({ do: "delete", names }) },
    ];
  };
  const onKey = (e: KeyboardEvent, row: RemoteFile | undefined) => {
    const some = chosen.length > 0 ? chosen : row ? [row] : [];
    if (e.key === "Backspace" && !e.metaKey) here !== "/" && onPath(parentOf(here));
    // ⌘↑ as in the Finder, Alt+↑ as in File Explorer.
    else if (e.key === "ArrowUp" && (ON_MAC ? e.metaKey : e.altKey)) here !== "/" && onPath(parentOf(here));
    else if ((e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) && some.length > 0) setAsk({ do: "delete", names: some.map((f) => f.name) });
    else if (e.key === "F2" && some.length === 1) setAsk({ do: "rename", name: some[0]!.name });
    else return;
    e.preventDefault();
  };
  const columns: Column<RemoteFile>[] = [
    { id: "name", head: "Name", width: "minmax(0,1fr)", sort: true, cell: (f) => (
      <span className="flex items-center gap-2">
        <FileKind path={f.name} folder={isFolder(f)} />
        <span className="truncate">{f.name}</span>
        {f.kind === "link" && <span className="shrink-0 text-xs text-quiet">{f.to === null ? "broken link" : "link"}</span>}
      </span>
    ) },
    { id: "size", head: "Size", width: "76px", right: true, sort: true, cell: (f) => <span className="text-quiet">{isFolder(f) ? "" : bytesText(f.size)}</span> },
    { id: "at", head: "Changed", width: "112px", sort: true, from: 480, cell: (f) => <span className="text-quiet tabular-nums">{dateText(f.at)}</span> },
    { id: "mode", head: "Rights", width: "84px", from: 620, cell: (f) => <span className="font-mono text-xs text-quiet" title={(f.mode & 0o7777).toString(8)}>{rightsText(f.mode)}</span> },
    { id: "owner", head: "Owner", width: "96px", from: 760, cell: (f) => <span className="text-quiet" title={`Group ${f.group}`}>{f.owner}</span> },
  ];
  if (file !== null) return (
    <>
      <TextEditor client={client} id={id} path={file} onClose={() => (setFile(null), refresh())} onDownload={() => download([nameOf(file)])} say={say} />
      <Transfers client={client} id={id} />
    </>
  );
  const drag = {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => !(e.currentTarget as Element).contains(e.relatedTarget as Node | null) && setOver(false),
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(false);
      dropped(e.dataTransfer).then(send, () => say("What you dropped can’t be read. Try the button Upload.", true));
    },
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" {...drag}>
      <Bar>
        <IconButton icon="up" label="One folder up" disabled={here === "/"} onClick={() => onPath(parentOf(here))} className="size-7!" />
        <form className="flex min-w-40 flex-[2]" onSubmit={(e) => (e.preventDefault(), typed?.trim() && (typed.trim() === here ? refresh() : onPath(typed.trim())), setTyped(null))}>
          <TextField aria-label="Folder on the server" value={typed ?? here} onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped(null)} spellCheck={false} autoComplete="off" className="min-h-7! w-full font-mono text-xs! pointer-coarse:min-h-10!" />
        </form>
        <Find label="Search in this folder" value={find} onChange={setFind} className="min-w-28 flex-1" />
        <IconButton icon="refresh" label="Read the folder again" disabled={busy} onClick={refresh} className="size-7!" />
        <Menu label="New, and what to show" icon="more" items={[
          { text: "New file", onPick: () => setAsk({ do: "file", name: "" }) },
          { text: "New folder", onPick: () => setAsk({ do: "folder", name: "" }) },
          { text: "Upload a folder", onPick: () => folder.current?.click() },
          { text: hidden ? "Hide hidden files" : "Show hidden files", onPick: () => (setHidden(!hidden), localStorage.setItem(HIDDEN, hidden ? "" : "yes")) },
          { text: "Open a terminal here", onPick: () => onTerminal(here) },
        ]} />
        <Button className={SMALL} disabled={!data} onClick={() => files.current?.click()}>
          Upload
        </Button>
        <input ref={files} type="file" multiple hidden onChange={(e) => (e.target.files && send(pickedFiles(e.target.files)), (e.target.value = ""))} />
        <input ref={folder} type="file" hidden {...{ webkitdirectory: "" }} onChange={(e) => (e.target.files && send(pickedFiles(e.target.files)), (e.target.value = ""))} />
      </Bar>
      {error && (
        <div className="flex items-start gap-3 border-b border-line px-3 py-2">
          <div className="flex-1"><ErrorText>{error}</ErrorText></div>
          <Button className={SMALL} onClick={refresh}>Try again</Button>
        </div>
      )}
      {!data && !error && <Bones className="p-4" />}
      {data && (
        <Table label="Files" rows={rows} keyOf={nameKey} columns={columns} sort={sort} onSort={setSort} {...(!touch && { picked, onPick: setPicked })} onOpen={open} onKey={onKey}
          onMenu={(f, x, y) => (picked.has(f.name) || setPicked(new Set([f.name])), setMenu({ x, y }))}
          menu={(f) => <Menu label={`What to do with ${f.name}`} items={items([f])} />}
          empty={find ? "Nothing in this folder has this in its name." : data.files.length > 0 ? "Only hidden files are here." : "This folder is empty. Drop files here to upload them."} />
      )}
      {(chosen.length > 1 || data?.cut) && (
        <div className="flex min-h-9 shrink-0 items-center gap-2 border-t border-line px-3 text-sm">
          {chosen.length > 1 ? (
            <>
              <span className="flex-1 text-quiet">{chosen.length} picked</span>
              <Button className={SMALL} onClick={() => download(chosen.map(nameKey))}>Download</Button>
              <Button className={SMALL} onClick={() => setAsk({ do: "move", names: chosen.map(nameKey) })}>Move</Button>
              <Button className={SMALL} onClick={() => setAsk({ do: "delete", names: chosen.map(nameKey) })}>Delete</Button>
            </>
          ) : (
            <span className="text-quiet">Only the first {data!.files.length} are shown. Use the terminal to find the others.</span>
          )}
        </div>
      )}
      <Transfers client={client} id={id} />
      {over && <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-page/80 font-medium">Let go to upload to {here}</div>}
      {menu && chosen.length > 0 && <Popover label="These files" items={items(chosen)} at={menu} onClose={() => setMenu(null)} />}
      {ask && <AskDialog client={client} id={id} here={here} ask={ask} onUpload={upload} say={say} onClose={() => setAsk(null)} onDone={(made) => (refresh(), made && setPicked(new Set([made])))} />}
    </div>
  );
}

const some = (names: readonly string[]) => (names.length === 1 ? `“${names[0]}”` : `these ${names.length}`);

function AskDialog({ client, id, here, ask, onUpload, say, onClose, onDone }: { client: WsClient; id: string; here: string; ask: Ask; onUpload: (all: Sent[], replace: boolean) => Promise<void>; say: Say; onClose: () => void; onDone: (made?: string) => void }) {
  const once = useOnce();
  const [text, setText] = useState(ask.do === "copy" || ask.do === "move" ? here : ask.do === "mode" ? (ask.files[0]!.mode & 0o777).toString(8).padStart(3, "0") : "name" in ask ? ask.name : "");
  const at = (name: string) => inFolder(here, name);
  if (ask.do === "delete")
    return (
      <Confirm title={`Delete ${some(ask.names)}?`} yes="Delete" work={() => client.request("servers.files", { id, task: { do: "delete", paths: ask.names.map(at) } })} then={() => (say("Deleted."), onDone())} onClose={onClose}>
        <p>Deleted on the server at once, folders with all that is in them. There is no trash to bring it back from.</p>
        {ask.names.length > 1 && <p className="mt-2 text-sm text-quiet">{ask.names.slice(0, 8).join(", ")}{ask.names.length > 8 ? ` and ${ask.names.length - 8} more` : ""}</p>}
      </Confirm>
    );
  if (ask.do === "upload")
    return (
      <Confirm title="Replace what is there?" yes="Replace" work={async () => void onUpload(ask.all, true)} onClose={onClose}>
        {some(ask.there)} {ask.there.length === 1 ? "is" : "are"} in this folder already. Files with the same name are written over.
      </Confirm>
    );
  const TITLE = { file: "New file", folder: "New folder", rename: "Rename", copy: "Copy to", move: "Move to", mode: "Change rights" };
  const YES = { file: "Make it", folder: "Make it", rename: "Rename", copy: "Copy", move: "Move", mode: "Change" };
  const mode = parseInt(text, 8);
  const named = ask.do === "file" || ask.do === "folder" || ask.do === "rename";
  const fine = ask.do === "mode" ? /^[0-7]{3,4}$/.test(text) : text.trim() !== "" && !(named && text.includes("/"));
  const work = async () => {
    const task = ask.do === "mode" ? { do: "mode" as const, paths: ask.files.map((f) => at(f.name)), mode } : ask.do === "rename" ? { do: "rename" as const, path: at(ask.name), to: at(text) } : ask.do === "copy" || ask.do === "move" ? { do: ask.do, paths: ask.names.map(at), to: text.trim() } : { do: ask.do, path: at(text) };
    await client.request("servers.files", { id, task });
    onDone(named ? text : undefined);
    onClose();
  };
  return (
    <Dialog title={TITLE[ask.do]} onClose={onClose}>
      <form className="flex flex-col gap-4 p-4" onSubmit={(e) => (e.preventDefault(), fine && once.run(work))}>
        {ask.do === "mode" ? (
          <>
            <table className="self-start text-sm">
              <thead>
                <tr className="text-left text-xs text-quiet">
                  <th />
                  {["Read", "Write", "Run or enter"].map((h) => <th key={h} className="px-3 pb-1 font-normal">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {[["Owner", 6], ["Group", 3], ["Others", 0]].map(([who, n]) => (
                  <tr key={who}>
                    <th scope="row" className="py-1 pr-3 text-left font-normal">{who}</th>
                    {[4, 2, 1].map((bit) => {
                      const flag = bit << (n as number);
                      return (
                        <td key={bit} className="px-3">
                          <input type="checkbox" aria-label={`${who}: ${{ 4: "read", 2: "write", 1: "run or enter" }[bit]}`} checked={(mode & flag) !== 0} onChange={() => setText(((mode || 0) ^ flag).toString(8).padStart(3, "0"))} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <label className="flex items-center gap-3 text-sm text-quiet">
              As a number
              <TextField aria-label="Rights as a number" value={text} onChange={(e) => setText(e.target.value.replace(/[^0-7]/g, "").slice(0, 4))} className="w-20 font-mono text-sm!" />
            </label>
          </>
        ) : (
          <label className="flex flex-col gap-1.5 text-sm text-quiet">
            {"names" in ask ? `Folder on the server for ${some(ask.names)}` : "Name"}
            <TextField autoFocus value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.setSelectionRange(0, named && text.lastIndexOf(".") > 0 ? text.lastIndexOf(".") : text.length)} spellCheck={false} autoComplete="off" className="font-mono text-sm!" />
          </label>
        )}
        <ErrorText>{once.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={!fine || once.busy}>
            {once.busy ? "One moment…" : YES[ask.do]}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
