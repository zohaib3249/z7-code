import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import type { ChangedFile, FileRow, WorkFile } from "../../../../shared/protocol.ts";
import { bring, HELD, type Held, heldIn, hold, nowHeld } from "../../logic/bring.ts";
import { plainError } from "../../logic/errors.ts";
import { dropped, picked as chosen, type Sent } from "../../logic/servers/upload.ts";
import { type Count, countText } from "../../logic/language.ts";
import { folderOf, movedTo, nameOf, onScreen, pathIn, treeLines, type FileTree, type Naming } from "../../logic/tree.ts";
import { isArchive, rawHref, unpackedName } from "../../logic/viewer.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, IconButton, Popover, type MenuItem } from "../bits.tsx";
import { useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { FileKind } from "./FileKind.tsx";
import { unpackedText } from "./view/Archive.tsx";

/** A finger needs more room than a pointer. */
const ROW = matchMedia("(pointer: coarse)").matches ? 36 : 24;
const STEP = 12;
/** Where the arrow of the first level stands. */
const EDGE = 10;
export const KIND = { new: "New", deleted: "Deleted", moved: "Moved", changed: "Changed" };
export const TONE = { new: "text-good", deleted: "text-bad", moved: "text-accent", changed: "text-ask" };
/** What is not committed of a file. */
export const gitKind = (f: WorkFile | undefined): ChangedFile["kind"] | null => f?.now ?? f?.staged ?? null;
const DRAG = "application/x-z7-path";

export interface TreeProps {
  client: WsClient;
  threadId: string;
  tree: FileTree;
  /** Different from the last commit. */
  git: ReadonlyMap<string, WorkFile>;
  /** Different from where the branch started, committed or not. */
  kinds: ReadonlyMap<string, ChangedFile["kind"]>;
  /** What is wrong in each file, and in each folder all of it together. */
  problems: ReadonlyMap<string, Count>;
  /** Text in the editor that is not saved. */
  unsaved: ReadonlySet<string>;
  file: string | null;
  /** The archive: only to look at. */
  locked: boolean;
  /** `look` = only until the next one is looked at; `keep` = to work in it. */
  open: (path: string, how: "look" | "keep") => void;
  /** Go to this one in the list. A new object goes there again. */
  asked: { path: string; isFolder: boolean } | null;
  onMoved: (from: string, to: string) => void;
  /** Said at the bottom of the page. */
  say: (words: string, bad?: boolean) => void;
}

function foldersOf(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths) for (let f = folderOf(path); f !== "" && !folders.has(f); f = folderOf(f)) folders.add(f);
  return folders;
}

/** The files of the branch, with everything that can be done to them. */
export function Tree({ client, threadId, tree, git, kinds, problems, unsaved, file, locked, open, asked, onMoved, say }: TreeProps) {
  const state = useSyncExternalStore(tree.onChange, tree.getState);
  const connected = useConnection(client) === "open";
  const [naming, setNaming] = useState<Naming | null>(null);
  const [picked, setPicked] = useState<string | null>(file);
  const [menu, setMenu] = useState<{ row: FileRow | null; x: number; y: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [seen, setSeen] = useState({ top: 0, height: 600 });
  const area = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => treeLines(state.folders, state.open, naming), [state, naming]);
  const changedIn = useMemo(() => foldersOf([...git.keys(), ...unsaved]), [git, unsaved]);
  const branchIn = useMemo(() => foldersOf(kinds.keys()), [kinds]);
  const canChange = connected && !locked;

  useLayoutEffect(() => {
    const el = area.current!;
    const watcher = new ResizeObserver(() => el.clientHeight > 0 && setSeen({ top: el.scrollTop, height: el.clientHeight }));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);

  const show = (key: string) => {
    const at = lines.findIndex((l) => l.key === key);
    const el = area.current!;
    if (at < 0) return false;
    if (at * ROW < el.scrollTop) el.scrollTop = at * ROW;
    else if ((at + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (at + 1) * ROW - el.clientHeight;
    return true;
  };
  // The open file is always to be seen in the list.
  const toShow = useRef<string | null>(null);
  useEffect(() => {
    if (file === null) return;
    tree.reveal(file);
    setPicked(file);
    toShow.current = file;
  }, [file, tree]);
  useEffect(() => {
    if (!asked) return;
    tree.reveal(asked.isFolder ? pathIn(asked.path, "x") : asked.path);
    setPicked(asked.path);
    toShow.current = asked.path;
    area.current?.focus();
  }, [asked, tree]);
  useEffect(() => {
    if (toShow.current !== null && show(toShow.current)) toShow.current = null;
  });

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      return true;
    } catch (err) {
      say(plainError(err), true);
      return false;
    }
  };
  const move = (from: string, to: string) =>
    act(async () => {
      await client.request("code.move", { threadId, from, to });
      tree.moved(from, to);
      onMoved(from, to);
      setPicked(to);
      tree.refresh();
    });
  const startNew = (kind: "file" | "folder", folder: string) => {
    if (folder !== "") {
      tree.reveal(pathIn(folder, "x"));
    }
    setNaming({ folder, kind, old: null });
    toShow.current = ":new";
  };
  /** Null = it worked. */
  const finish = async (name: string): Promise<string | null> => {
    const { folder, kind, old } = naming!;
    const path = pathIn(folder, name.trim().replace(/\/+$/, ""));
    if (name.trim() === "" || path === old) return setNaming(null), null;
    try {
      if (old === null) {
        await client.request("code.create", { threadId, path, kind });
        tree.reveal(kind === "folder" ? `${path}/x` : path);
        tree.refresh();
        setPicked(path);
        toShow.current = path;
        if (kind === "file") {
          setNaming(null);
          open(path, "keep");
          return null;
        }
      } else {
        await client.request("code.move", { threadId, from: old, to: path });
        tree.moved(old, path);
        onMoved(old, path);
        setPicked(path);
        tree.refresh();
      }
    } catch (err) {
      return plainError(err);
    }
    setNaming(null);
    area.current?.focus();
    return null;
  };
  const toTrash = (path: string, sure = false) => {
    const lost = [...unsaved].filter((u) => movedTo(u, path, path) !== null);
    if (lost.length > 0 && !sure) return setAsking(path);
    setAsking(null);
    void act(async () => {
      await client.request("code.trash", { threadId, path });
      tree.toggle(path, false);
      tree.refresh();
      say(`“${nameOf(path)}” is in the Trash. You can put it back from there.`);
    });
  };
  const copyPath = (path: string) =>
    navigator.clipboard.writeText(path).then(
      () => say("The path is copied."),
      () => say("The browser did not let the path be copied. Allow it for this page, then try again.", true),
    );
  const unpack = (path: string, own: boolean) => {
    say(`Unpacking “${nameOf(path)}”…`);
    void act(async () => {
      const made = await client.request("code.unpack", { threadId, path, own });
      tree.refresh();
      tree.reveal(made.folder ? pathIn(made.path, "x") : made.path);
      setPicked(made.path);
      toShow.current = made.path;
      say(unpackedText(made));
    });
  };
  /** A file stands for the folder it is in. */
  const placeOf = (row: FileRow | null) => (row === null ? "" : row.kind === "folder" ? row.path : folderOf(row.path));
  const goTo = (path: string) => {
    tree.refresh();
    tree.reveal(path);
    setPicked(path);
    toShow.current = path;
  };
  const copyTo = (from: Held, into: string) =>
    act(async () => {
      const { path } = await client.request("code.copy", { threadId, from: from.threadId, path: from.path, into });
      goTo(path);
      say(`“${nameOf(path)}” is copied here.`);
    });
  const putHere = async (what: Held, into: string) => {
    if (!what.cut || what.threadId !== threadId) return void copyTo(what, into);
    const to = pathIn(into, nameOf(what.path));
    if (to === what.path) return say(`“${nameOf(to)}” is already in this folder.`);
    if (await move(what.path, to)) hold(null);
  };
  /** Files of this computer. */
  const add = (into: string, files: Sent[] | Promise<Sent[]>) => {
    say("Adding files…");
    void act(async () => {
      const made = await bring(client, threadId, into, await files, (done, of) => of > 1 && done < of && say(`Adding files: ${done} of ${of}…`)).finally(() => tree.refresh());
      goTo(made[0]!);
      say(made.length === 1 ? `“${nameOf(made[0]!)}” is added.` : `${made.length} files and folders are added.`);
    });
  };
  const choose = (into: string, folder: boolean) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.webkitdirectory = folder;
    input.onchange = () => input.files && add(into, chosen(input.files));
    input.click();
  };
  const take = (row: FileRow, cut: boolean): Held => {
    const what: Held = { threadId, path: row.path, cut };
    hold(what);
    say(cut ? `“${row.name}” moves when you paste it into another folder.` : `“${row.name}” is copied. Pick a folder and paste it.`);
    return what;
  };
  /** By a key or our menu: a browser says "copy" itself only where text is marked. The path tells later that nothing else was copied since. */
  const takeNow = (row: FileRow, cut: boolean) => {
    take(row, cut);
    void navigator.clipboard?.writeText(row.path).catch(() => {});
  };
  /** From the menu of the app. */
  const onCopy = (e: ClipboardEvent, cut: boolean) => {
    if (e.target instanceof HTMLInputElement || !pickedRow || (cut && !canChange)) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", pickedRow.path);
    e.clipboardData.setData(HELD, JSON.stringify(take(pickedRow, cut)));
  };
  const onPaste = (e: ClipboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    if (!canChange) return say(locked ? "This chat is in the archive. Bring it back to change its files." : "There is no connection right now. Paste it again when it is back.", true);
    const data = e.clipboardData;
    const what = heldIn(data.getData(HELD)) ?? (nowHeld()?.path === data.getData("text/plain") ? nowHeld() : null);
    // Cut and already pasted once.
    if (what?.cut && nowHeld() === null) return say("This was already moved. Copy or cut something again.");
    if (what) return void putHere(what, placeOf(pickedRow));
    if ([...data.items].some((i) => i.kind === "file")) return add(placeOf(pickedRow), dropped(data));
    say("There is no file to paste. Copy a file or folder first, here or in another program.");
  };
  const saveCopy = (path: string) => {
    const link = document.createElement("a");
    link.href = rawHref(threadId, path);
    link.download = nameOf(path);
    link.click();
  };
  const itemsFor = (row: FileRow | null): MenuItem[] => {
    const into = placeOf(row);
    const what = nowHeld();
    return [
      ...(row?.kind === "file" && canChange && isArchive(row.path)
        ? [
            { text: `Unpack into “${unpackedName(row.path)}”`, onPick: () => unpack(row.path, true) },
            { text: "Unpack here", onPick: () => unpack(row.path, false) },
          ]
        : []),
      ...(canChange
        ? [
            { text: "New file", onPick: () => startNew("file", into) },
            { text: "New folder", onPick: () => startNew("folder", into) },
            { text: "Add files from this computer…", onPick: () => choose(into, false) },
            { text: "Add a folder from this computer…", onPick: () => choose(into, true) },
          ]
        : []),
      ...(row ? [{ text: "Copy", onPick: () => takeNow(row, false) }] : []),
      ...(row && canChange ? [{ text: "Cut", onPick: () => takeNow(row, true) }] : []),
      ...(what && canChange ? [{ text: `Paste “${nameOf(what.path)}”`, onPick: () => void putHere(what, into) }] : []),
      ...(row && canChange
        ? [
            { text: "Rename", onPick: () => setNaming({ folder: folderOf(row.path), kind: row.kind, old: row.path }) },
            {
              text: "Duplicate",
              onPick: () =>
                void act(async () => {
                  const { path } = await client.request("code.duplicate", { threadId, path: row.path });
                  tree.refresh();
                  setPicked(path);
                  toShow.current = path;
                }),
            },
          ]
        : []),
      ...(row?.kind === "file" && !row.secret ? [{ text: "Save a copy", onPick: () => saveCopy(row.path) }] : []),
      ...(row ? [{ text: "Copy path", onPick: () => void copyPath(row.path) }] : []),
      ...(row && canChange ? [{ text: "Move to the Trash", tone: "bad" as const, onPick: () => toTrash(row.path) }] : []),
    ];
  };

  const rows = lines.filter((l) => l.kind === "row");
  const at = rows.findIndex((l) => l.key === picked);
  const pickedRow = rows[at]?.row ?? null;
  const pick = (i: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!next) return;
    setPicked(next.key);
    show(next.key);
  };
  const use = (row: FileRow, how: "look" | "keep") => (row.kind === "folder" ? tree.toggle(row.path) : open(row.path, how));
  /** Letters typed quickly one after the other go to the next name that begins with them. */
  const typed = useRef({ words: "", at: 0 });
  const seek = (letter: string) => {
    const now = Date.now();
    const words = (now - typed.current.at < 700 ? typed.current.words : "") + letter.toLowerCase();
    typed.current = { words, at: now };
    const from = words.length === 1 ? at + 1 : Math.max(0, at);
    const found = rows.findIndex((_, i) => rows[(from + i) % rows.length]!.row.name.toLowerCase().startsWith(words));
    if (found >= 0) pick((from + found) % rows.length);
  };
  const page = Math.max(1, Math.floor(seen.height / ROW) - 1);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const isOpen = pickedRow !== null && state.open.has(pickedRow.path);
    if (e.key === "ArrowDown" && !e.metaKey) pick(at + 1);
    else if (e.key === "PageDown") pick(at + page);
    else if (e.key === "PageUp") pick(at - page);
    else if (e.key === "ArrowUp" && !e.metaKey) pick(at < 0 ? 0 : at - 1);
    else if (e.key === "Home" || e.key === "ArrowUp") pick(0);
    else if (e.key === "End" || (e.key === "ArrowDown" && !pickedRow)) pick(rows.length - 1);
    else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) seek(e.key);
    else if (!pickedRow) return;
    else if (e.key === "c" && (e.metaKey || e.ctrlKey)) takeNow(pickedRow, false);
    else if (e.key === "x" && (e.metaKey || e.ctrlKey) && canChange) takeNow(pickedRow, true);
    else if (e.key === "ArrowRight" && pickedRow.kind === "folder") (isOpen ? pick(at + 1) : tree.toggle(pickedRow.path, true));
    else if (e.key === "ArrowLeft") (isOpen ? tree.toggle(pickedRow.path, false) : pick(rows.findIndex((l) => l.key === folderOf(pickedRow.path)) >= 0 ? rows.findIndex((l) => l.key === folderOf(pickedRow.path)) : at));
    else if (e.key === "Enter" || (e.key === "ArrowDown" && e.metaKey)) use(pickedRow, "keep");
    else if (e.key === " ") use(pickedRow, "look");
    else if (e.key === "F2" && canChange) setNaming({ folder: folderOf(pickedRow.path), kind: pickedRow.kind, old: pickedRow.path });
    else if ((e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) && canChange) toTrash(pickedRow.path);
    else return;
    e.preventDefault();
  };

  /** A file stands for the folder it is in. */
  const target = (e: DragEvent) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-folder]");
    return el?.dataset.folder ?? "";
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const from = e.dataTransfer.getData(DRAG);
    const into = target(e);
    if (from === "") return canChange && add(into, dropped(e.dataTransfer));
    if (e.altKey) return void copyTo({ threadId, path: from, cut: false }, into);
    const to = pathIn(into, nameOf(from));
    if (to !== from) void move(from, to);
  };

  const [first, last] = onScreen(lines.length, ROW, seen.top, seen.height);
  const line = (l: (typeof lines)[number]) => {
    // One line for every folder it is in.
    const pad = { height: ROW, paddingLeft: EDGE + l.depth * STEP, backgroundImage: `repeating-linear-gradient(to right, var(--color-line) 0 1px, transparent 1px ${STEP}px)`, backgroundRepeat: "no-repeat", backgroundPosition: `${EDGE + 7}px 0`, backgroundSize: `${l.depth * STEP}px 100%` };
    if (l.kind === "name") return <NameBox key={l.key} naming={l.naming} pad={pad} finish={finish} cancel={() => setNaming(null)} />;
    if (l.kind === "note")
      return (
        <p key={l.key} style={pad} className={`flex items-center truncate pr-2 text-xs ${l.bad ? "text-bad" : "text-quiet"}`} title={l.text}>
          <span className="truncate pl-5">{l.text}</span>
        </p>
      );
    if (l.kind === "more")
      return (
        <button key={l.key} type="button" style={pad} onClick={() => tree.showAll(l.folder)} className="flex w-full items-center pr-2 text-left text-xs text-quiet underline underline-offset-2 hover:text-ink">
          <span className="pl-5">Show {l.count.toLocaleString("en")} more</span>
        </button>
      );
    const { row } = l;
    const isFolder = row.kind === "folder";
    const now = gitKind(git.get(row.path));
    const before = now === null ? kinds.get(row.path) : undefined;
    const dot = isFolder ? (l.open ? null : problems.get(row.path)?.errors ? "bg-bad" : changedIn.has(row.path) ? "bg-ask" : branchIn.has(row.path) ? "bg-quiet/50" : null) : unsaved.has(row.path) ? "bg-ink" : null;
    const wrong = problems.get(row.path);
    const isOver = over !== null && over !== "" && (row.path === over || row.path.startsWith(`${over}/`));
    const about = [row.path, now && KIND[now].toLowerCase(), before && `${KIND[before].toLowerCase()} in this branch, committed`, unsaved.has(row.path) && "not saved", wrong && countText(wrong)];
    return (
      <div
        key={l.key}
        id={`tree:${row.path}`}
        role="treeitem"
        aria-level={l.depth + 1}
        aria-selected={picked === row.path}
        {...(isFolder ? { "aria-expanded": l.open } : {})}
        data-folder={isFolder ? row.path : folderOf(row.path)}
        draggable={canChange}
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG, row.path);
          e.dataTransfer.effectAllowed = "copyMove";
        }}
        onClick={() => {
          setPicked(row.path);
          use(row, "look");
        }}
        onDoubleClick={() => !isFolder && open(row.path, "keep")}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setPicked(row.path);
          setMenu({ row, x: e.clientX, y: e.clientY });
        }}
        title={about.filter(Boolean).join(", ")}
        style={pad}
        className={`group flex cursor-pointer items-center gap-1.5 pr-2 text-sm select-none ${isOver ? "bg-hover" : file === row.path ? "bg-picked" : picked === row.path ? "bg-hover" : "hover:bg-hover"} ${picked === row.path ? "group-focus-visible/tree:outline-1 group-focus-visible/tree:-outline-offset-1 group-focus-visible/tree:outline-accent" : ""} ${row.ignored ? "opacity-60" : ""}`}
      >
        {isFolder ? <Icon name="right" size={14} className={`shrink-0 text-quiet transition-transform duration-100 ${l.open ? "rotate-90" : ""}`} /> : <span aria-hidden className="w-3.5 shrink-0" />}
        {row.secret ? <Icon name="lock" size={14} className="mx-px shrink-0 text-quiet" /> : <FileKind path={row.path} folder={isFolder} open={isFolder && l.open} />}
        <span className={`min-w-0 flex-1 truncate ${wrong?.errors ? "text-bad" : now ? TONE[now] : ""}`}>{row.name}</span>
        {wrong && !isFolder && <span className={`shrink-0 text-xs tabular-nums group-hover:hidden ${wrong.errors > 0 ? "text-bad" : "text-ask"}`}>{Math.min(99, wrong.errors + wrong.warnings)}</span>}
        {dot && <span className={`mr-[3px] size-1.5 shrink-0 rounded-full ${dot}`} />}
        {!isFolder && (now ?? before) && <span className={`w-3 shrink-0 text-center text-xs group-hover:hidden ${now ? TONE[now] : "text-quiet"}`}>{KIND[(now ?? before)!].charAt(0)}</span>}
        <button
          type="button"
          tabIndex={-1}
          aria-label={`More for ${row.name}`}
          title="More"
          onClick={(e: MouseEvent) => {
            e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            setPicked(row.path);
            setMenu({ row, x: box.left, y: box.bottom });
          }}
          className="-mr-1 hidden size-5 shrink-0 items-center justify-center rounded-md text-quiet group-hover:flex hover:text-ink pointer-coarse:flex pointer-coarse:size-8"
        >
          <Icon name="more" size={14} />
        </button>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
        <h2 className="flex-1 text-sm font-medium">Files</h2>
        {canChange && <IconButton icon="newFile" label="New file" className="size-7!" onClick={() => startNew("file", pickedRow ? (pickedRow.kind === "folder" ? pickedRow.path : folderOf(pickedRow.path)) : "")} />}
        {canChange && <IconButton icon="newFolder" label="New folder" className="size-7!" onClick={() => startNew("folder", pickedRow ? (pickedRow.kind === "folder" ? pickedRow.path : folderOf(pickedRow.path)) : "")} />}
        <IconButton icon="foldAll" label="Close all folders" className="size-7!" onClick={() => tree.foldAll()} />
      </div>
      <div
        ref={area}
        role="tree"
        aria-label="Files of this branch"
        aria-activedescendant={picked === null ? undefined : `tree:${picked}`}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={(e) => setSeen({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ row: null, x: e.clientX, y: e.clientY });
        }}
        onDragOver={(e) => {
          const ours = e.dataTransfer.types.includes(DRAG);
          if (!ours && !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          if (!canChange) return void (e.dataTransfer.dropEffect = "none");
          e.dataTransfer.dropEffect = ours && !e.altKey ? "move" : "copy";
          setOver(target(e));
        }}
        onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setOver(null)}
        onDrop={onDrop}
        onCopy={(e) => onCopy(e, false)}
        onCut={(e) => onCopy(e, true)}
        onPaste={onPaste}
        className={`group/tree min-h-0 flex-1 overflow-y-auto pb-6 outline-none ${over === "" ? "bg-hover/40" : ""}`}
      >
        <div style={{ height: lines.length * ROW }}>
          <div style={{ transform: `translateY(${first * ROW}px)` }}>{lines.slice(first, last).map(line)}</div>
        </div>
        {lines.length === 0 && <p className="p-2 text-sm text-quiet">This repo has no files yet.</p>}
      </div>
      {(state.ignored || (state.folders.get("")?.view?.hidden ?? 0) > 0) && (
        <label className="flex min-h-8 items-center gap-2 border-t border-line px-3 text-xs text-quiet">
          <input type="checkbox" checked={state.ignored} onChange={(e) => tree.showIgnored(e.target.checked)} />
          Show files git leaves out, like installed packages
        </label>
      )}
      {menu && itemsFor(menu.row).length > 0 && <Popover label={menu.row ? `What to do with ${menu.row.name}` : "What to do here"} items={itemsFor(menu.row)} at={menu} onClose={() => setMenu(null)} />}
      {asking !== null && (
        <Dialog title="There is text you have not saved" onClose={() => setAsking(null)}>
          <div className="flex flex-col gap-3 p-4">
            <p>“{nameOf(asking)}” goes to the Trash as it was last saved. What you wrote since then is lost.</p>
            <div className="flex gap-2">
              <Button look="main" onClick={() => toTrash(asking, true)}>
                Move to the Trash
              </Button>
              <Button onClick={() => setAsking(null)}>Keep it</Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function NameBox({ naming, pad, finish, cancel }: { naming: Naming; pad: CSSProperties; finish: (name: string) => Promise<string | null>; cancel: () => void }) {
  const box = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(naming.old === null ? "" : nameOf(naming.old));
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    const el = box.current!;
    el.focus();
    // The ending mostly stays.
    const dot = el.value.lastIndexOf(".");
    el.setSelectionRange(0, naming.kind === "file" && dot > 0 ? dot : el.value.length);
  }, [naming]);
  const go = async () => {
    if (busy.current) return;
    busy.current = true;
    const problem = await finish(name);
    busy.current = false;
    setError(problem);
    if (problem) box.current?.focus();
  };
  return (
    <div style={pad} className="relative z-10 flex items-center gap-1.5 pr-1.5">
      {naming.kind === "folder" ? <Icon name="right" size={14} className="shrink-0 text-quiet" /> : <span aria-hidden className="w-3.5 shrink-0" />}
      <FileKind path={name} folder={naming.kind === "folder"} />
      <input
        ref={box}
        aria-label={naming.old === null ? `Name of the new ${naming.kind}` : `New name for ${nameOf(naming.old)}`}
        value={name}
        placeholder={naming.kind === "folder" ? "Name of the folder" : "Name, or folder/name"}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        onChange={(e) => {
          setName(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void go();
          if (e.key === "Escape") cancel();
        }}
        onBlur={() => !busy.current && (error || name.trim() === "" ? cancel() : void go())}
        className="h-[calc(100%-2px)] min-w-0 flex-1 rounded-sm border border-accent bg-page px-1 text-sm outline-none placeholder:text-quiet"
      />
      {error && (
        <p role="alert" className="absolute top-full right-1 left-6 rounded-md border border-edge bg-float p-2 text-xs text-bad shadow-float">
          {error}
        </p>
      )}
    </div>
  );
}
