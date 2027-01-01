import { isKey, isSecond, onKeys, ownKeys, pressed, withKeys } from "../../logic/keys.ts";
import { Fragment, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, useSyncExternalStore } from "react";
import { atWork } from "../../../../shared/states.ts";
import type { MethodParams, PartLine, Project, Thread } from "../../../../shared/protocol.ts";
import { whoAnswers } from "../../../../shared/providers.ts";
import { WITHOUT_REPO } from "../../../../shared/withoutRepo.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import type { Choice } from "../../logic/pick.ts";
import { chatViewHref, firstTab, HREF, newChatHref, readChatView, SIDE_TABS, toPart, type ChatView, type SideTab } from "../../logic/route.ts";
import { rememberView } from "../../logic/chatMemory.ts";
import { insertMention } from "../../logic/mention.ts";
import { terminalCommand } from "../../logic/claudeSessions.ts";
import { fitting, hasGit, placesOf, placeText, wholePull } from "../../logic/parts.ts";
import { OpenPath } from "../../logic/paths.ts";
import { rowsOf } from "../../logic/loaded.ts";
import { isActive } from "../../logic/timeline.ts";
import { openTab, sideTabs, type Filled } from "../../logic/tabs.ts";
import { Who } from "../../logic/who.ts";
import { kept, type Spot } from "../../rpc/kept.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { isLive } from "../../logic/auto.ts";
import { RunningBeside } from "./RunningBeside.tsx";
import { SwitchCard } from "./SwitchCard.tsx";
import { AutoAsk, AutoBar, HaltButton, HaltError, PauseButton } from "../auto/InChat.tsx";
import { OfChat, WritingCards } from "../artifacts/Card.tsx";
import { Blank, Bones, Button, ErrorText, IconButton, Link, Menu, type MenuItem } from "../bits.tsx";
import { goTo, Past, Seen, useAction, useAnswer, useConnection, useQuery, useThread, useWidth } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { loadEditor } from "../code/editor.ts";
import { inSpareTime, later } from "../later.tsx";
import { RepoSettings } from "../RepoSettings.tsx";
import { TextPicture } from "../Pictures.tsx";
import { TakeBack } from "./Getting.tsx";
import { settledStamp, WritePlan } from "./Decisions.tsx";
import { PullButton, usePulls, usePullWords, type PullWords } from "../pull/PullPanel.tsx";
import { OfPart, PartAsks, PartsInHead } from "./Parts.tsx";
import { Beside } from "./Beside.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { SidePanel } from "./SidePanel.tsx";
import { ConnectDialog } from "./ConnectDialog.tsx";
import { useBackTo, useJump } from "./jump.ts";
import { useNewest } from "./newest.ts";
import { ConnectRepo, JumpTo, Rows } from "./Rows.tsx";
import { Scroller } from "./Scroller.tsx";
import { Write } from "./Write.tsx";

/** A big part of the app, so it comes when it is needed. */
const CodePage = later(() => import("../code/CodePage.tsx").then((m) => m.CodePage));
const Terminals = later(() => import("../code/Terminals.tsx").then((m) => m.Terminals));

const NONE: readonly PartLine[] = [];
/** `width` below this shows one thing at a time. */
const TWO_FIT = 900;
/** Below this the head keeps only what is used all the time; the rest is in its menu. */
const ONE_ROW = 768;
/** Code beside the chat: its usual part of the width, in 1/10000, and the least of each. */
const CODE_SHARE = 6000;
const LEAST_CODE = 480;
const LEAST_CHAT = 360;

/** What was opened with "+" in this chat, until it is closed. */
function useOpened(threadId: string): [readonly SideTab[], (next: readonly SideTab[]) => void] {
  const key = `z7:tabs:${threadId}`;
  const [opened, setOpened] = useState<readonly SideTab[]>(() => {
    const kept = localStorage.getItem(key)?.split(",") ?? [];
    return SIDE_TABS.filter((t) => kept.includes(t));
  });
  return [
    opened,
    (next) => {
      setOpened(next);
      try {
        if (next.length === 0) localStorage.removeItem(key);
        else localStorage.setItem(key, next.join());
      } catch {
        // Only not kept.
      }
    },
  ];
}

export function ChatPage({ top, openMenu, client, threadId, project, repoId, name, threads, repos, draft, draftOf, spot }: { /** Where it was read last time. Null = at the newest message. */ spot: Spot | null; /** The first row on a phone, for as long as there is no chat to show. */ top: ReactNode; openMenu: () => void; client: WsClient; threadId: string; project: Project | undefined; /** What the server knows the repo by, see App. */ repoId: string | undefined; /** The repo as the left bar calls it. */ name: string; threads: readonly Thread[]; /** All there are, to connect one. */ repos: readonly Choice[]; draft: ChatDraft; draftOf: (about: string) => ChatDraft }) {
  useSyncExternalStore(onKeys, ownKeys);
  const { status, message, data, older, live } = useThread(client, threadId);
  /** Also the list may be from before, or the connection gone for long. */
  const past = use(Past) || status === "kept";
  const agents = useAnswer(client, "helpers.list", { threadId }, ["helpers"]);
  const parts = agents.data?.parts ?? NONE;
  /** From before: those with an agent of their own there. */
  const withAgent = useMemo(() => parts.filter((p) => p.agent), [parts]);
  const open = useConnection(client) === "open";
  /** What is shown is so now, so it can be pressed. */
  const connected = live;
  const query = useQuery();
  /** The list on the left knows the chat before its messages are here, so nothing beside it has to wait for them. */
  const head = data?.thread ?? threads.find((t) => t.id === threadId) ?? null;
  /** No repo: only the conversation, what Claude made to look at, and what it was given. */
  const plain = (head?.projectId ?? repoId) === WITHOUT_REPO;
  const place = useMemo(() => {
    const at = readChatView(query);
    return !plain || parts.length > 0 ? at : { ...at, page: "agent" as const };
  }, [query, plain, parts.length > 0]);
  // Keep the file, side tab and which repo, so opening this chat again goes back to the same place.
  useEffect(() => {
    rememberView(threadId, { page: place.page, open: place.open, at: place.at, list: place.list, diff: place.diff, tab: place.tab, part: place.part });
  }, [threadId, place.page, place.open, place.at, place.list, place.diff, place.tab, place.part]);
  /** On a phone the terminal is on the screen alone, so whatever else is opened takes its place. */
  const oneThing = useRef(false);
  /** Agent and code are side by side on the screen now. */
  const bothOn = useRef(false);
  const show = useCallback((patch: Partial<ChatView>) => {
    const closes = oneThing.current && ("page" in patch || "view" in patch || "tab" in patch);
    // Beside the code there is only the chat: its details open on their own page.
    const leaves = bothOn.current && ("view" in patch || "tab" in patch) && !("page" in patch);
    goTo(chatViewHref(threadId, { ...readChatView(location.search), ...(leaves ? { page: "agent" as const } : {}), ...(closes ? { term: null } : {}), ...patch }), { replace: true });
  }, [threadId]);
  const isCode = place.page === "code";
  const hasCode = head !== null && (!plain || parts.length > 0);
  const isRead = data !== null && !data.rest;
  // The messages go first.
  useEffect(() => (hasCode && isRead ? inSpareTime(CodePage.load, loadEditor) : undefined), [hasCode, isRead]);
  /** Once looked at, both stay as they are while the other is on the screen. */
  const [codeSeen, setCodeSeen] = useState(isCode);
  if (isCode && !codeSeen) setCodeSeen(true);
  useEffect(() => {
    if (!hasCode) return;
    const jump = (e: KeyboardEvent) => {
      const two = !isSecond(e) && isKey("two", e);
      if (isSecond(e) || (!two && !isKey("code", e))) return;
      if (!e.metaKey && (e.target as Element | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      e.stopPropagation();
      const at = readChatView(location.search);
      show(two ? { page: "code", beside: !(at.page === "code" && at.beside) } : { page: at.page === "code" ? "agent" : "code" });
    };
    window.addEventListener("keydown", jump, true);
    return () => window.removeEventListener("keydown", jump, true);
  }, [show, hasCode]);
  /** Only a folder on the list of another chat: it is looked at there. */
  const listOf = data && data.runs.length === 0 ? data.thread.partOf : null;
  useEffect(() => {
    if (listOf !== null) goTo(chatViewHref(listOf, { ...readChatView(""), ...toPart(threadId), tab: "changes" }), { replace: true });
  }, [listOf, threadId]);
  const folder = data?.thread.worktreePath ?? null;
  const opener = useMemo(() => ({ folder, open: (path: string, at: number | null) => show({ ...toPart(null), page: "code", open: path, at }), picture: (path: string, name: string) => <TextPicture src={`/api/chat-file?chat=${threadId}&path=${encodeURIComponent(path)}`} name={name} path={path} /> }), [folder, show, threadId]);
  /** In which repo it was opened by a click, not by a reload: there one is started if none is. */
  const [termAsked, setTermAsked] = useState<string | null>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const width = useWidth(box);
  const wide = width >= TWO_FIT;
  const narrow = width < ONE_ROW;
  oneThing.current = narrow;
  const isTwo = isCode && hasCode && place.beside === true && wide;
  bothOn.current = isTwo;
  const codeOnly = isCode && !isTwo;
  const [codeShare, setCodeShare] = useSize("code-beside-chat", CODE_SHARE, 1, () => 9999);
  const codeWidth = (px: number) => Math.round(Math.max(LEAST_CODE, Math.min(width - LEAST_CHAT, px)));
  /** For Code: "back to the chat" has nothing to do when it is there. */
  const showCode = useCallback((patch: Partial<ChatView>) => show(isTwo && patch.page === "agent" && !("view" in patch) ? { ...patch, page: "code" } : patch), [show, isTwo]);
  const projectId = head?.projectId;
  // The page asks before the chat is there; "" is no repo.
  const clone = useAnswer(client, "clone.get", { projectId: projectId ?? "-" }, ["clones", "repos"]).data?.clone ?? null;
  const autoAnswer = useAnswer(client, "auto.get", { threadId }, ["auto", "plans", "decisions"]);
  const auto = autoAnswer.data;
  const round = auto?.round ?? null;
  const rows = useMemo(() => (data ? rowsOf(data) : []), [data]);
  const to = place.msg ?? null;
  const [spotAt] = useState(to === null ? (spot?.item ?? null) : null);
  const drawn = useNewest(rows, data === null || data.cursor === null ? null : older, to ?? spotAt);
  const keepSpot = useCallback((at: Omit<Spot, "chat"> | null) => kept.saveSpot(threadId, at), [threadId]);
  const back = useBackTo(spotAt, data, live, older);
  useJump({ to, box, data, older, done: useCallback(() => show({ msg: null }), [show]) });
  const ownBranch = head ? (head.branch ?? (head.workspaceKind === "existing" ? head.baseRef : null)) : null;
  const places = useMemo(() => placesOf(plain ? null : { threadId, repo: name, branch: ownBranch }, parts), [plain, threadId, name, ownBranch, parts]);
  /** The repo that Changes, Code and the terminal are about. */
  const here = places.find((p) => p.threadId === place.part) ?? places[0];
  const pulls = usePulls(client, parts.length === 0 ? [] : places.filter(hasGit).map((p) => p.threadId), place.tab === "pull");
  const pullWords = usePullWords(client, hasCode ? threadId : null);
  const changes = useAnswer(client, "changes.get", hasCode && here ? { threadId: here.threadId } : null, ["files"]);
  const page = useAnswer(client, "preview.has", head !== null && !plain ? { threadId } : null, ["preview", "files"]).data?.page;
  const flowsOf = here && hasGit(here) ? (here.part?.projectId ?? projectId) : undefined;
  const flows = useAnswer(client, "workflows.get", flowsOf === undefined ? null : { projectId: flowsOf, ...(here?.branch ? { branch: here.branch } : {}) }, ["workflows", "files"]).data;
  // A repo whose workflows are all in its submodules, or in the repo linked to it, has the tab too.
  const beside = useAnswer(client, "workflows.related", flowsOf === undefined ? null : { projectId: flowsOf }, ["workflows", "files"]).data;
  const has = useAnswer(client, "thread.has", { threadId }, ["plans", "checklist", "artifacts", "tickets", "decisions", "memory"]);
  // What it was given and what was settled comes with the messages.
  const said = useMemo(() => data && `${data.runs.length} ${settledStamp(data)}`, [data]);
  const { refresh: lookAgain } = has;
  useEffect(() => lookAgain(), [lookAgain, said]);
  const agentsHere = useMemo(() => ({ ...agents, data: agents.data && { ...agents.data, parts: withAgent } }), [agents.data, agents.error, withAgent]);
  const [opened, setOpened] = useOpened(threadId);
  const [full, setFull] = useState(false);
  const leaveFull = useCallback(() => setFull(false), []);
  /** All changes on the whole screen, and from where they were opened. */
  const [allFrom, setAllFrom] = useState<"agent" | "code" | null>(null);
  /** The tab the page picked by itself. */
  const sideKey = JSON.stringify(["side", { threadId }]);
  const [keptTab] = useState(() => kept.answer(sideKey) as SideTab | undefined);
  const wasTab = useRef<SideTab | null>(keptTab ?? null);
  const savedTab = useRef(wasTab.current);
  useEffect(() => {
    if (wasTab.current !== savedTab.current) kept.saveAnswer(sideKey, (savedTab.current = wasTab.current));
  });

  const hasFolder = here !== undefined && (here.part !== null || (data !== null && data.thread.worktreePath !== null));
  const hasTerminal = hasFolder && data?.thread.archivedAt === null;
  /** Where the keyboard was before it. */
  const beforeTerm = useRef<Element | null>(null);
  const toggleTerminal = () => {
    if (place.term !== null) {
      show({ term: null });
      const back = beforeTerm.current;
      return void requestAnimationFrame(() => back instanceof HTMLElement && back.isConnected && back.focus());
    }
    beforeTerm.current = document.activeElement;
    setTermAsked(here?.threadId ?? null);
    leaveFull();
    show({ term: 1 });
  };
  /** One of the preview's programs in a terminal of its own below, the way the preview starts it. */
  const inTerminal = async (part: string | null, run: boolean) => {
    const term = await openWith(threadId, { preview: { part, run } });
    leaveFull();
    show({ ...toPart(null), term });
  };
  /** A play button of an open file. */
  const play = async (path: string, id: string) => {
    const term = await openWith(here!.threadId, { play: { path, id } });
    leaveFull();
    show({ term });
  };
  /** Gives back the number of the terminal it runs in. */
  const openWith = async (of: string, what: Partial<Pick<MethodParams<"terminal.open">, "preview" | "play">>): Promise<number> => {
    const { sizeFor } = await import("../code/Terminals.tsx");
    const { id } = await client.request("terminal.open", { threadId: of, ...sizeFor({ clientWidth: document.querySelector("main")?.clientWidth ?? 700, clientHeight: 280 }), ...what });
    const { terminals } = await client.request("terminal.list", { threadId: of });
    return terminals.find((t) => t.id === id)?.number ?? 1;
  };
  const termKey = useRef<(() => void) | null>(null);
  termKey.current = hasTerminal ? toggleTerminal : null;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (isSecond(e) || !isKey("terminal", e) || !termKey.current || document.querySelector("dialog[open]")) return;
      // Of Ctrl and a letter a terminal makes something itself.
      if (/^ctrl\+[a-z]$/.test(pressed(e)) && (e.target as Element | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      e.stopPropagation();
      termKey.current();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
  useEffect(() => (hasTerminal ? inSpareTime(Terminals.load) : undefined), [hasTerminal]);
  /** Which repo to connect: one by name, or "" to pick. Null = the dialog is closed. */
  const [connecting, setConnecting] = useState<string | null>(null);

  if (status === "gone") {
    return (
      <>
        {top}
        <Blank title="This chat is gone">
          <p className="text-quiet">{message}</p>
          <Link href={HREF.home} className="text-accent underline">
            Go to the start page
          </Link>
        </Blank>
      </>
    );
  }
  if (status === "error") {
    return (
      <>
        {top}
        <Blank title="This chat could not be loaded">
          <ErrorText>{message}</ErrorText>
          <Button onClick={() => location.reload()}>Reload the page</Button>
        </Blank>
      </>
    );
  }
  if (!data)
    return (
      <>
        {top}
        {open ? <Coming name={name} title={head?.title ?? ""} branch={ownBranch} wide={wide && place.view !== "chat" && (place.view !== null || wasTab.current !== null)} /> : <Blank title="Connecting…" />}
      </>
    );

  const { thread, runs } = data;
  const who = whoAnswers(thread.model);
  // Until Claude has it, stopping means taking it back.
  const takeBack = (words: string) => (
    <TakeBack client={client} threadId={threadId} connected={connected} draftOf={draftOf}>
      {words}
    </TakeBack>
  );
  const addTo = (threadId: string) => (words: string) => {
    const other = draftOf(`chat:${threadId}`);
    const { text } = other.getState();
    other.change({ text: insertMention(text, text.length, text.length, words).text });
    openPart(threadId);
  };
  const addToChat = (words: string) => {
    const { text } = draft.getState();
    draft.change({ text: insertMention(text, text.length, text.length, words).text });
    if (isTwo) return;
    show({ page: "agent", view: place.view === "side" ? (wide ? "both" : "chat") : place.view });
  };
  const running = runs.find(isActive);
  const last = runs.findLast((r) => r.status !== "queued" && r.status !== "cancelled");
  const pull = () => show({ ...toPart(null), page: "agent", tab: "pull", view: wide ? "both" : "side" });
  const openPart = (agent: string) => show({ page: "agent", tab: "agents", agent, view: wide ? "both" : "side" });
  /** Looks at one of the places: an old one's agent, else what is in it. */
  const openPlace = (id: string) => {
    const at = places.find((p) => p.threadId === id);
    if (isCode || !at || !hasGit(at)) return show({ ...toPart(id === threadId ? null : id), page: "code" });
    if (at.part?.agent) return openPart(id);
    show({ ...toPart(id), page: "agent", tab: "changes", view: wide ? "both" : "side" });
  };
  /** A part of another chat gets no repos of its own. */
  const mayConnect = thread.partOf === null && thread.archivedAt === null && !clone;
  const connector = !mayConnect ? null : { has: (repo: string) => places.some((p) => p.repo.toLowerCase() === repo.toLowerCase()), open: setConnecting };
  const leads = thread.partOf === null ? undefined : threads.find((t) => t.id === thread.partOf);
  const canPlan = thread.mode === "brainstorm" && thread.archivedAt === null && !clone && last?.status === "completed" && last.source !== "terminal" && thread.badge !== "question" && !runs.some((r) => r.status === "queued");
  const own = thread.workspaceKind === "existing";
  const known: Filled = {
    steps: round !== null,
    checklist: has.data?.checklist ?? false,
    agents: withAgent.length + (agents.data?.helpers.length ?? 0) > 0,
    resources: parts.length > 0 || (has.data?.resources ?? false),
    plan: has.data?.plan ?? data.items.some((i) => i.type === "proposed_plan"),
    decisions: has.data?.decisions ?? false,
    // Until git has answered: what the answers so far changed.
    changes: changes.data ? changes.data.files.length > 0 : data.checkpoints.some((c) => c.files.length > 0),
    pull: places.some((p) => p.part !== null && hasGit(p)) || pullWords !== null,
    artifacts: has.data?.artifacts ?? false,
  };
  const allKnown = [has, agents, autoAnswer, ...(hasCode ? [changes] : [])].every((a) => a.data !== null || a.error !== null);
  // Until all is here, the one from last time stays where it was.
  const filled = allKnown || wasTab.current === null ? known : { ...known, [wasTab.current]: true };
  const { tabs, more } = sideTabs({ plain, parts: parts.length > 0, noGit: changes.data?.state === "plain", page: page === true, flows: (flows?.workflows.length ?? 0) > 0 || (beside?.related.length ?? 0) > 0 || places.filter(hasGit).length > 1, filled, opened, asked: place.tab });
  const tab = openTab({ tabs, filled, asked: place.tab, was: wasTab.current, first: plain && thread.mode !== "plan" ? "agents" : firstTab(thread.mode, round !== null) });
  if (place.tab === null && allKnown) wasTab.current = tab !== null && filled[tab] ? tab : null;
  /** Also one that is empty and was opened by hand, or is named in the address. */
  const isAny = tabs.some((t) => filled[t.id] || t.closes) || (tab !== null && tab === place.tab);
  const view = isTwo ? "chat" : wide ? (place.view ?? (isAny ? "both" : "chat")) : place.view === "side" ? "side" : "chat";
  const isFull = full && !isCode && view !== "chat" && (tab === "preview" || tab === "map");
  if (full && !isFull) setFull(false);
  const isAll = allFrom !== null && !isCode && view !== "chat" && tab === "changes";
  if (allFrom !== null && !isAll) setAllFrom(null);
  const showAll = (on: boolean) => {
    if (!on && allFrom === "code") show({ page: "code" });
    setAllFrom(on ? "agent" : null);
  };
  const allFromCode = () => {
    setAllFrom("code");
    show({ page: "agent", tab: "changes", view: wide ? "both" : "side" });
  };
  const side = {
    tabs,
    more,
    tab,
    add: (id: SideTab) => {
      setOpened([...opened.filter((t) => t !== id), id]);
      show({ tab: id });
    },
    close: (id: SideTab) => {
      setOpened(opened.filter((t) => t !== id));
      if (tab === id) show({ tab: null, view: wide ? "both" : "side" });
    },
  };
  const folders = parts.length === 0 ? null : { places, at: here?.threadId ?? threadId, pick: openPlace };
  const term = hasFolder ? place.term : null;
  /** One thing at a time. */
  const termAlone = narrow && term !== null;
  /** Beside the way back to the chat, while something else is on the screen. */
  const working = running && !past && (running.status === "waiting" ? <span aria-label={`${who} needs you`} className="size-1.5 rounded-full bg-ask" /> : <span aria-label={atWork(who, thread.waitsFor)} className="size-1.5 animate-pulse rounded-full bg-good" />);
  const halts = [
    running && clone && <Fragment key="back">{takeBack("Stop")}</Fragment>,
    isLive(round) && !clone && <PauseButton key="pause" client={client} threadId={threadId} round={round} connected={connected} />,
    running && !clone && (!isLive(round) || round.state === "paused") && <Stop key={running.id} client={client} threadId={threadId} connected={connected} asked={running.stopRequestedAt !== null} />,
  ].filter(Boolean);
  const halt = halts.length > 0 ? halts : null;
  /** They stand in the message box. Where that is not on the screen, in the head. */
  const haltInHead = codeOnly || view === "side" || termAlone ? halt : null;
  const where = (className: string) => (
    <h1 className={`flex min-w-0 items-center gap-1.5 text-sm ${className}`}>
      {leads && (
        <Link href={chatViewHref(leads.id, { ...readChatView(""), tab: "agents", agent: threadId })} className="flex shrink-0 items-center gap-1 text-quiet hover:text-ink" title={`This is a part of the chat ${leads.title}. Go there`}>
          <Icon name="back" size={14} />
          Main chat
        </Link>
      )}
      <Link href={newChatHref(thread.projectId)} className={`shrink-0 font-medium hover:underline ${plain && narrow ? "hidden" : ""}`} title={plain ? "Start another chat without a repo" : "Start another chat in this repo"}>
        {name}
      </Link>
      {(thread.branch ?? (own ? thread.baseRef : null)) !== null && (
        <>
          <span className="text-quiet">/</span>
          <span className="truncate font-mono text-xs text-quiet" title={own ? `Works in your own folder: ${thread.worktreePath ?? name}` : `Works in a separate copy: ${thread.worktreePath ?? ""}`}>
            {thread.branch ?? thread.baseRef}
          </span>
        </>
      )}
      {plain && mayConnect && parts.length === 0 && (
        <button type="button" onClick={() => setConnecting("")} className="shrink-0 text-quiet underline underline-offset-2 hover:text-ink">
          Connect a repo
        </button>
      )}
      <PartsInHead places={places.filter((p) => p.part !== null)} fits={Math.max(0, fitting(places, narrow ? 0 : width / 17) - (plain ? 0 : 1))} open={openPlace} />
    </h1>
  );
  /** Only this chat. The others stand in the list on the left. */
  const title = (className: string) => (
    <span className={`min-w-0 truncate text-sm ${className}`} title={thread.title}>
      {thread.title}
    </span>
  );
  return (
    <Past value={past}>
    <Who value={who}>
    <div ref={setBox} data-past={past || undefined} className="flex min-h-0 flex-1 flex-col">
      {connecting !== null && (
        <ConnectDialog
          client={client}
          threadId={threadId}
          repos={repos}
          wanted={connecting || null}
          first={plain}
          waits={plain && running !== undefined}
          onClose={() => setConnecting(null)}
          onDone={(id, folder) => {
            setConnecting(null);
            if (id !== threadId) show({ ...toPart(id), ...(folder ? { page: "code" } : { page: "agent", tab: "changes", view: wide ? "both" : "side" }) });
          }}
        />
      )}
      {narrow ? (
        <header className="relative border-b border-line">
          <div className="flex min-h-11 flex-wrap items-center gap-2 px-2 py-1">
            <span className="contents md:hidden">
              <IconButton icon="menu" label="Show repos and chats" onClick={openMenu} />
            </span>
            <div role="group" aria-label="What to show" className="segments">
              <button type="button" aria-pressed={!termAlone && !isCode && view === "chat"} onClick={() => show({ page: "agent", view: "chat" })}>
                Chat
                {isCode && working}
              </button>
              <button type="button" aria-pressed={!termAlone && !isCode && view === "side"} onClick={() => show({ page: "agent", view: "side" })}>
                Details
              </button>
              {hasCode && (
                <button type="button" aria-pressed={!termAlone && isCode} onClick={() => show({ page: "code" })}>
                  Code
                </button>
              )}
            </div>
            <div className="ml-auto flex items-center gap-2">
              {haltInHead}
              <More pull={plain ? null : pullWords} command={terminalCommand(thread)} terminal={hasTerminal ? { text: term === null ? "Open the terminal" : "Hide the terminal", onPick: toggleTerminal } : null} openPull={pull} connect={mayConnect ? { text: plain ? "Connect a repo" : "Add another repo or folder", onPick: () => setConnecting("") } : null} newChat={{ text: `New chat ${plain ? "without a repo" : `in ${name}`}`, onPick: () => goTo(newChatHref(thread.projectId)) }} />
            </div>
          </div>
          <div className="flex items-center gap-3 px-3">
            {where("max-w-[38%] shrink-0")}
            <span aria-hidden className="h-4 border-l border-edge" />
            {title("flex-1 py-2")}
          </div>
        </header>
      ) : (
        <header className={`relative flex min-h-11 items-center gap-x-3 border-b border-line px-3 ${wide ? "" : "flex-wrap"}`}>
          <nav aria-label="Agent or code" className={!hasCode ? "hidden" : "segments my-1.5"}>
            <button type="button" aria-current={!isCode ? "page" : undefined} title={withKeys(`The chat with ${who}`, "code")} onClick={() => show({ page: "agent" })}>
              Agent
              {codeOnly && working}
            </button>
            {wide && (
              <button type="button" aria-current={isTwo ? "page" : undefined} title={withKeys("The chat on the left, the files on the right", "two")} onClick={() => show({ page: "code", beside: true })}>
                Side by side
              </button>
            )}
            <button type="button" aria-current={codeOnly ? "page" : undefined} title={withKeys("All files of this branch, to change them yourself", "code")} onClick={() => show({ page: "code", beside: false })}>
              Code
            </button>
          </nav>
          {where(wide ? `${parts.length > 0 ? "max-w-[50%]" : "max-w-[34%]"} shrink-0` : "min-w-40 flex-1")}
          {title(wide ? "flex-1" : "order-1 basis-full pb-2")}
          <div className={`ml-auto flex shrink-0 items-center gap-2 ${plain ? "my-1.5" : ""}`}>
            {hasTerminal && <IconButton icon="terminal" label={withKeys(`${term === null ? "Open" : "Hide"} the terminal`, "terminal")} aria-pressed={term !== null} onClick={toggleTerminal} className={term !== null ? "bg-picked text-ink" : ""} />}
            {hasCode && <PullButton words={pullWords} whole={parts.length > 0 ? wholePull(places, pulls.views) : null} shown={!isCode && view !== "chat" && tab === "pull"} open={pull} />}
            {haltInHead}
            <div role="group" aria-label="What to show" className={isCode ? "hidden" : "segments"}>
              {([["chat", "Chat"], ...(wide ? [["both", "Both"] as const] : []), ["side", "Details"]] as const).map(([id, words]) => (
                <button key={id} type="button" aria-pressed={view === id} onClick={() => show({ view: id })}>
                  {words}
                </button>
              ))}
            </div>
          </div>
        </header>
      )}
      <div className={`${termAlone ? "hidden" : "flex"} min-h-0 flex-1`}>
      <Seen value={!codeOnly && !termAlone}>
      <div className={`${codeOnly ? "hidden" : "flex"} min-h-0 min-w-0 flex-1`}>
        <section aria-label="Chat" className={`${view === "side" ? "hidden" : "flex"} min-w-0 flex-1 flex-col`}>
          <Scroller asking={running?.status === "waiting"} working={running !== undefined} waitsFor={thread.waitsFor} older={drawn.older} hidden={drawn.hidden} cut={data.cut === true} rest={data.rest || back} live={live} spot={to === null ? spot : null} onSpot={keepSpot}>
            {rows.length === 0 && runs.length === 0 && <p className="py-12 text-center text-quiet">{plain ? "Nothing here yet. Write the first message." : `Nothing here yet. Tell ${who} what to do in this repo.`}</p>}
            <OpenPath value={plain ? null : opener}>
              <OfChat client={client} threadId={threadId} peek={place.tab === null && wide && place.view !== "chat" && (tab === null || tab === "artifacts" || !filled[tab])} open={(artifact) => show({ tab: "artifacts", artifact, version: null, view: wide ? "both" : "side" })}>
              <ConnectRepo value={connector}>
              <JumpTo value={to}>
              <Rows client={client} rows={drawn.rows} data={data} connected={connected} clone={clone} takeBack={clone && takeBack("Take it back")} onOpenPull={pull} onOpenChanges={() => show({ ...toPart(null), tab: "changes", view: wide ? "both" : "side" })} onOpenAgent={(agent) => show({ tab: "agents", agent, view: wide ? "both" : "side" })} onOpenPlan={(version) => show({ tab: "plan", plan: version === rows.findLast((r) => r.kind === "plan")?.plan.version ? null : version, view: wide ? "both" : "side" })} />
              </JumpTo>
              </ConnectRepo>
              <WritingCards />
              </OfChat>
            </OpenPath>
            {/* One that is open beside the chat shows its own card there. */}
            <PartAsks client={client} parts={view === "both" && tab === "agents" ? withAgent.filter((p) => p.threadId !== place.agent) : withAgent} connected={connected} open={openPart} />
            {round?.ask && <AutoAsk key={round.ask.decisionId} client={client} ask={round.ask} connected={connected} />}
            {canPlan && <WritePlan key={last!.id} client={client} threadId={threadId} connected={connected} />}
            <RepoSettings client={client} project={clone ? undefined : project} />
          </Scroller>
          {view === "chat" && round && <AutoBar round={round} open={() => show({ tab: "steps", view: wide ? "both" : "side" })} />}
          <SwitchCard client={client} threadId={threadId} connected={connected} />
          <RunningBeside client={client} threadId={threadId} items={data.items} connected={connected} />
          <Write client={client} data={data} repoId={repoId ?? thread.projectId} draft={draft} connected={connected} byItself={isLive(round)} needsClaude={thread.partOf !== null ? "This chat does a part for another chat. Only Claude can do that." : parts.length > 0 ? "This chat works in more than one folder. Only Claude can do that." : null} halt={haltInHead ? null : halt} />
        </section>
        {view !== "chat" && (
          <Beside both={view === "both"} full={isFull} leaveFull={leaveFull}>
            <SidePanel client={client} data={data} connected={connected} place={place} side={side} full={isFull} setFull={setFull} all={isAll} setAll={showAll} terminal={hasTerminal ? inTerminal : null} auto={round && auto} show={show} draft={draft} draftOf={draftOf} agents={agentsHere} places={places} pulls={pulls} connect={mayConnect ? () => setConnecting("") : null} toChat={() => (leaveFull(), show({ page: "agent", view: wide ? "both" : "chat" }))} />
          </Beside>
        )}
      </div>
      </Seen>
      {isTwo && <Divider label="Width of the code" size={codeWidth((codeShare / 10_000) * width)} onSize={(px) => setCodeShare((codeWidth(px) / width) * 10_000)} onUsual={() => setCodeShare(CODE_SHARE)} grows="left" />}
      {codeSeen && (
        <Seen value={isCode && !termAlone}>
        <div className={`${isCode ? "flex" : "hidden"} min-h-0 min-w-0 flex-col ${isTwo ? "" : "flex-1"}`} style={isTwo ? { flex: `0 0 ${codeShare / 100}%`, minWidth: LEAST_CODE, maxWidth: `calc(100% - ${LEAST_CHAT}px)` } : undefined}>
          {here?.part ? (
            <OfPart key={here.threadId} client={client} threadId={here.threadId}>
              {(data) => <CodePage client={client} data={data} place={place} visible={isCode} show={showCode} folders={folders} play={hasTerminal ? play : null} seeAll={allFromCode} addToChat={here.part!.agent ? addTo(here.threadId) : (words) => addToChat(`In ${placeText(here)}: ${words}`)} />}
            </OfPart>
          ) : (
            <CodePage client={client} data={data} place={place} visible={isCode} show={showCode} folders={folders} play={hasTerminal ? play : null} seeAll={allFromCode} addToChat={addToChat} />
          )}
        </div>
        </Seen>
      )}
      </div>
      {term !== null && here && <Terminals key={here.threadId} client={client} threadId={here.threadId} shown={term} where={parts.length > 0 ? placeText(here) : null} alone={termAlone} asked={termAsked === here.threadId} locked={thread.archivedAt !== null} show={(term) => show({ term })} />}
    </div>
    </Who>
    </Past>
  );
}

/** The chat before its messages are here: what is known of it stands, the rest is grey. */
function Coming({ name, title, branch, wide }: { name: string; title: string; branch: string | null; /** The details stood beside it last time. */ wide: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-11 items-center gap-3 border-b border-line px-3 text-sm">
        <h1 className="flex min-w-0 shrink-0 items-center gap-1.5">
          <span className="font-medium">{name}</span>
          {branch !== null && <span className="max-w-48 truncate font-mono text-xs text-quiet">/ {branch}</span>}
        </h1>
        <span className="min-w-0 truncate">{title}</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="mx-auto flex min-h-0 w-full max-w-(--chat-width) flex-1 flex-col justify-end gap-8 overflow-hidden px-5 py-5">
            <Bones lines={5} />
            <span aria-hidden="true" className="h-10 w-2/5 shrink-0 animate-late self-end rounded-lg bg-raised" />
            <Bones lines={4} />
          </div>
          <div className="mx-auto w-full max-w-(--chat-width) px-5 pb-4">
            <div aria-hidden="true" className="h-24 rounded-lg border border-line" />
          </div>
        </div>
        {wide && (
          <div className="w-[42%] border-l border-line px-5 py-5">
            <Bones lines={6} />
          </div>
        )}
      </div>
    </div>
  );
}

/** What has no room in a narrow head. */
function More({ pull, command, terminal, openPull, connect, newChat }: { /** Null = nothing to send or to see. */ pull: PullWords | null; /** Goes on with it in the terminal. */ command: string | null; terminal: MenuItem | null; openPull: () => void; connect: MenuItem | null; newChat: MenuItem }) {
  return <Menu label="More for this chat" className="size-8! pointer-coarse:size-10!" items={[...(pull ? [{ text: pull.merged ? `${pull.text}, merged` : pull.text, onPick: openPull }] : []), ...(terminal ? [terminal] : []), ...(connect ? [connect] : []), ...(command ? [{ text: "Copy the command for the terminal", onPick: () => void navigator.clipboard.writeText(command) }] : []), newChat]} />;
}

function Stop({ client, threadId, connected, asked }: { client: WsClient; threadId: string; connected: boolean; asked: boolean }) {
  const stop = useAction();
  return (
    <>
      <HaltError>{stop.error}</HaltError>
      <HaltButton icon="stop" label={stop.phase === "ready" && !asked ? "Stop" : "Stopping…"} title={stop.phase === "ready" && !asked ? "Stop this answer" : "Stopping…"} tone="bad" disabled={stop.phase !== "ready" || !connected || asked} onClick={() => void stop.run(() => client.request("thread.stop", { threadId }))} />
    </>
  );
}
