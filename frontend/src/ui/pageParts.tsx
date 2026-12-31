import type { ComponentType } from "react";
import type { ChatDraft } from "../logic/newChat.ts";
import type { Route } from "../logic/route.ts";
import { settingsPageOf } from "../logic/settingsPages.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Bones, PageHead } from "./bits.tsx";
import { inSpareTime, later } from "./later.tsx";
import { BarBones, SettingsBones } from "./PageBones.tsx";

// Every page is a file of its own, so the left bar is there before all of them. What stands in its place looks like it.

type PageProps = { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft };
type RestPage = Extract<Route, { rest: string[] }>["page"];

const inSettings = (page: RestPage) => ({ wait: ({ rest }: PageProps) => <SettingsBones page={settingsPageOf({ page, rest }) ?? "general"} /> });
const underBar = (title: string) => ({ wait: () => <BarBones title={title} /> });
const list = {
  wait: () => (
    <div className="flex min-h-0 flex-1">
      <section aria-label="Inbox" className="flex w-full shrink-0 flex-col border-line md:w-[340px] md:border-r xl:w-[400px]">
        <h1 className="flex min-h-12 items-center px-5 text-lg font-medium">Inbox</h1>
        <Bones lines={8} className="px-5 pt-4" />
      </section>
    </div>
  ),
};
const wide = {
  wait: ({ rest }: PageProps) => rest.length > 0 ? <Bones lines={6} className="mx-auto max-w-[760px] px-4 pt-16" /> : (
    <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-6 px-4 py-5 md:px-8 md:py-10">
      <PageHead title="Artifacts" about="Pages, documents, diagrams and tables your agents made." />
      <Bones lines={6} className="px-1" />
    </div>
  ),
};
/** As `StartPage`. */
const start = { wait: () => <Bones lines={5} className="mx-auto max-w-[720px] px-4 pt-[clamp(24px,9vh,96px)] sm:px-5" /> };

export const ChatPage = later(() => import("./chat/ChatPage.tsx").then((m) => m.ChatPage), {
  wait: ({ top }) => (
    <>
      {top}
      <Bones lines={7} className="mx-auto max-w-[760px] px-4 pt-16" />
    </>
  ),
});
export const NewChat = later(() => import("../pages/NewChat.tsx").then((m) => m.NewChat), start);
export const PlainNewChat = later(() => import("../pages/NewChat.tsx").then((m) => m.PlainNewChat), start);
export const Setup = later(() => import("../pages/Setup.tsx").then((m) => m.Setup), start);

/** Pages that stand on their own. `rest` = the address after the page's own. */
export const PAGES: Record<RestPage, ComponentType<PageProps> & { load: () => Promise<void> }> = {
  inbox: later<PageProps>(() => import("../pages/Inbox.tsx").then((m) => m.Inbox), list),
  artifacts: later<PageProps>(() => import("../pages/Artifacts.tsx").then((m) => m.Artifacts), wide),
  databases: later<PageProps>(() => import("../pages/Databases.tsx").then((m) => m.Databases), underBar("Databases")),
  servers: later<PageProps>(() => import("../pages/Servers.tsx").then((m) => m.Servers), underBar("Servers")),
  repos: later<PageProps>(() => import("../pages/Repos.tsx").then((m) => m.Repos), underBar("Skills repo")),
  agents: later<PageProps>(() => import("../pages/Agents.tsx").then((m) => m.Agents), underBar("Agents and rules")),
  rules: later<PageProps>(() => import("../pages/Rules.tsx").then((m) => m.Rules), underBar("Agents and rules")),
  guardrails: later<PageProps>(() => import("../pages/Guardrails.tsx").then((m) => m.Guardrails), underBar("Agents and rules")),
  limits: later<PageProps>(() => import("../pages/Limits.tsx").then((m) => m.Limits), inSettings("limits")),
  settings: later<PageProps>(() => import("../pages/Settings.tsx").then((m) => m.Settings), inSettings("settings")),
};

/** Asked for before anything is drawn: it comes while the left bar is made. */
export function loadPage(route: Route): void {
  const page = "rest" in route ? PAGES[route.page] : route.page === "chat" ? ChatPage : route.page === "setup" ? Setup : NewChat;
  // The page itself says what is wrong.
  page.load().catch(() => {});
}

/** All of them, after the one that is open: a click never waits, also when an update has taken the files away meanwhile. */
export const warmPages = (): (() => void) => inSpareTime(ChatPage.load, NewChat.load, PlainNewChat.load, PAGES.inbox.load, PAGES.settings.load, ...Object.values(PAGES).map((p) => p.load));
