import { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ChecklistCounts, Thread } from "../../../shared/protocol.ts";
import { providerOf, PROVIDERS } from "../../../shared/providers.ts";
import { notHere } from "../../../shared/notHere.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import { needText } from "../logic/automations.ts";
import { checklistHref } from "../logic/checklist.ts";
import { terminalCommand } from "../logic/claudeSessions.ts";
import { leftText } from "../logic/copies.ts";
import { plainError } from "../logic/errors.ts";
import { firstChats, wholeMark } from "../logic/parts.ts";
import { chatHref, HREF, newChatHref, type Route } from "../logic/route.ts";
import { rememberedQuery } from "../logic/chatMemory.ts";
import { findSettings, settingsHref, settingsPageOf } from "../logic/settingsPages.ts";
import { keyText } from "../logic/palette.ts";
import type { Choice } from "../logic/pick.ts";
import { age, cards, isSettled, listProblem, OPEN_FOLDER, search, pastText, shortAge, tree, type Card, type Hits, type PartChat, type RemoteRow, type RepoRow, type Tone } from "../logic/sidebar.ts";
import type { ShellState } from "../rpc/shellStore.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Brand, Button, Dialog, ErrorText, IconButton, Link, Menu, TextField, Tile, type MenuItem } from "./bits.tsx";
import { Confirm } from "./Confirm.tsx";
import { FolderPicker } from "./FolderPicker.tsx";
import { SetupDialog } from "./SetupDialog.tsx";
import { goTo, Past, useAction, useAnswer, useNow, useQuery, useRoute, warmThread } from "./hooks.ts";
import { Icon, type IconName } from "./icons.tsx";
import { ProviderIcon } from "./ProviderIcon.tsx";
import { useGlide } from "./glide.ts";
import { AppNews } from "./AppNews.tsx";
import { SaidHits } from "./SaidHits.tsx";
import { Select } from "./Select.tsx";

/** A state in the corner of a card, in its colour. */
const SAID: Record<Tone, string> = { busy: "text-accent", done: "text-quiet", ask: "text-ask", bad: "text-bad", quiet: "text-quiet" };
const ACCOUNT_KEY = "z7:account";
const REPO_KEY = "z7:chats-of";
const PART_KEY = "z7:bar";
const GROUP_KEY = "z7:by-repo";
const FOLDED_KEY = "z7:folded";
const FEW_SETTLED = 8;
/** What the bar shows, one at a time. */
const BAR = { threads: "Threads", github: "GitHub", archive: "Archive" } as const;
type BarPart = keyof typeof BAR;
const FEW_REMOTE = 8;
const FEW_CHATS = 10;
/** So many more with each press. */
const STEP = 40;
const MANY_HITS = 40;

const isBusy = (t: Thread) => t.runState === "running" || t.runState === "waiting" || t.runState === "queued";

/** What a dialog over the bar is about. */
type Doing = { what: "rename" | "fork" | "archive" | "settle" | "delete"; chat: Thread; repo?: undefined; settled?: boolean } | { what: "remove" | "find" | "setup"; repo: RepoRow };

export const Sidebar = memo(function Sidebar({ onGo, client, shell, route, places, onOpenRepo, onClose }: { /** Opens "Go to anything". */ onGo: () => void; client: WsClient; shell: ShellState; route: Route; /** Where a chat can start. */ places: readonly Choice[]; onOpenRepo: () => void; /** Set when it covers the page. */ onClose: (() => void) | null }) {
  const { data } = shell;
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState(() => localStorage.getItem(ACCOUNT_KEY));
  const [doing, setDoing] = useState<Doing | null>(null);
  const [part, setPart] = useState<BarPart>(() => {
    const kept = localStorage.getItem(PART_KEY) ?? "";
    return Object.hasOwn(BAR, kept) ? (kept as BarPart) : "threads";
  });
  const repos = useAnswer(client, "repos.list", {}, ["repos", "settings"]);
  const stopped = useAnswer(client, "limits.chat", { threadId: null }, ["limits", "settings"]).data?.hold != null;
  const needs = useAnswer(client, "automations.needs", {}, ["decisions", "automations", "jira", "inbox"]).data;
  const began = useAnswer(client, "automations.began", {}, ["automations"]).data?.chats;
  const tickets = useAnswer(client, "ticket.chats", {}, ["tickets"]).data?.chats;
  const lists = useAnswer(client, "checklist.counts", {}, ["checklist"]).data?.chats;
  const [failed, setFailed] = useState<string | null>(null);
  const now = useNow();

  const accounts = repos.data?.accounts.filter((a) => !a.hidden) ?? [];
  const only = accounts.length > 1 && accounts.some((a) => a.login === account) ? account : null;
  const all = useMemo(() => (data ? tree(data.projects, data.threads, repos.data, only) : null), [data, repos.data, only]);
  // The letters go first, then what is found.
  const asked = useDeferredValue(query);
  const sought = query.trim() === "" || asked.trim() === "" ? query : asked;
  const hits = useMemo(() => (all ? search(sought, all, tickets) : null), [all, sought, tickets]);
  const problem = repos.data ? listProblem(repos.data, now) : null;
  const busy = repos.data?.refreshing === true;
  const pickAccount = (login: string) => {
    setAccount(login || null);
    localStorage.setItem(ACCOUNT_KEY, login);
  };

  /** The same one each time, so a row that did not change is not drawn again. */
  const start = useCallback((d: Doing) => {
    setFailed(null);
    // Nothing is lost by it, so it needs no question; unless Claude is stopped in the middle.
    if (d.what === "archive" && !isBusy(d.chat)) client.request("thread.archive", { threadId: d.chat.id, archived: !d.chat.archivedAt }).catch((err: unknown) => setFailed(plainError(err)));
    else if (d.what === "settle") client.request("thread.settle", { threadId: d.chat.id, settled: d.settled === true }).catch((err: unknown) => setFailed(plainError(err)));
    else if (d.what === "fork") client.request("thread.fork", { threadId: d.chat.id, runId: null }).then(({ threadId }) => goTo(chatHref(threadId))).catch((err: unknown) => setFailed(plainError(err)));
    else setDoing(d);
  }, [client]);

  const inSettings = settingsPageOf(route) !== null;
  /** Where "Back" in Settings leads. */
  const before = useRef<string>(HREF.home);
  if (inSettings) return <SettingsBar route={route} onBack={() => goTo(before.current)} onClose={onClose} />;

  return (
    <Client value={client}>
    <Now value={now}>
    <Began value={began}>
      <TicketOf value={tickets}>
      <PartsOf value={all?.parts}>
      <ListOf value={lists}>
      <Left at={before} />
      <nav aria-label="Repos and chats" className="flex min-h-0 flex-1 flex-col gap-2.5 px-2 pt-2.5 pb-2">
        <div className="flex items-center pl-2">
          <Link href={HREF.home} className="flex-1">
            <Brand />
          </Link>
          <button type="button" onClick={onGo} title="Go to any chat, page or setting" aria-label="Go to any chat, page or setting" className="flex h-7 items-center rounded-md px-2 text-xs text-quiet hover:bg-hover hover:text-ink pointer-coarse:hidden">
            {keyText("K", navigator.platform)}
          </button>
          {onClose && <IconButton icon="close" label="Close the list" onClick={onClose} />}
        </div>
        <SearchField label="Search, or paste a GitHub address" value={query} onChange={setQuery} />
        {hits === null && (
          <div role="group" aria-label="What the list shows" className="segments w-full *:flex-1">
            {(Object.keys(BAR) as BarPart[]).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={part === id}
                onClick={() => {
                  setPart(id);
                  localStorage.setItem(PART_KEY, id);
                }}
              >
                {BAR[id]}
              </button>
            ))}
          </div>
        )}
        <div className="fades -mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 pt-px pb-6">
          {!data && shell.status !== "error" && <p className="px-2 py-1 text-sm text-quiet">Loading…</p>}
          {(shell.status === "error" || (repos.error && !repos.data)) && (
            <div className="px-2">
              <ErrorText>{shell.message ?? repos.error}</ErrorText>
            </div>
          )}
          {failed && (
            <div className="px-2">
              <ErrorText>{failed}</ErrorText>
            </div>
          )}
          {all &&
            (hits ? (
              <SearchHits client={client} query={query} hits={hits} route={route} onDo={start} />
            ) : (
              <>
                {part !== "github" && <Chats key={part} client={client} all={all} archive={part === "archive"} route={route} onDo={start} start={part === "threads" && <NewChatButton places={places} onOpenRepo={onOpenRepo} />} />}
                {part === "github" && (
                  <>
                <section aria-label="Repos on this computer" className="flex flex-col gap-px">
                  <div className="flex min-h-8 items-center gap-1 pl-2">
                    <h2 className="flex-1 text-xs text-quiet">On this computer</h2>
                    {accounts.length > 1 && <Select aria-label="GitHub account" value={only ?? ""} onPick={pickAccount} options={[{ value: "", label: "All accounts" }, ...accounts.map((a) => ({ value: a.login, label: a.login }))]} className="min-h-7! min-w-0 border-transparent! bg-transparent! px-1.5! text-xs! text-quiet! hover:text-ink!" />}
                    {accounts.length > 0 && <RefreshButton client={client} busy={busy} said={busy ? "Refreshing…" : repos.data?.checkedAt ? `The list is from ${age(repos.data.checkedAt, now)}` : null} />}
                  </div>
                  {problem && (
                    <p className="px-2 pb-1 text-xs text-quiet">
                      {problem.text}{" "}
                      {problem.signIn && (
                        <Link href={HREF.setup} className="text-accent underline">
                          Set up GitHub
                        </Link>
                      )}
                    </p>
                  )}
                  {all.local.length === 0 && <p className="px-2 py-1 text-sm text-quiet">{only ? `No repo of ${only} is on this computer.` : "No repos on this computer yet. To work on code, open a folder or pick a repo from GitHub."}</p>}
                  {all.local.map((repo) => (
                    <Repo key={repo.project.id} repo={repo} here={route.page === "new" && (route.projectId === repo.project.id || (repo.coming && repo.github !== null && route.projectId === notHere(repo.github)))} onDo={start} />
                  ))}
                  <button type="button" onClick={onOpenRepo} className="flex min-h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm text-quiet hover:bg-hover hover:text-ink pointer-coarse:min-h-10">
                    <Icon name="newFolder" className="mx-0.5" /> Open a folder
                  </button>
                </section>
                {all.remote.length > 0 && <Remote rows={all.remote} route={route} />}
                  </>
                )}
              </>
            ))}
        </div>
        <AppNews client={client} />
        <div className="-mx-2 flex items-center border-t border-line px-1.5 pt-2">
          <PageLink href={HREF.settings} icon="gear" here={false} name="Settings" note={stopped ? "all agents are stopped, see Limits" : null} mark={stopped ? "!" : null} />
          <PageLink href={HREF.inbox} icon="inbox" here={route.page === "inbox"} name="Inbox" note={needs?.inbox ? needText(needs.inbox) : null} mark={needs?.inbox ?? null} />
          <PageLink href={HREF.databases} icon="database" here={route.page === "databases"} name="Databases" />
          <PageLink href={HREF.servers} icon="server" here={route.page === "servers"} name="Servers" />
        </div>
        {doing && <Doings client={client} doing={doing} route={route} onClose={() => setDoing(null)} />}
      </nav>
      </ListOf>
      </PartsOf>
      </TicketOf>
    </Began>
    </Now>
    </Client>
  );
});

/** Writes down where the user is, for the way back out of Settings. By itself, so a new "?" in the address draws only this. */
function Left({ at }: { at: { current: string } }) {
  const route = useRoute();
  useQuery();
  useEffect(() => {
    if (settingsPageOf(route) === null) at.current = location.pathname + location.search;
  });
  return null;
}

/** Asks where, with what was used last on top. */
const NewChatButton = ({ places, onOpenRepo }: { places: readonly Choice[]; onOpenRepo: () => void }) => (
  <Select aria-label="New chat" value="" options={places} onPick={(to) => (to === OPEN_FOLDER ? onOpenRepo() : goTo(newChatHref(to)))} className="min-h-7! shrink-0 px-2!">
    <Icon name="plus" size={14} className="text-quiet" />
    New chat
  </Select>
);

/** While Settings are open their pages stand here. */
function SettingsBar({ route, onBack, onClose }: { route: Route; onBack: () => void; onClose: (() => void) | null }) {
  const [query, setQuery] = useState("");
  const here = settingsPageOf(route);
  const found = findSettings(query);
  return (
    <nav aria-label="Settings" className="flex min-h-0 flex-1 flex-col gap-2.5 px-2 pt-2.5 pb-2">
      <div className="flex items-center">
        <button type="button" onClick={onBack} className="flex min-h-8 flex-1 items-center gap-2 rounded-md px-2 text-left text-quiet hover:bg-hover hover:text-ink pointer-coarse:min-h-10">
          <Icon name="back" />
          Back
        </button>
        {onClose && <IconButton icon="close" label="Close the list" onClick={onClose} />}
      </div>
      <SearchField label="Search settings" value={query} onChange={setQuery} onEnter={() => found[0] && goTo(settingsHref(found[0].id))} />
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
        {found.map((p) => (
          <li key={p.id}>
            <Link href={settingsHref(p.id)} onClick={() => onClose?.()} aria-current={p.id === here ? "page" : undefined} className={`flex min-h-8 items-center gap-2.5 rounded-md px-2 hover:bg-hover pointer-coarse:min-h-10 ${p.id === here ? HERE : "text-quiet hover:text-ink"}`}>
              <Icon name={p.icon} className="shrink-0" />
              {p.title}
            </Link>
          </li>
        ))}
        {found.length === 0 && <li className="px-2 py-1 text-sm text-quiet">No setting with that name.</li>}
      </ul>
    </nav>
  );
}

function SearchField({ label, value, onChange, onEnter }: { label: string; value: string; onChange: (value: string) => void; onEnter?: () => void }) {
  return (
    <div className="relative">
      <Icon name="search" size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-quiet" />
      <TextField
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange("");
          if (e.key === "Enter") onEnter?.();
        }}
        className="w-full pl-8! text-sm! pointer-coarse:min-h-10"
      />
    </div>
  );
}

function RefreshButton({ client, busy, said }: { client: WsClient; busy: boolean; /** How old the list is. */ said: string | null }) {
  const [asked, setAsked] = useState(false);
  const refresh = () => {
    setAsked(true);
    // What went wrong shows in the list's own words: which account, and how old the list is.
    client.request("repos.refresh", {}).then(
      () => setAsked(false),
      () => setAsked(false),
    );
  };
  return <IconButton icon="refresh" label="Get the latest repo list" title={["Get the latest repo list", said].filter(Boolean).join(". ")} className="size-7!" disabled={busy || asked} onClick={refresh} />;
}

const ROW = "group relative flex items-center rounded-md hover:bg-hover has-focus-visible:bg-hover pointer-coarse:min-h-10";
const HERE = "bg-picked hover:bg-picked!";
/** The chat that is on the screen. */
const OPEN = "bg-lifted hover:bg-lifted! shadow-[0_0_0_1px_var(--color-line),0_1px_2px_var(--color-shade)]";
/** Menus show when the row is pointed at or reached with the keyboard; always where there is no pointer. */
const ON_ROW = "z-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-aria-expanded:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100";
const Extra = ({ children }: { children: ReactNode }) => <span className="min-w-0 truncate text-xs text-quiet">{children}</span>;

/** Which groups are closed, kept in this browser. */
function useFolded(id: string): [boolean, () => void] {
  const read = (): string[] => {
    try {
      return JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]") as string[];
    } catch {
      return [];
    }
  };
  const [folded, setFolded] = useState(() => read().includes(id));
  return [
    folded,
    () => {
      localStorage.setItem(FOLDED_KEY, JSON.stringify([...read().filter((x) => x !== id), ...(folded ? [] : [id])]));
      setFolded(!folded);
    },
  ];
}

/**
 * Chats of every repo or only of one, the newest first. In Threads what goes on stands on top as cards and what is settled
 * below it in one line each; the archive is one list of cards.
 */
function Chats({ client, all, archive, route, onDo, start }: { /** First in its row: begins a chat. */ start: ReactNode; client: WsClient; all: ReturnType<typeof tree>; archive: boolean; route: Route; onDo: (d: Doing) => void }) {
  const parts = useContext(PartsOf);
  const now = useContext(Now);
  const [picked, setPicked] = useState(() => localStorage.getItem(REPO_KEY) ?? "");
  const [byRepo, setByRepo] = useState(() => localStorage.getItem(GROUP_KEY) === "yes");
  const [more, setMore] = useState(0);
  const several = useAction({ again: true });
  const list = useRef<HTMLDivElement>(null);
  useGlide(list);
  const every = useMemo(() => cards(all, archive), [all, archive]);
  const from = [...new Map(every.map((c) => [c.chat.projectId, repoText(c)]))].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
  // One that has no chat here hides nothing.
  const only = from.some((f) => f.value === picked) ? picked : "";
  const mine = only === "" ? every : every.filter((c) => c.chat.projectId === only);
  const markOf = ({ chat }: Card) => wholeMark(chat, (parts?.get(chat.id) ?? []).map((p) => p.chat));
  const settled = archive ? [] : mine.filter((c) => isSettled(c.chat, markOf(c), now));
  const rests = new Set(settled);
  const active = mine.filter((c) => !rests.has(c));
  const over = active.filter((c) => !isBusy(c.chat) && !["ask", "busy"].includes(markOf(c)?.tone ?? ""));
  const isOpen = (c: Card) => route.page === "chat" && route.threadId === c.chat.id;
  const first = firstChats(active.map((c) => c.chat), parts, FEW_CHATS * (1 + 2 * more));
  // The open one never hides behind "Show more".
  const shown = active.filter((c) => first.has(c.chat) || isOpen(c));
  const hidden = active.length - shown.length;
  const each = (of: readonly Card[], work: (threadId: string) => Promise<unknown>) =>
    void several.run(async () => {
      for (const { chat } of of) await work(chat.id);
    });
  const items: MenuItem[] = [
    {
      text: byRepo ? "One list" : "Group by repo",
      onPick: () => {
        setByRepo(!byRepo);
        localStorage.setItem(GROUP_KEY, byRepo ? "no" : "yes");
      },
    },
    ...(!archive && over.length > 0 ? [{ text: `Settle all that is done (${over.length})`, onPick: () => each(over, (threadId) => client.request("thread.settle", { threadId, settled: true })) }] : []),
    ...(settled.length > 0 ? [{ text: `Archive all settled (${settled.length})`, onPick: () => each(settled, (threadId) => client.request("thread.archive", { threadId, archived: true })) }] : []),
  ];
  const cardsOf = (of: readonly Card[]) => (
    <ul className="flex flex-col gap-0.5">
      {of.map((c) => (
        <Chat key={c.chat.id} card={c} route={route} onDo={onDo} />
      ))}
    </ul>
  );
  return (
    <div ref={list} className="relative flex flex-col gap-1">
      <div className="flex min-h-8 items-center gap-1 empty:hidden">
        {start}
        {from.length > 1 && (
          <Select
            aria-label="Which chats to show"
            value={only}
            onPick={(id) => {
              setPicked(id);
              setMore(0);
              localStorage.setItem(REPO_KEY, id);
            }}
            options={[{ value: "", label: "All repos" }, ...from]}
            className="min-h-7! min-w-0 border-transparent! bg-transparent! px-2! text-xs! text-quiet! hover:text-ink!"
          />
        )}
        {every.length > 0 && <Menu label="Sort and tidy up the list" icon="sliders" className="ml-auto" items={items} />}
      </div>
      <ErrorText>{several.error}</ErrorText>
      {mine.length === 0 && <p className="px-2 py-1 text-sm text-quiet">{archive ? "Nothing is archived. A chat you archive is kept here, and you can bring it back." : "No chats yet. Start one with New chat above."}</p>}
      {mine.length > 0 && active.length === 0 && <p className="px-2 py-1 text-sm text-quiet">Nothing is going on right now.</p>}
      {byRepo ? [...inRepos(shown)].map(([id, of]) => <Group key={id} id={`chats:${id}`} name={repoText(of[0]!)} count={of.length}>{cardsOf(of)}</Group>) : cardsOf(shown)}
      {(hidden > 0 || more > 0) && <More onClick={() => setMore(hidden > 0 ? more + 1 : 0)}>{hidden > 0 ? `Show more chats (${hidden})` : "Show fewer chats"}</More>}
      {settled.length > 0 && (
        <Group id="settled" name="Settled" count={settled.length} title="Merged, quiet for half a day, or settled by you. A new message brings a chat back up">
          <Settled of={settled} route={route} onDo={onDo} />
        </Group>
      )}
    </div>
  );
}
/** In the order they came. */
function inRepos(of: readonly Card[]): Map<string, Card[]> {
  const repos = new Map<string, Card[]>();
  for (const c of of) repos.set(c.chat.projectId, [...(repos.get(c.chat.projectId) ?? []), c]);
  return repos;
}
const repoText = (c: Card) => (c.extra ? `${c.repo} (${c.extra})` : c.repo);

/** A heading that folds what is under it. */
function Group({ id, name, count, title, children }: { id: string; name: string; count: number; title?: string; children: ReactNode }) {
  const [folded, fold] = useFolded(id);
  return (
    <section aria-label={name} className="flex flex-col pt-1.5">
      <button type="button" aria-expanded={!folded} title={title} onClick={fold} className="flex min-h-7 items-center gap-1.5 rounded-md px-2 text-left text-xs text-quiet hover:text-ink pointer-coarse:min-h-10">
        <span className="truncate">{name}</span>
        <span className="tabular-nums opacity-70">{count}</span>
        <Icon name="down" size={12} className={`ml-auto transition-transform duration-150 ${folded ? "-rotate-90" : ""}`} />
      </button>
      {!folded && children}
    </section>
  );
}

function Settled({ of, route, onDo }: { of: readonly Card[]; route: Route; onDo: (d: Doing) => void }) {
  const now = useContext(Now);
  const [most, setMost] = useState(FEW_SETTLED);
  const shown = of.filter((c, i) => i < most || (route.page === "chat" && route.threadId === c.chat.id));
  return (
    <>
      <ul className="flex flex-col gap-px">
        {shown.map(({ chat, repo }) => (
          <SettledRow key={chat.id} chat={chat} repo={repo} open={route.page === "chat" && route.threadId === chat.id} age={shortAge(chat.updatedAt, now)} onDo={onDo} />
        ))}
      </ul>
      <Steps count={of.length} few={FEW_SETTLED} most={most} set={setMost} />
    </>
  );
}

/** Drawn again only when something in it is another. */
const SettledRow = memo(function SettledRow({ chat, repo, open, age, onDo }: { chat: Thread; repo: string; open: boolean; age: string; onDo: (d: Doing) => void }) {
  return (
    <li data-id={chat.id} className={`${ROW} pr-1 ${open ? OPEN : ""}`}>
      <ChatLink chat={chat} title={`${chat.title}\n${repo}`} open={open} className="flex min-h-8 min-w-0 flex-1 items-center gap-2 pl-2.5 text-sm text-quiet hover:text-ink">
        {chat.projectId === WITHOUT_REPO ? <Icon name="comment" size={13} className="mx-px" /> : <Tile name={repo} small />}
        <span className={`truncate ${open ? "text-ink" : ""}`}>{chat.title}</span>
      </ChatLink>
      <span className="shrink-0 pr-1.5 pl-2 text-xs text-quiet tabular-nums group-focus-within:hidden group-hover:hidden pointer-coarse:hidden">{age}</span>
      <span className="z-1 hidden shrink-0 group-focus-within:flex group-hover:flex pointer-coarse:flex">
        <IconButton icon="archive" label={`Archive ${chat.title}`} title="Archive" className="size-7!" onClick={() => onDo({ what: "archive", chat })} />
        <ChatMenu chat={chat} settled onDo={onDo} />
      </span>
    </li>
  );
});

/** It reaches over the whole row; what else can be pressed lies on top. The chat is fetched as soon as the pointer rests on it. */
function ChatLink({ chat, title, open, className, children }: { chat: Thread; title: string; open: boolean; className: string; children: ReactNode }) {
  const client = useContext(Client);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const memory = open ? "" : rememberedQuery(chat.id);
  return (
    <Link
      href={memory ? `${chatHref(chat.id)}?${memory}` : chatHref(chat.id)}
      title={title}
      aria-current={open ? "page" : undefined}
      onPointerEnter={() => {
        timer.current = setTimeout(() => client && warmThread(client, chat.id), 80);
      }}
      onPointerLeave={() => clearTimeout(timer.current)}
      className={`${className} after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-accent`}
    >
      {children}
    </Link>
  );
}

function ChatMenu({ chat, settled = false, className = "", onDo }: { chat: Thread; settled?: boolean; className?: string; onDo: (d: Doing) => void }) {
  const command = terminalCommand(chat);
  return (
    <Menu
      label={`More for the chat ${chat.title}`}
      className={className}
      items={[
        { text: "Rename", onPick: () => onDo({ what: "rename", chat }) },
        ...(chat.partOf !== null || isBusy(chat) ? [] : [{ text: "Fork chat", onPick: () => onDo({ what: "fork", chat }) }]),
        ...(command ? [{ text: "Copy the command for the terminal", onPick: () => void navigator.clipboard.writeText(command) }] : []),
        ...(chat.archivedAt || isBusy(chat) ? [] : [{ text: settled ? "Put back on top" : "Settle", onPick: () => onDo({ what: "settle", chat, settled: !settled }) }]),
        { text: chat.archivedAt ? "Bring back" : "Archive", onPick: () => onDo({ what: "archive", chat }) },
        { text: "Delete", tone: "bad", onPick: () => onDo({ what: "delete", chat }) },
      ]}
    />
  );
}

/** The list is made anew with every change of a chat; its chats are not on this row. */
const sameRepo = (a: RepoRow, b: RepoRow) => a.project === b.project && a.name === b.name && a.extra === b.extra && a.missing === b.missing && a.coming === b.coming && a.github === b.github;
/** A press starts a chat there. */
const Repo = memo(function Repo({ repo, here, onDo }: { repo: RepoRow; here: boolean; onDo: (d: Doing) => void }) {
  const { project, name, extra, missing } = repo;
  return (
    <div>
      <div className={`${ROW} pr-0.5 ${here ? HERE : ""}`}>
        <Link href={newChatHref(project.id)} title={`New chat here\n${project.rootPath}`} aria-label={`New chat in ${name}${extra ? `, ${extra}` : ""}`} aria-current={here ? "page" : undefined} className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 pointer-coarse:min-h-10">
          <Tile name={name} />
          <span className="truncate text-sm">{name}</span>
          {extra && <Extra>{extra}</Extra>}
        </Link>
        <Menu label={`More for ${name}`} className={ON_ROW} items={[...(repo.coming ? [] : [{ text: "Find its folder", onPick: () => onDo({ what: "find", repo }) }, ...(missing ? [] : [{ text: "Where it is set up", onPick: () => onDo({ what: "setup", repo }) }])]), { text: "Remove from the list", onPick: () => onDo({ what: "remove", repo }) }]} />
      </div>
      {missing && (
        <div className="flex flex-col gap-2 py-1.5 pr-2 pl-9 text-sm">
          <p className="text-ask [overflow-wrap:anywhere]">Its folder is gone: {project.rootPath}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onDo({ what: "find", repo })}>Find it</Button>
            <Button look="quiet" onClick={() => onDo({ what: "remove", repo })}>
              Remove from the list
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}, (a, b) => a.here === b.here && a.onDo === b.onDo && sameRepo(a.repo, b.repo));

const Client = createContext<WsClient | null>(null);
/** The time, for how old the chats are. */
const Now = createContext(0);
/** Chats that began without the user, with the name of the automation. */
const Began = createContext<Record<string, string> | undefined>(undefined);
/** Numbers of the Jira tickets of chats. */
const TicketOf = createContext<Record<string, string> | undefined>(undefined);
/** How far the checklists of chats are. */
const ListOf = createContext<ChecklistCounts | undefined>(undefined);
/** The agents of chats in other repos. */
const PartsOf = createContext<ReadonlyMap<string, PartChat[]> | undefined>(undefined);

/** What stands around a chat changes with every tick and every other chat, so it is worked out here, and the card is drawn again only when its own words are others. */
function Chat({ card: { chat, repo }, route, onDo }: { card: Card; route: Route; onDo: (d: Doing) => void }) {
  const now = useContext(Now);
  const by = useContext(Began)?.[chat.id];
  const parts = useContext(PartsOf)?.get(chat.id) ?? [];
  const ticket = useContext(TicketOf)?.[chat.id];
  const list = useContext(ListOf)?.[chat.id];
  const mark = chat.archivedAt ? null : wholeMark(chat, parts.map((p) => p.chat));
  const open = route.page === "chat" && (route.threadId === chat.id || parts.some((p) => p.chat.id === route.threadId));
  return <ChatCard chat={chat} repo={repo} by={by} others={[...new Set(parts.map((p) => p.repo))].join("\n")} ticket={ticket} done={list?.done} total={list?.total} text={mark?.text} tone={mark?.tone} open={open} age={shortAge(chat.updatedAt, now)} onDo={onDo} />;
}

/** Three lines: where it is and how it goes; what it is about; its branch and which program answers. Without a repo there is only what it is about. */
const ChatCard = memo(function ChatCard({ chat, repo, by, others, ticket, done, total, text, tone, open, age, onDo }: { chat: Thread; repo: string; by: string | undefined; /** Its other repos, a line each. */ others: string; ticket: string | undefined; /** Of its checklist. */ done: number | undefined; total: number | undefined; /** Its mark. */ text: string | undefined; tone: Tone | undefined; open: boolean; age: string; onDo: (d: Doing) => void }) {
  const past = useContext(Past);
  const repos = others === "" ? [] : others.split("\n");
  const mark = text === undefined || tone === undefined ? null : { text, tone };
  const list = done === undefined || total === undefined ? null : { done, total };
  const plain = chat.projectId === WITHOUT_REPO;
  const place = plain ? null : (chat.branch ?? (chat.workspaceKind === "new" ? "New branch" : "In your folder"));
  const provider = providerOf(chat.model);
  // What is only over gives way to the time.
  const says = mark && mark.tone !== "done" ? mark : null;
  const program = (
    <span title={PROVIDERS[provider]}>
      <ProviderIcon provider={provider} size={13} />
      <span className="sr-only">{PROVIDERS[provider]}</span>
    </span>
  );
  const title = (
    <ChatLink chat={chat} open={open} title={[chat.title, plain && repo, mark && !says && mark.text, by && `Started by: ${by}`, repos.length > 0 && `Also works in ${repos.join(", ")}`].filter(Boolean).join("\n")} className={`truncate text-sm text-ink ${plain ? "min-w-0 flex-1" : ""}`}>
      {by && (
        <span className="mr-1.5 inline-flex align-[-2px] text-quiet">
          <Icon name="flows" size={13} />
          <span className="sr-only">Started by: {by}. </span>
        </span>
      )}
      {ticket && !chat.title.startsWith(ticket) && <span className="mr-1.5 font-mono text-xs text-quiet">{ticket}</span>}
      {chat.title}
      {mark && !says && <span className="sr-only">, {mark.text}</span>}
    </ChatLink>
  );
  return (
    <li data-id={chat.id}>
      <div className={`group relative flex flex-col gap-1 rounded-lg px-2.5 py-2 text-xs text-quiet transition-[background-color,box-shadow] duration-150 ${open ? OPEN : "hover:bg-hover has-focus-visible:bg-hover"}`}>
        <div className="flex h-5 items-center gap-1.5">
          {plain ? (
            <>
              <span className="flex size-4 shrink-0 items-center justify-center">{program}</span>
              {title}
            </>
          ) : (
            <>
              <Tile name={repo} small />
              <span className="min-w-0 flex-1 truncate">{repo}</span>
            </>
          )}
          <span className="flex shrink-0 items-center gap-1.5 tabular-nums group-focus-within:invisible group-hover:invisible pointer-coarse:pr-16 pointer-coarse:visible!">
            {says ? (
              <span className={`flex items-center gap-1.5 font-medium ${SAID[says.tone]}`}>
                {says.tone === "busy" && !past && <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" />}
                {past ? pastText(says) : says.text}
              </span>
            ) : (
              age
            )}
          </span>
        </div>
        {!plain && title}
        {(!plain || repos.length > 0 || list) && (
          <div className="flex h-4 items-center gap-1.5">
            {place !== null && (
              <span className="flex min-w-0 items-center gap-1">
                <Icon name={chat.branch === null ? "folder" : "branch"} size={12} />
                <span className="truncate">{place}</span>
              </span>
            )}
            {repos.length > 0 && (
              <span className="max-w-24 shrink-0 truncate">
                +<span className="sr-only"> other repos: </span>
                {repos.length === 1 ? repos[0] : `${repos.length} repos`}
              </span>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {list && (
                <Link href={checklistHref(chat.id, innerWidth)} title="Open the checklist" aria-label={`Checklist of ${chat.title}: ${list.done} of ${list.total} done`} className="z-1 whitespace-nowrap tabular-nums hover:text-ink hover:underline">
                  {list.done} of {list.total}
                </Link>
              )}
              {!plain && program}
            </span>
          </div>
        )}
        <span className={`absolute top-1 right-1 flex pointer-coarse:*:size-9 ${ON_ROW}`}>
          {chat.archivedAt ? (
            <IconButton icon="undo" label={`Bring back ${chat.title}`} title="Bring back" className="size-7!" onClick={() => onDo({ what: "archive", chat })} />
          ) : (
            !isBusy(chat) && <IconButton icon="check" label={`Settle ${chat.title}`} title="Settle: done for now" className="size-7!" onClick={() => onDo({ what: "settle", chat, settled: true })} />
          )}
          <ChatMenu chat={chat} onDo={onDo} />
        </span>
      </div>
    </li>
  );
});

function More({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="min-h-7 self-start rounded-md px-2 text-sm text-quiet hover:text-ink">
      {children}
    </button>
  );
}

/** When all are there, back to the few. */
function Steps({ count, few, most, set }: { count: number; few: number; most: number; set: (most: number) => void }) {
  if (count <= few) return null;
  const left = count - most;
  return <More onClick={() => set(left > 0 ? most + STEP : few)}>{left <= 0 ? "Show fewer" : left <= STEP ? `Show ${left} more` : `Show ${STEP} more of ${left}`}</More>;
}

function Remote({ rows, route }: { rows: RemoteRow[]; route: Route }) {
  const [most, setMost] = useState(FEW_REMOTE);
  return (
    <section aria-label="On GitHub only" className="flex flex-col">
      <h2 className="px-2 pt-2 pb-1 text-xs text-quiet">On GitHub only</h2>
      {rows.slice(0, most).map((row) => (
        <OnGitHub key={`${row.repo.host}/${row.repo.owner}/${row.repo.name}`} repo={row.repo} extra={row.extra} here={route.page === "new" && route.projectId === notHere(row.repo)} />
      ))}
      <Steps count={rows.length} few={FEW_REMOTE} most={most} set={setMost} />
    </section>
  );
}

const OnGitHub = memo(function OnGitHub({ repo, extra, here }: RemoteRow & { here: boolean }) {
  const kind = repo.archived ? "Archived" : repo.fork ? "Fork" : null;
  return (
    <Link href={newChatHref(notHere(repo))} title={`${repo.owner}/${repo.name}`} aria-label={`New chat in ${repo.name}${extra ? `, ${extra}` : ""}, on GitHub`} aria-current={here ? "page" : undefined} className={`flex min-h-7 items-center gap-2 rounded-md px-2 text-sm hover:bg-hover pointer-coarse:min-h-10 ${here ? HERE : ""}`}>
      <span className="truncate">{repo.name}</span>
      {(extra || kind) && <Extra>{[extra, kind].filter(Boolean).join(" · ")}</Extra>}
    </Link>
  );
});

function SearchHits({ client, query, hits, route, onDo }: { client: WsClient; query: string; hits: Hits; route: Route; onDo: (d: Doing) => void }) {
  const [many, setMany] = useState(1);
  const most = MANY_HITS * many;
  const hidden = [hits.local, hits.chats, hits.remote].reduce((n, l) => n + Math.max(0, l.length - most), 0);
  const none = hits.local.length + hits.chats.length + hits.remote.length === 0;
  return (
    <div className="flex flex-col gap-2">
      {none && <p className="px-2.5 py-1.5 text-xs text-quiet">No repo or chat with that name, here or in your accounts.</p>}
      {hits.local.length > 0 && (
        <div>
          {hits.local.slice(0, most).map((r) => (
            <Link key={r.project.id} href={newChatHref(r.project.id)} title={r.project.rootPath} className="flex min-h-7 items-center gap-2 rounded-md px-2 text-sm hover:bg-hover pointer-coarse:min-h-10">
              <span className="truncate font-medium">{r.name}</span>
              {r.extra && <Extra>{r.extra}</Extra>}
              <span className="ml-auto text-xs whitespace-nowrap text-quiet">{r.missing ? "Folder is gone" : r.coming ? "On its way" : "On this computer"}</span>
            </Link>
          ))}
        </div>
      )}
      {hits.chats.length > 0 && (
        <ul aria-label="Chats" className="flex flex-col gap-1">
          {hits.chats.slice(0, most).map((c) => (
            <Chat key={c.chat.id} card={c} route={route} onDo={onDo} />
          ))}
        </ul>
      )}
      {hits.remote.length > 0 && (
        <div>
          {hits.remote.slice(0, most).map((row) => (
            <OnGitHub key={`${row.repo.host}/${row.repo.owner}/${row.repo.name}`} repo={row.repo} extra={row.extra} here={route.page === "new" && route.projectId === notHere(row.repo)} />
          ))}
        </div>
      )}
      {hidden > 0 && <More onClick={() => setMany(many + 5)}>Show more</More>}
      <SaidHits client={client} query={query} />
    </div>
  );
}

function Doings({ client, doing, route, onClose }: { client: WsClient; doing: Doing; route: Route; onClose: () => void }) {
  if (doing.repo && doing.what === "setup") return <SetupDialog client={client} projectId={doing.repo.project.id} name={doing.repo.name} onClose={onClose} />;
  if (doing.repo && doing.what === "find") {
    const { project, name } = doing.repo;
    return (
      <FolderPicker
        client={client}
        title={`Where is ${name} now?`}
        hint="Pick the folder it was moved to. Its chats go on from there."
        onClose={onClose}
        onPick={async (path) => {
          await client.request("project.moved", { projectId: project.id, path });
          onClose();
        }}
      />
    );
  }
  if (doing.repo) {
    const { project, name } = doing.repo;
    return (
      <Confirm title={`Remove ${name} from the list?`} yes="Remove from the list" onClose={onClose} work={() => client.request("project.remove", { projectId: project.id })} then={() => route.page === "new" && route.projectId === project.id && goTo(HREF.home)}>
        Its folder and its chats are kept. Open the folder again to get them back.
      </Confirm>
    );
  }
  const { chat } = doing;
  if (doing.what === "rename") return <Rename client={client} chat={chat} onClose={onClose} />;
  if (doing.what === "archive") {
    return (
      <Confirm title="Stop the work and archive this chat?" yes="Stop and archive" look="main" onClose={onClose} work={() => client.request("thread.archive", { threadId: chat.id, archived: true })}>
        The answer in “{chat.title}” is not done. What it has changed so far stays. You can bring the chat back later.
      </Confirm>
    );
  }
  return <Delete client={client} chat={chat} route={route} onClose={onClose} />;
}

function Delete({ client, chat, route, onClose }: { client: WsClient; chat: Thread; route: Route; onClose: () => void }) {
  const { data: left, error } = useAnswer(client, "thread.leftover", { threadId: chat.id }, []);
  const kept = left && leftText(left);
  return (
    <Confirm title="Delete this chat?" yes={isBusy(chat) ? "Stop and delete" : "Delete"} onClose={onClose} work={() => client.request("thread.delete", { threadId: chat.id })} then={() => route.page === "chat" && route.threadId === chat.id && goTo(HREF.home)}>
      “{chat.title}” is gone for good.{isBusy(chat) && " The answer that is not done yet is stopped."}{" "}
      {left && kept ? `Its folder stays, because this is only there: ${kept}. You find it in ${left.path}, and a new chat on ${left.branch} goes on from there.` : error ? error : chat.projectId === WITHOUT_REPO ? "" : "Its branch stays."}
    </Confirm>
  );
}

function Rename({ client, chat, onClose }: { client: WsClient; chat: Thread; onClose: () => void }) {
  const [title, setTitle] = useState(chat.title);
  const action = useAction();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await client.request("thread.rename", { threadId: chat.id, title });
      onClose();
    });
  };
  return (
    <Dialog title="Rename this chat" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-4 p-4">
        <TextField aria-label="Name" value={title} maxLength={200} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setTitle(e.target.value)} />
        <ErrorText>{action.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={title.trim() === "" || action.phase !== "ready"}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A page of the app, in the row at the bottom. `mark` = how many things there need the user. */
function PageLink({ href, icon, here, name, note = null, mark = null }: { href: string; icon: IconName; here: boolean; name: string; note?: string | null; mark?: number | "!" | null }) {
  const says = note ? `${name}: ${note}` : name;
  return (
    <Link href={href} title={says} aria-label={says} aria-current={here ? "page" : undefined} className={`relative flex h-11 shrink-0 grow flex-col items-center justify-center gap-0.5 rounded-md px-0.5 hover:bg-hover hover:text-ink pointer-coarse:h-12 ${here ? HERE : "text-quiet"}`}>
      <Icon name={icon} size={17} />
      <span className="text-[10px] leading-none whitespace-nowrap">{name}</span>
      {mark !== null && mark !== 0 && (
        <span aria-hidden className="absolute top-0 left-1/2 ml-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-ask px-1 text-[10px] leading-none font-medium text-canvas tabular-nums">
          {typeof mark === "number" && mark > 9 ? "9+" : mark}
        </span>
      )}
    </Link>
  );
}
