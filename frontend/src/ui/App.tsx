import { followExtensions } from "../logic/extensions.ts";
import { isKey, isSecond } from "../logic/keys.ts";
import { useEffect, useMemo, useState, type ComponentType } from "react";
import { ChatDraft, moveDraft } from "../logic/newChat.ts";
import { uploadFile } from "../logic/upload.ts";
import { HREF, newChatHref, type Route } from "../logic/route.ts";
import { Agents } from "../pages/Agents.tsx";
import { Artifacts } from "../pages/Artifacts.tsx";
import { Guardrails } from "../pages/Guardrails.tsx";
import { Inbox } from "../pages/Inbox.tsx";
import { Limits } from "../pages/Limits.tsx";
import { NewChat, PlainNewChat } from "../pages/NewChat.tsx";
import { Repos } from "../pages/Repos.tsx";
import { Rules } from "../pages/Rules.tsx";
import { Settings } from "../pages/Settings.tsx";
import { Setup } from "../pages/Setup.tsx";
import { notHere, readNotHere } from "../../../shared/notHere.ts";
import { WITHOUT_REPO } from "../../../shared/withoutRepo.ts";
import type { Project } from "../../../shared/protocol.ts";
import { isThere, placeToKeep, type Start } from "../logic/lastPlace.ts";
import { onDevice } from "../logic/devices.ts";
import { recentProject, startPlaces, startsIn, tree } from "../logic/sidebar.ts";
import { kept } from "../rpc/kept.ts";
import type { ConnectionStatus, WsClient } from "../rpc/socket.ts";
import { Blank, Brand, Button, ErrorText, IconButton, Link } from "./bits.tsx";
import { ComputerLine } from "./ComputerLine.tsx";
import { ChatPage } from "./chat/ChatPage.tsx";
import { Fence } from "./Fence.tsx";
import { FolderPicker } from "./FolderPicker.tsx";
import { DeviceAsks } from "./settings/Devices.tsx";
import { goTo, Past, useAnswer, useAway, useConnection, useQuery, useRoute, useShell } from "./hooks.ts";
import { later } from "./later.tsx";
import { Notices } from "./Notices.tsx";
import { Palette } from "./Palette.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Tooltip } from "./Tooltip.tsx";

const Databases = later(() => import("../pages/Databases.tsx").then((m) => m.Databases));
const Servers = later(() => import("../pages/Servers.tsx").then((m) => m.Servers));

/** Pages that stand on their own. `rest` = the address after the page's own. */
const PAGES: Record<Extract<Route, { rest: string[] }>["page"], ComponentType<{ client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft }>> = {
  inbox: Inbox,
  artifacts: Artifacts,
  databases: Databases,
  servers: Servers,
  repos: Repos,
  agents: Agents,
  rules: Rules,
  guardrails: Guardrails,
  limits: Limits,
  settings: Settings,
};

export function App({ client, start }: { client: WsClient; /** How it was opened. */ start: Start }) {
  const route = useRoute();
  const connection = useConnection(client);
  const away = useAway(client);
  const shell = useShell(client);
  const query = useQuery();
  /** Only the page itself, without the left bar. */
  const bare = new URLSearchParams(query).has("full") && route.page === "artifacts";
  const alone = bare || route.page === "setup";
  useEffect(() => followExtensions(client), [client]);
  const [picking, setPicking] = useState(false);
  /** "Go to anything" is open. */
  const [going, setGoing] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (isSecond(e)) return;
      if (isKey("settings", e) && !document.querySelector("dialog[open]")) return (e.preventDefault(), goTo(HREF.settings));
      if (!isKey("go", e)) return;
      const at = e.target instanceof Element ? e.target : null;
      // Ctrl K clears the line in a terminal, and begins a command in the editor.
      if (at?.closest(".monaco-editor") || (!e.metaKey && at?.closest(".xterm"))) return;
      if (!going && document.querySelector("dialog[open]")) return;
      e.preventDefault();
      setGoing(!going);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [going]);
  /** Only on a small screen: the left bar covers the page. */
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [route]);
  const [drafts] = useState(() => new Map<string, ChatDraft>());
  const draftOf = (about: string) => {
    let draft = drafts.get(about);
    if (!draft) drafts.set(about, (draft = new ChatDraft(about, uploadFile, sessionStorage, undefined, kept.drafts)));
    return draft;
  };
  useEffect(() => {
    const heard = (e: StorageEvent) => e.storageArea === localStorage && drafts.forEach((d) => d.heard(e.key));
    window.addEventListener("storage", heard);
    return () => window.removeEventListener("storage", heard);
  }, [drafts]);
  const openRepo = () => setPicking(true);
  const { data } = shell;
  const repos = useAnswer(client, "repos.list", {}, ["repos"]).data;
  const localOf = (projectId: string) => repos?.local.find((l) => l.projectId === projectId);
  const nameOf = (p: Project) => localOf(p.id)?.github?.name ?? p.title;
  /** What the server knows a repo by: until it is on this computer that is its name on GitHub. */
  const repoIdOf = (projectId: string) => {
    const local = localOf(projectId);
    return local?.coming && local.github ? notHere(local.github) : projectId;
  };
  /** For a chat that gets a repo, or one more. */
  const toConnect = useMemo(() => {
    if (!data) return [];
    const { local, remote } = tree(data.projects, [], repos, null);
    return [...local.map((r) => ({ value: r.coming && r.github ? notHere(r.github) : r.project.id, label: r.extra ? `${r.name}, ${r.extra}` : r.name })), ...remote.map(({ repo }) => ({ value: notHere(repo), label: `${repo.name}, ${repo.owner}`, note: "On GitHub, not on this computer yet" }))];
  }, [data?.projects, repos]);
  const places = useMemo(() => (data ? startPlaces(data, repos) : []), [data, repos]);
  /** Beside the folder that was used last. */
  const recent = data ? data.projects.find((p) => p.id === recentProject(data))?.rootPath : undefined;
  const startFolder = recent?.replace(/\/[^/]+$/, "") || null;
  const newChat = newChatHref(data ? startsIn(data) : WITHOUT_REPO);
  const settings = useAnswer(client, "settings.get", {}, ["settings"]).data?.settings;
  /** Finished just now; the settings we hold may still say otherwise. */
  const [passed, setPassed] = useState(false);
  /** Where the user was last time, and not where a link leads or they went since. */
  const [back, setBack] = useState(start.back?.split("?")[0] ?? null);
  if (back !== null && location.pathname !== back) setBack(null);
  const setUp = !passed && settings && !settings.setupDone && (route.page === "home" || back !== null);
  useEffect(() => {
    if (setUp) goTo(HREF.setup, { replace: true });
  }, [setUp]);

  /** Only for the chat the page was opened with, and only as long as it stays open. */
  const [spot, setSpot] = useState(start.spot);
  if (spot !== null && !(route.page === "chat" && route.threadId === spot.chat)) setSpot(null);
  // The place from last time is gone: begin as if there was none.
  const isGone = back !== null && shell.status === "live" && data !== null && !isThere(back, data);
  useEffect(() => {
    if (isGone) goTo(HREF.home, { replace: true });
  }, [isGone]);
  useEffect(() => {
    const place = placeToKeep(location.pathname, query);
    if (place !== null) kept.savePlace(place);
  }, [route, query]);

  // The start page is a new chat where the last one was: in its repo, or without one.
  const toNew = route.page === "home" && settings !== undefined && !setUp && data !== null;
  useEffect(() => {
    if (toNew) goTo(newChat, { replace: true });
  }, [toNew, newChat]);

  // A repo that was only on GitHub and is here now has its own address, and gets what was written for it.
  const asked = route.page === "new" ? route.projectId : null;
  const arrived = asked === null ? undefined : repos?.local.find((l) => !l.coming && !l.missing && l.github && (l.projectId === asked || notHere(l.github).toLowerCase() === asked.toLowerCase()));
  const arrivedId = arrived?.projectId;
  const cameFrom = arrived?.github ? notHere(arrived.github) : null;
  useEffect(() => {
    if (arrivedId === undefined || cameFrom === null) return;
    const before = draftOf(cameFrom);
    if (before.isReady()) {
      draftOf(arrivedId).putBack(before.getState());
      before.clear();
    }
    if (asked !== arrivedId) goTo(newChatHref(arrivedId), { replace: true });
  });

  /** On a phone. A chat has these controls in its own first row. */
  const top = (
    <div className={`${alone ? "hidden" : "flex"} items-center gap-1 border-b border-line px-2 py-1 md:hidden`}>
      <IconButton icon="menu" label="Show repos and chats" onClick={() => setMenu(true)} />
      <Brand />
    </div>
  );
  const content = () => {
    if ("rest" in route) {
      const Page = PAGES[route.page];
      return <Page client={client} rest={route.rest} draftOf={draftOf} />;
    }
    if (route.page === "unknown") {
      return (
        <Blank title="There is no page here">
          <p className="text-quiet">The address may be mistyped.</p>
          <Link href={HREF.home} className="text-accent underline">
            Go to the start page
          </Link>
        </Blank>
      );
    }
    if (route.page === "chat") {
      const projectId = data?.threads.find((t) => t.id === route.threadId)?.projectId;
      const project = data?.projects.find((p) => p.id === projectId);
      return <ChatPage top={top} openMenu={() => setMenu(true)} key={route.threadId} client={client} threadId={route.threadId} project={project} repoId={projectId === undefined ? undefined : repoIdOf(projectId)} name={project ? nameOf(project) : projectId === WITHOUT_REPO ? "Without a repo" : "…"} threads={data?.threads ?? []} repos={toConnect} draft={draftOf(`chat:${route.threadId}`)} draftOf={draftOf} spot={spot} />;
    }
    if (route.page === "setup") return (
      <Setup
        client={client}
        onDone={() => {
          setPassed(true);
          goTo(HREF.home);
        }}
      />
    );
    if (shell.status === "error") {
      return (
        <Blank title="The list could not be loaded">
          <ErrorText>{shell.message}</ErrorText>
          <Button onClick={() => location.reload()}>Reload the page</Button>
        </Blank>
      );
    }
    if (!data) return <Blank title={connection === "open" ? "Loading…" : "Connecting…"} />;
    if (route.page === "new") {
      if (route.projectId === WITHOUT_REPO) return <PlainNewChat client={client} repos={places} draftOf={draftOf} onOpenRepo={openRepo} />;
      const away = readNotHere(route.projectId);
      if (away) return <NewChat key={route.projectId} repos={places} draftOf={draftOf} onOpenRepo={openRepo} client={client} repoId={route.projectId} project={undefined} name={away.name} draft={draftOf(route.projectId)} />;
      const project = data.projects.find((p) => p.id === route.projectId);
      const repoId = repoIdOf(route.projectId);
      if (project) return <NewChat key={repoId} repos={places} draftOf={draftOf} onOpenRepo={openRepo} client={client} repoId={repoId} project={repoId === project.id ? project : undefined} name={nameOf(project)} draft={draftOf(repoId)} />;
      return (
        <Blank title="This folder is not in the list">
          <p className="text-quiet">Open it again to start a chat in it.</p>
          <Button onClick={openRepo}>Open a folder</Button>
        </Blank>
      );
    }
    return settings ? null : <Blank title={connection === "open" ? "Loading…" : "Connecting…"} />; // on its way to a new chat
  };

  const past = away || shell.status === "kept";
  return (
    <Past value={past}>
    <div data-past={past || undefined} className="flex h-full flex-col">
      <div className="window-bar" />
      <Tooltip />
      <ConnectionBar status={connection} away={away} past={data !== null} />
      <DeviceAsks client={client} />
      {!bare && <ComputerLine client={client} told={route.page === "chat" || route.page === "limits"} />}
      <Notices client={client} data={data} setting={settings?.setupDone ? settings.notices : undefined} />
      <div className="flex min-h-0 flex-1">
        <div className={`${alone ? "hidden" : menu ? "flex" : "hidden md:flex"} w-full shrink-0 flex-col md:w-[272px]`}>
          <Sidebar onGo={() => setGoing(true)} client={client} shell={shell} route={route} places={places} onOpenRepo={openRepo} onClose={menu ? () => setMenu(false) : null} />
        </div>
        <main className={`${menu ? "hidden md:flex" : "flex"} min-w-0 flex-1 flex-col bg-page ${alone ? "" : "md:overflow-clip md:border-l md:border-line"}`}>
          {route.page !== "chat" && top}
          <Fence at={route}>{content()}</Fence>
        </main>
      </div>
      {going && data && !alone && <Palette client={client} data={data} places={places} here={route.page === "chat" ? route.threadId : null} onOpenRepo={openRepo} onClose={() => setGoing(false)} />}
      {picking && (
        <FolderPicker
          client={client}
          title="Open a folder"
          hint="Find a folder on this computer, with git or without. It stays in your list, so the next chat can start there too."
          any
          start={startFolder}
          onClose={() => setPicking(false)}
          onPick={async (path) => {
            const project = await client.request("project.open", { path });
            setPicking(false);
            if (route.page === "new") moveDraft(draftOf(route.projectId), draftOf(project.id));
            goTo(newChatHref(project.id));
          }}
        />
      )}
    </div>
    </Past>
  );
}

function ConnectionBar({ status, away, past }: { status: ConnectionStatus; /** For so long that the user should know. */ away: boolean; /** Something from before is on the screen. */ past: boolean }) {
  const isDevice = onDevice();
  // Removed at the computer: the page to connect again is shown in place of an app that can't do anything, and what was kept here goes.
  useEffect(() => {
    if (!isDevice || status !== "reconnecting") return;
    const look = () =>
      void fetch("/pair/known", { method: "POST" }).then(
        (r) => {
          if (r.status !== 401) return;
          kept.wipe();
          location.reload();
        },
        () => {},
      );
    look();
    const timer = setInterval(look, 10_000);
    return () => clearInterval(timer);
  }, [isDevice, status]);
  return (
    <div role="status">
      {away && status !== "outdated" && (
        <p className="border-b border-line bg-card px-4 py-2 text-sm">
          <strong className="font-medium text-ask">Not connected.</strong> {past && "What you see is from before. "}Trying again by itself. {isDevice ? "If it stays like this: check that Tailscale is on here, and that the computer is awake with Z7 Code open." : document.documentElement.dataset.window === "app" ? "If it stays like this, quit the app and open it again." : "If it stays like this, start the app again in a terminal with: pnpm start"}
        </p>
      )}
      {status === "outdated" && (
        <div className="flex items-center gap-3 border-b border-line bg-card px-4 py-2 text-sm">
          <p>
            <strong className="font-medium text-ask">Z7 Code was updated.</strong> Reload the page to keep using it.
          </p>
          <Button onClick={() => location.reload()}>Reload the page</Button>
        </div>
      )}
    </div>
  );
}
