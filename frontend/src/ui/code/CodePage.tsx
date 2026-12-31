import { isSecond, keysText, meaning, ON_MAC, onKeys, ownKeys, pressed } from "../../logic/keys.ts";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import type { Problem } from "../../../../shared/language.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { diffText, type DiffOf, readDiff, toPart, type ChatView, type CodeList } from "../../logic/route.ts";
import { Desk, type Channel } from "../../logic/desk.ts";
import { browserDrafts, type Draft } from "../../logic/drafts.ts";
import { editorLook, setEditorLook, USUAL } from "../../logic/editorLook.ts";
import { plainError } from "../../logic/errors.ts";
import { inTreeOrder } from "../../logic/fileTree.ts";
import { byFile, countOf, countText, marksOf } from "../../logic/language.ts";
import { mention } from "../../logic/mention.ts";
import { hasGit, type Place, placeText } from "../../logic/parts.ts";
import { FileTree } from "../../logic/tree.ts";
import { useWho } from "../../logic/who.ts";
import { Blank, Button, ErrorText, Exact, IconButton, Menu } from "../bits.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { useAnswer, useSeen, useWidth } from "../hooks.ts";
import { extras, onExtras } from "../../logic/extensions.ts";
import { Icon, type IconName } from "../icons.tsx";
import { ChangedTree } from "../chat/ChangedTree.tsx";
import { NoFolder } from "../chat/Changes.tsx";
import { later } from "../later.tsx";
import { type Command, editorCommands, inTurn, lookCommands } from "./commands.ts";
import { editorNow, loadEditor } from "./editor.ts";
import { Pane, type PaneTools } from "./Panes.tsx";
import { useOutside } from "./outside.ts";
import { Problems } from "./Problems.tsx";
import { QuickOpen } from "./QuickOpen.tsx";
import { Commits, Row } from "./Commits.tsx";
import { ChangeThis, savedFor, type Lines } from "./ChangeThis.tsx";
import { Search } from "./Search.tsx";
import { Tree } from "./Tree.tsx";

const Compare = later(() => import("./Compare.tsx").then((m) => m.Compare));

/** Below this one thing is shown at a time. */
const TWO_FIT = 760;
/** Two files side by side need this much beside the list. */
const SPLIT_FIT = 1000;
/** The editor keeps at least this much beside the list. */
const EDITOR_MIN = 380;
const LISTS: Record<CodeList, { words: string; icon: IconName }> = { files: { words: "Files", icon: "file" }, search: { words: "Search", icon: "search" }, changes: { words: "Changes", icon: "branch" }, problems: { words: "Problems", icon: "warning" } };
const HIDDEN = "z7:code:list-hidden";
/** What is said and good fits into the line at the bottom up to here; the rest gets a line of its own. */
const SHORT = 90;
const drafts = browserDrafts();
const channelOf = (threadId: string): Channel => {
  const line = new BroadcastChannel(`z7:desk:${threadId}`);
  return {
    post: (news) => line.postMessage(news),
    listen: (fn) => {
      line.onmessage = (e) => fn(e.data);
    },
    close: () => line.close(),
  };
};

export interface FoldersHere {
  places: readonly Place[];
  /** The open one. */
  at: string;
  pick: (threadId: string) => void;
}
/** The names of all folders one below the other, and what is in the open one under its name. */
export function InFolders({ folders, under, children }: { folders: FoldersHere | null; /** What stands under the name of one that is not open. */ under?: ((place: Place) => ReactNode) | undefined; children: ReactNode }) {
  if (!folders) return children;
  const cut = folders.places.findIndex((p) => p.threadId === folders.at) + 1;
  const names = (some: readonly Place[]) =>
    some.map((p) => {
      const isOpen = p.threadId === folders.at;
      return (
        <Fragment key={p.threadId}>
        <button type="button" aria-expanded={isOpen} onClick={() => isOpen || folders.pick(p.threadId)} title={placeText(p)} className="flex min-h-8 w-full shrink-0 items-center gap-1.5 border-b border-line px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-10">
          <Icon name={isOpen ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
          <span className="max-w-[70%] shrink-0 truncate font-medium">{p.repo}</span>
          <span className="min-w-0 truncate font-mono text-xs text-quiet">{hasGit(p) ? p.branch : "no git"}</span>
        </button>
        {!isOpen && under?.(p)}
        </Fragment>
      );
    });
  return (
    <>
      {names(folders.places.slice(0, cut))}
      <div className="flex min-h-0 flex-1 flex-col border-b border-line">{children}</div>
      {names(folders.places.slice(cut))}
    </>
  );
}

/** The whole page as an editor on the chat's copy. Stays in place while the chat is looked at. */
export function CodePage({ client, data, place, visible, show, folders, play, seeAll, addToChat }: { client: WsClient; data: ThreadData; place: ChatView; visible: boolean; show: (patch: Partial<ChatView>) => void; /** All the chat works in, each with its files. Null = only its own. */ folders: FoldersHere | null; /** Runs something of an open file in the terminal below. Null = there is none for this chat. */ play: ((path: string, id: string) => Promise<void>) | null; /** All changes on one page. */ seeAll: () => void; addToChat: (words: string) => void }) {
  const who = useWho();
  const { thread } = data;
  const threadId = thread.id;
  const [tree] = useState(() => new FileTree(client, threadId, localStorage));
  const [box, setBox] = useState<HTMLElement | null>(null);
  const width = useWidth(box);
  const wide = width >= TWO_FIT;
  const [desk] = useState(() => new Desk({ client, threadId, drafts, channel: () => channelOf(threadId), storage: localStorage, ready: loadEditor, tidy: (path) => editorNow().beforeSave(threadId, path), buffer: (path, text, onEdit) => new (editorNow().ModelBuffer)(threadId, path, text, onEdit) }));
  useSyncExternalStore(onKeys, ownKeys);
  const { names } = useSyncExternalStore(onExtras, extras);
  /** The colours of an added theme, for all of this page. */
  const painted = useMemo(() => (names === null ? undefined : (Object.fromEntries(Object.entries(names).map(([name, c]) => [`--color-${name}`, c])) as CSSProperties)), [names]);
  const { docs, groups, focus, unsaved } = useSyncExternalStore(desk.onChange, desk.getState);
  const project = useAnswer(client, "problems.list", visible ? { threadId } : null, ["problems"]);
  /** Of each file that was looked at, what is wrong in it right now. */
  const [live, setLive] = useState<ReadonlyMap<string, readonly Problem[]>>(new Map());
  const found = useCallback((path: string, list: readonly Problem[]) => setLive((old) => (old.get(path) === list || (list.length === 0 && old.get(path)?.length === 0) ? old : new Map(old).set(path, list))), []);
  const tabsOpen = groups.flatMap((g) => g.tabs).join("\n");
  useEffect(() => {
    const here = new Set(tabsOpen.split("\n"));
    setLive((old) => ([...old.keys()].every((p) => here.has(p)) ? old : new Map([...old].filter(([p]) => here.has(p)))));
    // A closed file is in the server's list as it was last.
    project.refresh();
  }, [tabsOpen]);
  const problems = useMemo(() => byFile(project.data?.problems ?? [], live), [project.data, live]);
  const wrong = useMemo(() => marksOf(problems), [problems]);
  const wrongAll = useMemo(() => countOf([...problems.values()].flat()), [problems]);
  /** What stands in the box for opening files and for commands; null = it is closed. */
  const [finding, setFinding] = useState<string | null>(null);
  const [said, setSaid] = useState<{ words: string; bad: boolean } | null>(null);
  const changes = useAnswer(client, "changes.get", { threadId }, ["files"]);
  const kinds = useMemo(() => new Map((changes.data?.files ?? []).map((f) => [f.path, f.kind])), [changes.data]);
  const sayStable = useCallback((words: string, bad = false) => setSaid({ words, bad }), []);
  const git = useAnswer(client, "code.state", { threadId }, ["files"]);
  const work = useMemo(() => new Map((git.data?.files ?? []).map((f) => [f.path, f])), [git.data]);
  const { open: file, at: line } = place;
  const diff = useMemo(() => (place.diff === null ? null : readDiff(place.diff)), [place.diff]);
  const [historyOf, setHistoryOf] = useState<string | null>(null);

  useEffect(() => {
    tree.start();
    return () => tree.stop();
  }, [tree]);
  useEffect(() => {
    if (!said || said.bad) return;
    const timer = setTimeout(() => setSaid(null), 5000);
    return () => clearTimeout(timer);
  }, [said]);

  useEffect(() => {
    desk.start();
    // Changed in another program meanwhile?
    window.addEventListener("focus", desk.check);
    return () => {
      window.removeEventListener("focus", desk.check);
      desk.stop();
    };
  }, [desk]);
  const active = groups[focus]!.active;
  // The address and the open file follow each other. On a phone no file in the address means: the list.
  const wasActive = useRef<string | null>(null);
  useEffect(() => {
    if (file !== null && (file !== desk.getState().groups[desk.getState().focus]!.active || line !== null)) desk.open(file, { line });
  }, [desk, file, line]);
  useEffect(() => {
    if (active === wasActive.current) return;
    const first = wasActive.current === null;
    wasActive.current = active;
    if (active !== file && !(first && (file !== null || !wide))) show({ open: active, at: null });
  }, [active, file, wide, show]);
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => {
      // Everything else is kept in the browser.
      if ([...desk.getState().docs.values()].some((d) => d.unsaved && (d.notKept || (d.view?.state === "text" && d.view.secret)))) e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [desk]);

  const open = (path: string, at: number | null = null, glance = false, mark?: { column: number; length: number }) => {
    desk.open(path, { line: at, glance, mark });
    show({ open: path, at: null, diff: null });
  };
  const editors = useRef<PaneTools["editors"]>(new Map());
  const closers = useRef<PaneTools["closers"]>(new Map());
  const [isHidden, setHidden] = useState(() => localStorage.getItem(HIDDEN) !== null);
  const listsFiles = place.list === "files" && (wide ? !isHidden : file === null && diff === null);
  useSeen(useCallback((seen: boolean) => tree.see(seen && listsFiles), [tree, listsFiles]));
  const hide = (now: boolean) => {
    if (now) localStorage.setItem(HIDDEN, "1");
    else localStorage.removeItem(HIDDEN);
    setHidden(now);
    if (now && document.activeElement?.closest("[data-list]")) editors.current.get(focus)?.focus();
  };
  const [listWidth, setListWidth] = useSize("code:list", 288, 190, () => Math.max(190, Math.min(640, width - EDITOR_MIN)));
  /** How much of the room the left one of two files has, in thousandths. */
  const [share, setShare] = useSize("code:share", 500, 200, () => 800);
  const [panes, setPanes] = useState<HTMLElement | null>(null);
  const panesWidth = useWidth(panes);
  /** The list instead of a file, where only one of them has room. */
  const list = (id: CodeList) => {
    hide(false);
    show({ list: id, ...(wide ? {} : { open: null, at: null, diff: null }) });
  };
  const openHistory = (path: string) => {
    setHistoryOf(path);
    list("changes");
  };
  const [changing, setChanging] = useState<{ path: string; lines: Lines | null } | null>(null);
  const [status, setStatus] = useState<HTMLElement | null>(null);
  const [asked, setAsked] = useState<{ path: string; isFolder: boolean } | null>(null);
  const reveal = (path: string, isFolder: boolean) => {
    list("files");
    setAsked({ path, isFolder });
  };
  const compare = (path: string) => {
    const f = work.get(path);
    show({ diff: diffText(f?.staged && !f.now ? { of: "staged", path, from: f.from } : { of: "now", path, from: null }) });
  };
  const [deciding, setDeciding] = useState(false);
  /** For the open comparison: into the next commit and on to the next file, or out of it again. */
  const decideShown = () => {
    const f = diff && (diff.of === "now" || diff.of === "staged") ? work.get(diff.path) : undefined;
    if (!diff || !f || locked || f.clash || f.secret || (diff.of === "now" ? f.now : f.staged) === null) return null;
    const on = diff.of === "now";
    const run = async () => {
      setDeciding(true);
      try {
        if (on && !(await savedFor(desk, f.path))) return setSaid({ words: "The file could not be saved, so it was not accepted. Save it first.", bad: true });
        await client.request("code.stage", { threadId, paths: [f.path], on });
        if (!on) return show({ diff: diffText({ of: "now", path: f.path, from: null }) });
        const all = inTreeOrder([...work.values()].filter((x) => x.now !== null));
        const at = all.findIndex((x) => x.path === f.path);
        const next = all[at + 1] ?? all[at - 1];
        show({ diff: next ? diffText({ of: "now", path: next.path, from: null }) : null });
        if (!next) setSaid({ words: "All changes here are accepted. Write what they change, then commit.", bad: false });
      } catch (err) {
        setSaid({ words: plainError(err), bad: true });
      } finally {
        setDeciding(false);
        git.refresh();
      }
    };
    return { text: on ? "Accept" : "Take back", title: on ? "It goes into the next commit, and the next file opens" : "It does not go into the next commit", off: deciding, run: () => void run() };
  };
  const askAbout = (path: string, lines: Lines | null) =>
    void savedFor(desk, path).then((ok) => {
      if (!ok) return setSaid({ words: `The file could not be saved, so ${who} would not see what you see. Save it, then ask.`, bad: true });
      addToChat(mention(path, lines ?? undefined));
    });
  const recent = useRecent(active);
  const [ask, setAsk] = useState<{ words: string } | null>(null);
  const search = () => {
    const e = editors.current.get(focus);
    const marked = e?.hasTextFocus() ? (e.getModel()?.getValueInRange(e.getSelection()!) ?? "") : "";
    setAsk({ words: marked.includes("\n") ? "" : marked });
    list("search");
  };
  const starts: Command[] = [
    { id: "open", text: "Open a file by its name", keys: keysText("open"), run: () => setFinding("") },
    { id: "search", text: "Search in all files", keys: keysText("search"), run: search },
    { id: "all", text: "Everything the editor can do", keys: keysText("all"), run: () => setFinding(">") },
  ];
  const locked = thread.archivedAt !== null;
  const canSplit = width >= SPLIT_FIT;
  const tabs = groups[focus]!.tabs;
  const close = (paths: readonly string[]) => closers.current.get(focus)?.(paths);
  const commands = (): Command[] => {
    const editor = diff === null ? editors.current.get(focus) : undefined;
    const view = active === null ? null : docs.get(active)?.view;
    return [
      ...(active === null || diff !== null
        ? []
        : [
            { id: "save", text: "Save", keys: keysText("save"), run: () => void desk.save(active) },
            { id: "save.all", text: "Save all files", keys: keysText("save.all"), run: () => void desk.saveAll() },
            { id: "close", text: "Close this file", keys: keysText("close"), run: () => close([active]) },
            { id: "reopen", text: "Open the file again that was closed last", keys: keysText("reopen"), run: () => desk.reopen() },
            ...(tabs.length > 1 ? [{ id: "close.others", text: "Close the other files", run: () => close(tabs.filter((t) => t !== active)) }, { id: "close.all", text: "Close all files", run: () => close(tabs) }] : []),
            ...(work.has(active) ? [{ id: "compare", text: "Show what changed in this file", run: () => compare(active) }] : []),
            { id: "history", text: "Show the history of this file", run: () => openHistory(active) },
            { id: "reveal", text: "Show this file in the list", run: () => reveal(active, false) },
            { id: "copy", text: "Copy the path of this file", run: () => void navigator.clipboard.writeText(outside.full(active)) },
            { id: "copy.inside", text: "Copy the path inside the project", run: () => void navigator.clipboard.writeText(active) },
            ...(outside.here ? [{ id: "outside", text: outside.here, run: () => void outside.open([active], "show") }] : []),
            ...(view?.state === "text" && !view.secret && !locked ? [{ id: "ask", text: "Ask in chat about this file", run: () => askAbout(active, null) }, { id: "change", text: `Tell ${who} what to change in this file`, run: () => setChanging({ path: active, lines: null }) }] : []),
          ]),
      ...(editor?.getModel() ? editorCommands(editor) : []),
      starts[0]!,
      { id: "files", text: "Show the files", run: () => list("files") },
      starts[1]!,
      { id: "changes", text: "Show the changes", keys: keysText("changes"), run: () => list("changes") },
      { id: "problems", text: "Show the problems", keys: keysText("problems"), run: () => list("problems") },
      { id: "problems.check", text: "Check the whole project for problems", run: () => (list("problems"), void client.request("problems.check", { threadId }).catch((err: unknown) => setSaid({ words: plainError(err), bad: true }))) },
      { id: "changes.all", text: "See all changes on one page", run: seeAll },
      ...(wide ? [{ id: "list", text: isHidden ? "Show the list" : "Hide the list", keys: keysText("list"), run: () => hide(!isHidden) }] : []),
      ...(canSplit ? [{ id: "split", text: groups.length > 1 ? "Go to the other side" : "Two files side by side", keys: keysText("split"), run: () => desk.split() }] : []),
      ...lookCommands(!wide),
    ];
  };
  const outside = useOutside(client, threadId, sayStable);
  const tools: PaneTools = { client, outside, problems: wrong, found, say: sayStable, play, showProblems: () => list("problems"), ask: askAbout, change: (path, lines) => setChanging({ path, lines }), compare, reveal, editors: editors.current, closers: closers.current, status, starts };
  /** After a dialog gave the keyboard back to where it was. */
  const focusSoon = () => requestAnimationFrame(() => editors.current.get(desk.getState().focus)?.focus());
  /** The files as they were in turn when Ctrl went down, and which one is on the screen. */
  const walk = useRef<{ paths: string[]; at: number } | null>(null);
  const step = (by: number) => {
    walk.current ??= { paths: inTurn(recent, desk, focus), at: 0 };
    const { paths } = walk.current;
    walk.current.at = (walk.current.at + by + paths.length) % Math.max(1, paths.length);
    const next = paths[walk.current.at];
    if (next !== undefined) open(next, null, groups[focus]!.glance === next);
  };
  const saveKeys = (all: boolean) => {
    if (all) void desk.saveAll();
    else if (diff !== null) void desk.save(diff.path);
    else if (active !== null) void desk.save(active);
  };
  const beside = (by: number) => {
    const at = tabs.indexOf(active ?? "");
    const next = tabs[(at + by + tabs.length) % Math.max(1, tabs.length)];
    if (at >= 0 && next !== undefined) open(next, null, groups[focus]!.glance === next);
  };
  /** By the ids of `SHORTCUTS`. Null = not now: the key goes on to the editor or the browser. */
  const runOf = (id: string, inText: boolean): (() => void) | null => {
    switch (id) {
      case "open": return () => setFinding("");
      case "all": return () => setFinding(">");
      case "search": return search;
      case "changes":
      case "problems": return () => list(id);
      case "list": return wide ? () => hide(!isHidden) : null;
      case "save": return () => saveKeys(false);
      case "save.all": return () => saveKeys(true);
      case "close": return active !== null && diff === null ? () => close([active]) : null;
      case "reopen": return () => desk.reopen();
      case "next": return () => step(1);
      case "back": return () => step(-1);
      case "tab.right": return () => beside(1);
      case "tab.left": return () => beside(-1);
      case "split": return () => canSplit && desk.split();
      case "look.wrap": return inText ? () => lookCommands(!wide)[0]!.run() : null;
      case "look.bigger": return inText ? () => setEditorLook({ size: editorLook().size + 1 }) : null;
      case "look.smaller": return inText ? () => setEditorLook({ size: editorLook().size - 1 }) : null;
      case "look.usual": return inText ? () => setEditorLook({ size: USUAL.size }) : null;
    }
    // One of the editor's own that has another key now.
    const editor = diff === null && (inText || id === "z7.run") ? editors.current.get(focus) : undefined;
    const action = editor?.getAction(id);
    return action?.isSupported() ? () => void action.run() : null;
  };
  /** What this key does here; null = nothing of ours. */
  const forKeys = (e: KeyboardEvent): (() => void) | null => {
    const target = e.target instanceof Element ? e.target : null;
    // Ctrl and a letter mean something else to what runs in a terminal.
    if (isSecond(e) || (!e.metaKey && target?.closest(".xterm"))) return null;
    const inText = target?.closest(".monaco-editor") != null;
    const what = meaning(pressed(e), ownKeys(), ON_MAC);
    return what === null ? null : what === "none" ? (inText ? () => {} : null) : runOf(what.id, inText);
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const run = visible && !e.isComposing ? forKeys(e) : null;
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    const up = (e: KeyboardEvent) => e.key === "Control" && (walk.current = null);
    window.addEventListener("keydown", on, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", on, true);
      window.removeEventListener("keyup", up, true);
    };
  }, []);

  // What is different takes git a moment. The list of files, an open file and the terminal don't wait for it.
  const unknown = changes.data ? null : <Blank title={changes.error ? "The changes could not be loaded" : "Loading…"}>{changes.error && <ErrorText>{changes.error}</ErrorText>}</Blank>;
  if (unknown && thread.worktreePath === null) return <InFolders folders={folders}>{unknown}</InFolders>;
  if (changes.data && changes.data.state !== "ready" && changes.data.state !== "plain")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <InFolders folders={folders}>
          <NoFolder state={changes.data.state} />
          <Leftovers desk={desk} />
        </InFolders>
      </div>
    );
  const shown = canSplit ? groups.map((g, i) => [g, i] as const) : [[groups[focus]!, focus] as const];
  const say = sayStable;
  const count = (git.data?.files.length ?? 0) + (git.data?.more ?? 0);
  const inStatus = said !== null && !said.bad && wide && said.words.length <= SHORT;
  const isOpen = wide ? !isHidden : file === null && diff === null;
  return (
    <div ref={setBox} style={painted} className={`flex min-h-0 flex-1 flex-col ${painted ? "bg-page text-ink" : ""}`}>
      <div className={`flex min-h-0 flex-1 ${wide ? "" : "flex-col"}`}>
        {(wide || isOpen) && (
          <nav aria-label="What to list" className={`flex shrink-0 items-center gap-1 border-line bg-canvas ${wide ? "w-11 flex-col border-r py-1.5" : "h-11 border-b px-2"}`}>
            {(Object.keys(LISTS) as CodeList[]).map((id) => {
              const { words, icon } = LISTS[id];
              const keys = keysText(id);
              const on = isOpen && place.list === id;
              return (
                <button key={id} type="button" aria-label={id === "changes" && count > 0 ? `${words}, ${count} not committed` : id === "problems" ? `${words}, ${countText(wrongAll)}` : words} title={keys ? `${words} (${keys})` : words} aria-current={on ? "page" : undefined} onClick={() => (on && wide ? hide(true) : id === "search" ? search() : list(id))} className={`relative inline-flex size-8 shrink-0 items-center justify-center rounded-md pointer-coarse:size-10 ${on ? "bg-picked text-ink" : "text-quiet hover:bg-hover hover:text-ink"}`}>
                  <Icon name={icon} size={18} />
                  {id === "problems" && wrongAll.errors + wrongAll.warnings > 0 && <span className={`absolute -right-0.5 -bottom-0.5 min-w-4 rounded-full px-1 text-center text-[10px] leading-4 font-medium tabular-nums ${wrongAll.errors > 0 ? "bg-bad text-on-bad" : "bg-ask text-page"}`}>{wrongAll.errors + wrongAll.warnings > 99 ? "99+" : wrongAll.errors || wrongAll.warnings}</span>}
                  {id === "changes" && count > 0 && <span className="absolute -right-0.5 -bottom-0.5 min-w-4 rounded-full bg-main px-1 text-center text-[10px] leading-4 font-medium text-on-main tabular-nums">{count > 99 ? "99+" : count}</span>}
                </button>
              );
            })}
            {isOpen && place.list === "changes" && count > 0 && <IconButton icon="full" label="See all changes on one page" onClick={seeAll} />}
            <span className="flex-1" />
            <Menu label="How the editor looks" icon="sliders" className="size-8! pointer-coarse:size-10!" items={[...lookCommands(!wide).map((c) => ({ text: c.text, onPick: c.run })), { text: "Everything the editor can do", onPick: () => setFinding(">") }]} />
          </nav>
        )}
        <div data-list style={wide ? { width: listWidth } : undefined} className={`${isOpen ? "flex" : "hidden"} min-h-0 flex-col ${wide ? "shrink-0" : "min-w-0 flex-1"}`}>
          <InFolders folders={folders} under={place.list === "changes" ? (p) => hasGit(p) && <AlsoChanged client={client} threadId={p.threadId} open={(d) => show({ ...toPart(p.part === null ? null : p.threadId), diff: diffText(d) })} /> : undefined}>
          <div className={`${place.list === "files" ? "flex" : "hidden"} min-h-0 flex-1 flex-col`}>
            <Tree
              client={client}
              threadId={threadId}
              tree={tree}
              git={work}
              kinds={kinds}
              problems={wrong}
              unsaved={unsaved}
              file={active}
              locked={locked}
              asked={asked}
              open={(path, how) => {
                if (how === "look") return open(path, null, path !== active || groups[focus]!.glance === path);
                // The keyboard goes to the text.
                (document.activeElement as HTMLElement | null)?.blur();
                open(path);
                if (path === active) editors.current.get(focus)?.focus();
              }}
              onMoved={(from, to) => desk.moved(from, to)}
              outside={outside}
              say={say}
            />
          </div>
          <div className={`${place.list === "search" ? "flex" : "hidden"} min-h-0 flex-1 flex-col`}>
            <Search client={client} threadId={threadId} desk={desk} unsaved={unsaved} locked={locked} visible={visible && isOpen && place.list === "search"} ask={ask} open={(path, line, mark) => open(path, line, true, mark)} say={say} />
          </div>
          {place.list === "problems" && <Problems client={client} threadId={threadId} files={problems} project={project.data ?? undefined} refresh={project.refresh} open={(path, line, mark) => open(path, line, true, mark)} toChat={locked ? null : addToChat} say={say} />}
          {place.list === "changes" && unknown}
          {place.list === "changes" && changes.data?.state === "plain" && <NoFolder state="plain" />}
          {place.list === "changes" && changes.data && changes.data.state !== "plain" && (
            <Commits client={client} threadId={threadId} desk={desk} branch={changes.data} shown={diff} locked={locked} state={git} historyOf={historyOf} setHistoryOf={setHistoryOf} show={(d) => show({ diff: diffText(d) })} toPull={() => show({ page: "agent", tab: "pull", view: wide ? "both" : "side" })} say={say} />
          )}
          </InFolders>
        </div>
        {wide && isOpen && <Divider label="Width of the list" size={listWidth} onSize={setListWidth} grows="right" />}
        {diff !== null && (
          <Compare key={diffText(diff)} client={client} threadId={threadId} desk={desk} diff={diff} staged={work.get(diff.path)?.staged != null} locked={locked} back={!wide} decide={decideShown()} close={() => show({ diff: null })} open={open} openHistory={openHistory} />
        )}
        {diff === null && (wide || file !== null) && (
          <div ref={setPanes} className="flex min-h-0 min-w-0 flex-1">
            {shown.map(([group, i]) => (
              <Fragment key={i}>
                {i === 1 && shown.length === 2 && <Divider label="Room for the left file" size={Math.round((share * panesWidth) / 1000)} onSize={(n) => setShare((n * 1000) / panesWidth)} grows="right" />}
                <div style={i === 0 && shown.length === 2 ? { flex: `0 0 ${share / 10}%` } : undefined} className="flex min-w-0 flex-1">
                  <Pane desk={desk} threadId={threadId} group={group} at={i} focused={shown.length === 1 || i === focus} docs={docs} unsaved={unsaved} git={work} split={groups.length === 1 && canSplit ? () => desk.split() : null} back={wide || i !== shown[0]![1] ? null : () => show({ open: null, at: null })} archived={locked} tools={tools} openHistory={openHistory} />
                </div>
              </Fragment>
            ))}
          </div>
        )}
      </div>
      {git.data && git.data.chatBranch !== null && git.data.branch !== git.data.chatBranch && (
        <p className="border-t border-line px-4 py-2 text-sm text-ask">
          {git.data.branch === null ? "This folder is on no branch now" : `This folder is on the branch ${git.data.branch} now`}, but the chat belongs to {git.data.chatBranch}. Switch back to it in the terminal, or ask {who} to.
        </p>
      )}
      {said && !inStatus && (
        <p role={said.bad ? "alert" : "status"} className={`flex items-center gap-3 border-t border-line px-4 py-2 text-sm ${said.bad ? "text-bad" : "text-quiet"}`}>
          <span className="flex-1 [overflow-wrap:anywhere]">{said.words}</span>
          <button type="button" onClick={() => setSaid(null)} className="text-quiet hover:text-ink">
            Close
          </button>
        </p>
      )}
      <footer aria-label="About the open file" className="flex h-6 shrink-0 items-center overflow-hidden border-t border-line bg-canvas px-1.5 text-xs whitespace-nowrap text-quiet pointer-coarse:h-9">
        {git.data && (
          <button type="button" title="Show the changes" onClick={() => list("changes")} className="flex h-full min-w-0 items-center gap-1.5 px-1.5 hover:bg-hover hover:text-ink">
            <Icon name="branch" size={13} className="shrink-0" />
            <span className="truncate">{git.data.branch ?? "On no branch"}</span>
            {count > 0 && <span className="shrink-0 max-sm:hidden">{count.toLocaleString("en")} changed</span>}
            {(git.data.unsent ?? 0) > 0 && <span className="shrink-0 max-sm:hidden">{git.data.unsent} to push</span>}
          </button>
        )}
        {inStatus && (
          <span role="status" className="min-w-0 truncate px-1.5 text-ink">
            {said.words}
          </span>
        )}
        {/* The open file says the rest, see TextFile. */}
        <div ref={setStatus} className="flex h-full min-w-0 flex-1 items-center" />
      </footer>
      {changing && <ChangeThis client={client} data={data} desk={desk} path={changing.path} lines={changing.lines} done={(words) => (setChanging(null), setSaid({ words, bad: false }))} toChat={() => (setChanging(null), show({ page: "agent" }))} onClose={() => setChanging(null)} />}
      {finding !== null && <QuickOpen key={finding} client={client} threadId={threadId} recent={inTurn(recent, desk, focus)} commands={commands} start={finding} open={(path, line) => (open(path, line), focusSoon())} onClose={() => setFinding(null)} />}
    </div>
  );
}

/** What is not committed in another repo of the chat. */
function AlsoChanged({ client, threadId, open }: { client: WsClient; threadId: string; open: (diff: DiffOf) => void }) {
  const files = useAnswer(client, "code.state", { threadId }, ["files"]).data?.files ?? [];
  if (files.length === 0) return null;
  return (
    <div className="max-h-52 shrink-0 overflow-y-auto border-b border-line px-1.5 py-1">
      <ChangedTree files={files} row={(f, depth) => <Row path={f.path} from={f.from} kind={(f.now ?? f.staged)!} secret={f.secret} depth={depth} on={false} open={() => open(f.now === null ? { of: "staged", path: f.path, from: f.from } : { of: "now", path: f.path, from: null })} />} />
    </div>
  );
}

/** What was not saved when the chat's files went away. */
function Leftovers({ desk }: { desk: Desk }) {
  const [list, setList] = useState<Draft[]>([]);
  useEffect(() => void desk.leftovers().then(setList), [desk]);
  if (list.length === 0) return null;
  return (
    <section aria-label="Text that was not saved" className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-5">
      <h2 className="text-base font-medium">You had not saved this</h2>
      <p className="text-quiet">It is kept in this browser. Copy what you need.</p>
      {list.map((d) => (
        <details key={d.path} className="rounded-md border border-line p-3">
          <summary className="font-mono text-sm [overflow-wrap:anywhere]">{d.path}</summary>
          <Button className="my-3" onClick={() => void navigator.clipboard.writeText(d.text)}>
            Copy the text
          </Button>
          <Exact className="max-h-80 overflow-y-auto">{d.text}</Exact>
        </details>
      ))}
    </section>
  );
}

/** Files that were open, newest first. */
function useRecent(file: string | null): readonly string[] {
  const list = useRef<string[]>([]);
  if (file !== null && list.current[0] !== file) list.current = [file, ...list.current.filter((f) => f !== file)].slice(0, 50);
  return list.current;
}
