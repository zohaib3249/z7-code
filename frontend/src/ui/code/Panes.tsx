import { withKeys } from "../../logic/keys.ts";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { WorkFile } from "../../../../shared/protocol.ts";
import { sizeText } from "../../logic/artifacts.ts";
import { tabNames, type Desk, type DeskState, type Doc, type Group } from "../../logic/desk.ts";
import type { Problem } from "../../../../shared/language.ts";
import { type Count, countText } from "../../logic/language.ts";
import { nameOf } from "../../logic/tree.ts";
import { rawHref, viewerOf } from "../../logic/viewer.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { Outside } from "./outside.ts";
import { Blank, Button, Dialog, ErrorText, IconButton, Popover, type MenuItem } from "../bits.tsx";
import { CodeView } from "../chat/CodeView.tsx";
import { Icon } from "../icons.tsx";
import type { Lines } from "./ChangeThis.tsx";
import type { Command } from "./commands.ts";
import { TextFile } from "./editor.ts";
import { FileKind } from "./FileKind.tsx";
import { gitKind, KIND, TONE } from "./Tree.tsx";
import type { monaco } from "./monaco.ts";
import { SaveCopy } from "./view/parts.tsx";
import { ViewFile } from "./view/View.tsx";
import Archive from "./view/Archive.tsx";

const CLOSED = {
  binary: ["This file has no text", "It is made for a program, not for reading."],
  secret: ["This file is kept closed", "It may hold passwords or keys. Open it in your own editor if you need it."],
  outside: ["This leads out of the repo", "It is a link to something outside this chat's copy, so it is not opened here."],
  gone: ["This file is gone", "It was deleted or moved. Pick another one in the list."],
  folder: ["This is a folder", "Open it in the list to see what is inside."],
};

const DRAG = "application/x-z7-tab";

export interface PaneTools {
  /** A file or marked lines of it, for the chat. Not there for files with passwords. */
  ask: (path: string, lines: Lines | null) => void;
  change: (path: string, lines: Lines | null) => void;
  client: WsClient;
  /** What is different from the last commit. */
  compare: (path: string) => void;
  /** Show it in the list; a folder is opened there. */
  reveal: (path: string, isFolder: boolean) => void;
  /** The editor of each side, while there is one. */
  editors: Map<number, monaco.editor.IStandaloneCodeEditor>;
  /** Closes files of a side, asking about what is not saved. */
  closers: Map<number, (paths: readonly string[]) => void>;
  /** The line at the bottom of the page, for what there is to say about the open file. */
  status: HTMLElement | null;
  outside: Outside;
  /** What is wrong in each file. */
  problems: ReadonlyMap<string, Count>;
  /** Of an open file, as it is right now; null = it is not looked at any more. */
  found: (path: string, list: readonly Problem[]) => void;
  /** Said at the bottom of the page. */
  say: (words: string, bad?: boolean) => void;
  /** Runs something of a file in the terminal below. Null = there is none for this chat. */
  play: ((path: string, id: string) => Promise<void>) | null;
  /** All problems, in the list. */
  showProblems: () => void;
  /** Offered while no file is open. */
  starts: Command[];
}

/** The folders on the way to a file and what the cursor is in, all to press. `end` = what can be done with it. */
export function PathLine({ path, reveal, symbols = [], end }: { path: string; reveal: PaneTools["reveal"]; symbols?: { name: string; go: () => void }[]; end?: ReactNode }) {
  const parts = path.split("/");
  const step = "h-full shrink-0 truncate px-1 hover:text-ink";
  const then = <Icon name="right" size={10} className="shrink-0 opacity-60" />;
  return (
    <div className="flex h-6.5 shrink-0 items-center bg-page pr-2 pl-2.5 text-xs text-quiet pointer-coarse:h-9">
      <nav aria-label="Where this file is" ref={(el) => void (el && (el.scrollLeft = el.scrollWidth))} className="flex h-full min-w-0 flex-1 items-center overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
        {parts.map((part, i) => (
          <Fragment key={i}>
            {i > 0 && then}
            {i === parts.length - 1 && <FileKind path={path} className="scale-[.85]" />}
            <button type="button" title={i === parts.length - 1 ? "Show it in the list of files" : "Show this folder in the list of files"} onClick={() => reveal(parts.slice(0, i + 1).join("/"), i < parts.length - 1)} className={step}>
              {part}
            </button>
          </Fragment>
        ))}
        {symbols.map((s, i) => (
          <Fragment key={`:${i}`}>
            {then}
            <button type="button" title={`Go to the beginning of ${s.name}`} onClick={s.go} className={`${step} max-w-60 font-mono`}>
              {s.name}
            </button>
          </Fragment>
        ))}
      </nav>
      {end && <div className="ml-2 flex h-full shrink-0 items-center">{end}</div>}
    </div>
  );
}

/** One side of the editor: its open files as tabs, and the one that is looked at. */
export function Pane({ desk, threadId, group, at, focused, docs, unsaved, git, split, back, archived, tools, openHistory }: { desk: Desk; threadId: string; group: Group; at: number; focused: boolean; docs: ReadonlyMap<string, Doc>; unsaved: ReadonlySet<string>; git: ReadonlyMap<string, WorkFile>; /** Null = no room, or two are there. */ split: (() => void) | null; back: (() => void) | null; archived: boolean; tools: PaneTools; openHistory: (path: string) => void }) {
  const { active } = group;
  const doc = useCalm(active, active === null ? undefined : docs.get(active));
  const [asking, setAsking] = useState<string[] | null>(null);
  const [menu, setMenu] = useState<{ path: string; x: number; y: number; items?: MenuItem[] } | null>(null);
  const names = useMemo(() => tabNames(group.tabs), [group.tabs]);
  const close = useCallback(
    (paths: readonly string[]) => {
      const ask = paths.filter((p) => desk.getState().unsaved.has(p) && desk.isLast(p));
      for (const p of paths) if (!ask.includes(p)) desk.close(p, at);
      if (ask.length > 0) setAsking(ask);
    },
    [desk, at],
  );
  useEffect(() => {
    tools.closers.set(at, close);
    return () => void tools.closers.delete(at);
  }, [tools.closers, at, close]);
  /** Where the tab that is held would go: before this one; "" = at the end. */
  const [spot, setSpot] = useState<string | null>(null);
  const drop = (e: DragEvent) => {
    setSpot(null);
    const held = e.dataTransfer.getData(DRAG);
    if (!held) return;
    e.preventDefault();
    e.stopPropagation();
    const { path, from } = JSON.parse(held) as { path: string; from: number };
    desk.moveTab(path, from, at, spot === "" ? null : spot);
  };
  const over = (e: DragEvent<HTMLElement>, i: number | null) => {
    if (!e.dataTransfer.types.includes(DRAG)) return;
    e.preventDefault();
    e.stopPropagation();
    const box = e.currentTarget.getBoundingClientRect();
    setSpot(i === null ? "" : (group.tabs[e.clientX < box.left + box.width / 2 ? i : i + 1] ?? ""));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")];
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
  };
  const spotOf = useRef({ x: 0, y: 0 });
  const items = (path: string): MenuItem[] => [
    { text: "Close", onPick: () => close([path]) },
    ...(group.tabs.length > 1 ? [{ text: "Close the others", onPick: () => close(group.tabs.filter((t) => t !== path)) }] : []),
    ...(group.tabs.at(-1) !== path ? [{ text: "Close those to the right", onPick: () => close(group.tabs.slice(group.tabs.indexOf(path) + 1)) }] : []),
    ...(group.tabs.length > 1 ? [{ text: "Close all", onPick: () => close(group.tabs) }] : []),
    ...(group.glance === path ? [{ text: "Keep it open", onPick: () => desk.keep(path) }] : []),
    ...(split ? [{ text: "Show side by side", onPick: () => (desk.open(path, { group: at }), split()) }] : []),
    { text: "Show in the list", onPick: () => tools.reveal(path, false) },
    ...(git.has(path) ? [{ text: "What changed in it", onPick: () => tools.compare(path) }] : []),
    { text: "Its history", onPick: () => openHistory(path) },
    ...tools.outside.items(path, (items) => setMenu({ ...spotOf.current, path, items })),
    { text: "Copy path", onPick: () => void navigator.clipboard.writeText(tools.outside.full(path)) },
    { text: "Copy path inside the project", onPick: () => void navigator.clipboard.writeText(path) },
  ];
  return (
    <section aria-label={at === 0 ? "Open files" : "Open files, second side"} className="flex min-w-0 flex-1 flex-col" onFocusCapture={() => desk.focus(at)} onPointerDownCapture={() => desk.focus(at)}>
      <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-canvas">
        {back && <IconButton icon="back" label="Back to all files" onClick={back} className="mx-1 self-center" />}
        <div role="tablist" aria-label="Open files" onKeyDown={onKeyDown} onWheel={(e) => void (e.deltaX === 0 && (e.currentTarget.scrollLeft += e.deltaY))} onDragOver={(e) => over(e, null)} onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setSpot(null)} onDrop={drop} className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]">
          {group.tabs.map((path, i) => {
            const on = path === active;
            const isUnsaved = unsaved.has(path);
            const kind = gitKind(git.get(path));
            const wrong = tools.problems.get(path);
            return (
              <div
                key={path}
                draggable
                onDragStart={(e) => e.dataTransfer.setData(DRAG, JSON.stringify({ path, from: at }))}
                onDragEnd={() => setSpot(null)}
                onDragOver={(e) => over(e, i)}
                onDrop={drop}
                onContextMenu={(e) => {
                  e.preventDefault();
                  spotOf.current = { x: e.clientX, y: e.clientY };
                  setMenu({ path, ...spotOf.current });
                }}
                onAuxClick={(e) => e.button === 1 && close([path])}
                ref={on ? (el) => el?.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" } as ScrollIntoViewOptions) : undefined}
                className={`group/tab relative flex max-w-60 shrink-0 items-center gap-1.5 border-r border-line pl-2.5 text-sm select-none ${on ? `-mb-px bg-page ${focused ? "shadow-[inset_0_1px_0_var(--color-accent)]" : "text-quiet"}` : "text-quiet hover:text-ink"}`}
              >
                {(spot === path || (spot === "" && i === group.tabs.length - 1)) && <span className={`absolute inset-y-0 z-10 w-0.5 bg-accent ${spot === path ? "-left-px" : "-right-px"}`} />}
                <FileKind path={path} />
                <button type="button" role="tab" aria-selected={on} title={[path, kind && KIND[kind].toLowerCase(), isUnsaved && "not saved", docs.get(path)?.gone && "deleted", wrong && countText(wrong)].filter(Boolean).join(", ")} onClick={() => desk.open(path, { group: at, glance: group.glance === path })} onDoubleClick={() => desk.keep(path)} className={`min-w-0 truncate self-stretch ${wrong?.errors ? "text-bad" : kind ? TONE[kind] : ""} ${group.glance === path ? "italic" : ""} ${docs.get(path)?.gone ? "line-through" : ""}`}>
                  {names[i]}
                </button>
                <button type="button" aria-label={`Close ${names[i]}${isUnsaved ? ", not saved" : ""}`} title="Close" onClick={() => close([path])} className="group/x -ml-0.5 mr-1 flex size-5 shrink-0 items-center justify-center rounded-md hover:bg-hover">
                  {isUnsaved && <span className="size-1.5 rounded-full bg-ink group-hover/x:hidden" />}
                  <span className={isUnsaved ? "hidden group-hover/x:block" : on ? "" : "opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100"}>
                    <Icon name="close" size={13} />
                  </span>
                </button>
              </div>
            );
          })}
        </div>
        {split && active !== null && <IconButton icon="split" label={withKeys("Two files side by side", "split")} onClick={split} className="mx-1 self-center" />}
      </div>
      {active !== null && doc ? <Shown key={doc.view?.state === "text" ? "text" : doc.path} desk={desk} threadId={threadId} at={at} doc={doc} git={git.get(doc.path)} archived={archived} waiting={doc.path !== active} tools={tools} /> : active !== null ? <Blank title="Loading…" /> : <Nothing tools={tools} />}
      {asking && (
        <AskUnsaved
          paths={asking}
          save={async () => {
            await Promise.all(asking.map((p) => desk.save(p)));
            const left = asking.filter((p) => desk.getState().docs.get(p)?.unsaved ?? desk.getState().unsaved.has(p));
            for (const p of asking) if (!left.includes(p)) desk.close(p, at);
            setAsking(null);
          }}
          drop={() => {
            for (const p of asking) desk.close(p, at, true);
            setAsking(null);
          }}
          onClose={() => setAsking(null)}
        />
      )}
      {menu && <Popover label={menu.path} items={menu.items ?? items(menu.path)} key={menu.items ? "apps" : "all"} at={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}

function AskUnsaved({ paths, save, drop, onClose }: { paths: readonly string[]; save: () => Promise<void>; drop: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={paths.length === 1 ? `Save ${nameOf(paths[0]!)}?` : `Save ${paths.length} files?`} onClose={onClose}>
      <div className="flex flex-col gap-3 p-4">
        <p>{paths.length === 1 ? "You changed it and did not save. Without saving, what you wrote is gone." : "You changed them and did not save. Without saving, what you wrote is gone."}</p>
        {paths.length > 1 && (
          <ul className="max-h-40 overflow-y-auto font-mono text-sm text-quiet">
            {paths.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button look="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={drop}>Don't save</Button>
          <Button look="main" autoFocus disabled={busy} onClick={() => (setBusy(true), void save())}>
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Shows the text before for a moment while the next file is on its way: a blink of "Loading…" at every press is worse than waiting. */
function useCalm(active: string | null, doc: Doc | undefined): Doc | undefined {
  const last = useRef<Doc | undefined>(undefined);
  const [slow, setSlow] = useState<string | null>(null);
  const isHere = doc !== undefined && (doc.view !== null || doc.error !== null);
  useEffect(() => {
    if (isHere) last.current = doc;
    else if (active === null) last.current = undefined;
    else {
      const timer = setTimeout(() => setSlow(active), 400);
      return () => clearTimeout(timer);
    }
  }, [active, doc, isHere]);
  if (isHere || active === null || slow === active || last.current?.view?.state !== "text") return doc;
  return last.current;
}

/** What to do when no file is open. */
function Nothing({ tools }: { tools: PaneTools }) {
  const row = "flex min-h-8 w-full items-center justify-between gap-8 rounded-md px-2.5 text-left text-sm hover:bg-hover hover:text-ink pointer-coarse:min-h-10";
  return (
    <div className="m-auto flex w-72 max-w-full animate-late flex-col p-2 text-quiet">
      {tools.starts.map((c) => (
        <button key={c.id} type="button" onClick={c.run} className={row}>
          {c.text}
          <kbd className="font-sans text-xs">{c.keys}</kbd>
        </button>
      ))}
    </div>
  );
}

/** To read while the editor is still on its way. */
function Early({ path, text, jump, reveal }: { path: string; text: string; jump: DeskState["jump"]; reveal: PaneTools["reveal"] }) {
  return (
    <>
      <PathLine path={path} reveal={reveal} />
      <CodeView text={text} path={path} marked={null} onMark={() => {}} goTo={jump?.path === path ? jump : null} />
    </>
  );
}

/** The file itself, whatever it is, with what there is to say about it. */
function Shown({ desk, threadId, at, doc, git, archived, waiting, tools }: { desk: Desk; threadId: string; at: number; doc: Doc; git: WorkFile | undefined; archived: boolean; waiting: boolean; tools: PaneTools }) {
  const { view, path } = doc;
  // What is to be looked at and not read waits for its own look.
  if (!view && doc.early !== null && viewerOf(path) === null) return <Early path={path} text={doc.early} jump={desk.getState().jump} reveal={tools.reveal} />;
  if (!view) return doc.error ? <Blank title="This file could not be opened"><ErrorText>{doc.error}</ErrorText><Button onClick={() => desk.again(path)}>Try again</Button></Blank> : <Blank title="Loading…" />;
  if (view.state === "image")
    return (
      <>
        <PathLine path={path} reveal={tools.reveal} end={sizeText(view.sizeBytes)} />
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">
          <img src={view.url} alt={path} className="max-h-full max-w-full rounded-md bg-[repeating-conic-gradient(var(--color-raised)_0_25%,var(--color-card)_0_50%)] bg-size-[16px_16px]" />
        </div>
      </>
    );
  if (view.state === "secret")
    return (
      <Blank title="This file may hold passwords or keys">
        <p className="text-quiet">It is shown only to you, on this computer. Claude does not get to see it.</p>
        <Button onClick={() => desk.showSecret(path)}>Show it</Button>
      </Blank>
    );
  const viewer = viewerOf(path);
  // Some PDFs are nothing but letters. Nobody wants to read those.
  if (view.state === "binary" || (view.state === "text" && viewer === "pdf" && view.text.startsWith("%PDF"))) {
    const source = { name: nameOf(path), href: rawHref(threadId, path, view.version), sizeBytes: view.sizeBytes };
    return (
      <>
        <PathLine
          path={path}
          reveal={tools.reveal}
          end={
            <>
              <span className="px-1.5">{sizeText(view.sizeBytes)}</span>
              {viewer !== null && (
                <a href={source.href} download={source.name} className="flex h-full items-center px-1.5 hover:bg-hover hover:text-ink">
                  Save a copy
                </a>
              )}
            </>
          }
        />
        {viewer === "archive" ? (
          <Archive key={path} client={tools.client} threadId={threadId} path={path} version={view.version} source={source} locked={archived} reveal={tools.reveal} />
        ) : viewer !== null ? (
          <ViewFile key={path} client={tools.client} threadId={threadId} path={path} source={source} />
        ) : (
          <Blank title={CLOSED.binary[0]!}>
            <p className="text-quiet">{CLOSED.binary[1]}</p>
            <SaveCopy href={source.href} name={source.name} />
          </Blank>
        )}
      </>
    );
  }
  if (view.state !== "text")
    return (
      <Blank title={CLOSED[view.state][0]!}>
        <p className="text-quiet">{CLOSED[view.state][1]}</p>
      </Blank>
    );
  return <TextFile desk={desk} threadId={threadId} at={at} doc={doc} view={view} git={git} archived={archived} waiting={waiting} tools={tools} />;
}
