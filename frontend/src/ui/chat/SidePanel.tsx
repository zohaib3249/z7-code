import { Fragment, useState, type ReactNode } from "react";
import type { MethodResult } from "../../../../shared/protocol.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { hasGit, type Place, placeText, tooEarly, wholePull } from "../../logic/parts.ts";
import { chatViewHref, diffText, toPart, type ChatView, type SideTab } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import type { AutoView } from "../../../../shared/auto.ts";
import { StepsPanel } from "../auto/StepsPanel.tsx";
import { isWorking } from "../../logic/helpers.ts";
import { shownWords } from "../../logic/tabs.ts";
import { Blank, Button, Menu } from "../bits.tsx";
import { useWidth } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { ArtifactsPanel } from "../artifacts/ArtifactsPanel.tsx";
import { ResourcesPanel } from "../context/ResourcesPanel.tsx";
import { AgentsPanel } from "./AgentsPanel.tsx";
import { Changes } from "./Changes.tsx";
import { ChecklistPanel } from "./ChecklistPanel.tsx";
import { Decisions } from "./Decisions.tsx";
import { PlanPanel } from "./PlanPanel.tsx";
import { PreviewPanel } from "./PreviewPanel.tsx";
import { PullCount, PullList, PullPanel, type Pulls } from "../pull/PullPanel.tsx";
import { MapPanel } from "../codemap/MapPanel.tsx";
import { ChatFlows } from "../workflows/ChatFlows.tsx";
import { OfPart, showIn } from "./Parts.tsx";

const WORDS: Record<SideTab, string> = { steps: "Steps", checklist: "Checklist", agents: "Agents", resources: "Resources", plan: "Plan", decisions: "Memory", changes: "Changes", map: "Code map", preview: "Preview", pull: "Pull request", workflows: "Workflows", artifacts: "Artifacts" };
/** What is not there yet needs a word more. */
const OFFER: Record<SideTab, string> = {
  steps: "Steps",
  checklist: "Checklist: the steps of the work",
  agents: "Agents: who works on it",
  resources: "Resources: files, tickets, meetings",
  plan: "Plan: what will change, before it does",
  decisions: "Memory: what is decided and remembered",
  changes: "Changes: what is different in the files",
  map: "Code map: the parts of the code and how they connect",
  preview: "Preview: this repo's page, live",
  pull: "Pull request",
  workflows: "Workflows: this repo's checks, run here",
  artifacts: "Artifacts: pages and documents",
};

/** Which tabs there are and which is open, see logic/tabs.ts. */
export interface Side {
  tabs: { id: SideTab; closes: boolean }[];
  /** What "+" offers. */
  more: SideTab[];
  /** Null = there is nothing yet. */
  tab: SideTab | null;
  add: (id: SideTab) => void;
  close: (id: SideTab) => void;
}

/** Beside the chat: what came out of it, and what it was given. */
export function SidePanel({ client, data, connected, place, side: { tabs, more, tab, add, close }, full, setFull, all: allOpen, setAll, terminal, auto, show, draft, draftOf, agents, places: everywhere, pulls, connect, toChat }: { /** Null = there is none here. */ terminal: ((part: string | null, run: boolean) => Promise<void>) | null; client: WsClient; data: ThreadData; connected: boolean; place: ChatView; side: Side; /** It fills the window. */ full: boolean; setFull: (full: boolean) => void; /** All changes are on the whole screen. */ all: boolean; setAll: (on: boolean) => void; draftOf: (about: string) => ChatDraft; agents: { data: MethodResult<"helpers.list"> | null; error: string | null }; /** All it works in, its own first. */ places: readonly Place[]; pulls: Pulls; /** Null = no repo can be added here. */ connect: (() => void) | null; /** Null = it does not work by itself. */ auto: AutoView | null; show: (patch: Partial<ChatView>) => void; /** The next message of this chat. */ draft: ChatDraft; /** The chat comes into view where only one of both fits. */ toChat: () => void }) {
  const { thread } = data;
  const places = everywhere.filter(hasGit);
  /** More than its own, so what belongs to a repo says which one. */
  const many = places.some((p) => p.part !== null);
  const at = places.find((p) => p.threadId === place.part) ?? places[0];
  const there = at?.threadId ?? thread.id;
  const working = [...(agents.data?.helpers ?? []), ...(agents.data?.parts ?? []).flatMap((p) => [{ state: p.runState === "running" ? ("working" as const) : p.runState === "waiting" ? ("needs" as const) : ("done" as const) }, ...p.helpers])].filter(isWorking).length;
  const whole = many ? wholePull(places, pulls.views) : null;
  const open = (path: string, at: number | null = null) => show({ page: "code", open: path, at, diff: null });
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const wordsOf = (id: SideTab) => (id === "pull" && many ? "Pull requests" : WORDS[id]);
  const { shown, hidden } = shownWords(
    tabs.map((t) => ({ ...t, words: wordsOf(t.id), text: t.id === "agents" && working > 0 ? `${wordsOf(t.id)} ${working}` : wordsOf(t.id) })),
    tab ?? "",
    useWidth(bar) - 40 - 38 - (more.length > 0 ? 34 : 0) - (whole ? 24 : 0),
  );
  const pick = (id: SideTab) => show({ tab: id, ...(id === "agents" && tab === id ? { agent: null } : id === "workflows" && tab === id ? { flow: null } : id === "pull" && many ? toPart(null) : {}) });
  const shut = (id: SideTab) => {
    close(id);
    requestAnimationFrame(() => bar?.querySelector("button")?.focus());
  };
  const offers = more.map((id) => ({ id, text: id === "pull" ? wordsOf(id) : OFFER[id], onPick: () => add(id) }));
  const openFile = place.open;
  const openAt = place.at;
  return (
    <>
      {openFile && (
        <button type="button" onClick={() => show({ page: "code" })} title="Open in code" className="flex min-h-7 w-full items-center gap-1.5 border-b border-line px-5 text-xs text-quiet hover:bg-hover hover:text-ink">
          <Icon name="file" size={12} />
          <span className="min-w-0 flex-1 truncate text-left">{openFile}{openAt ? `:${openAt}` : ""}</span>
          <span className="shrink-0">Open</span>
        </button>
      )}
      <nav ref={setBar} aria-label="Beside the chat" className="tabs px-5">
        {shown.map(({ id, words, closes }) => (
          <Fragment key={id}>
            <button type="button" aria-current={tab === id ? "page" : undefined} onClick={() => pick(id)}>
              {words}
              {id === "agents" && working > 0 && (
                <span className="text-xs text-good tabular-nums" title={working === 1 ? "1 agent is working" : `${working} agents are working`}>
                  {working}
                </span>
              )}
              {id === "pull" && whole && <PullCount whole={whole} />}
            </button>
            {closes && (
              <button type="button" aria-label={`Close ${words}`} title={`Close ${words}`} onClick={() => shut(id)} className="-ml-2.5 px-0.5!">
                <Icon name="close" size={12} />
              </button>
            )}
          </Fragment>
        ))}
        {hidden.length > 0 && (
          <Menu label={`${hidden.length} more beside the chat`} items={hidden.map(({ id, text }) => ({ id, text, onPick: () => pick(id) }))} className="h-auto! w-auto! rounded-none! px-1!">
            {hidden.length} more
            <Icon name="down" size={12} />
          </Menu>
        )}
        {offers.length > 0 && <Menu label="Open something else here" icon="plus" items={offers} className="h-auto! w-auto! rounded-none! px-1!" />}
        <span className="min-w-0 flex-1" />
        {(tab === "preview" || tab === "map") && (
          <button type="button" aria-label={full ? "Back beside the chat" : "Fill the whole window"} title={full ? "Back beside the chat (Esc)" : "Fill the whole window"} onClick={() => setFull(!full)}>
            <Icon name={full ? "unfull" : "full"} />
          </button>
        )}
      </nav>
      {tab === null ? (
        <Blank title="Nothing here yet">
          <p className="text-quiet">What comes out of this chat shows up here by itself. You can also open something now.</p>
          <div className="flex flex-col items-stretch gap-1.5">
            {offers.map((o) => (
              <Button key={o.id} onClick={o.onPick} className="justify-start">
                {o.text}
              </Button>
            ))}
          </div>
        </Blank>
      ) : tab === "steps" && auto ? <StepsPanel client={client} threadId={thread.id} view={auto} connected={connected} openPlan={() => show({ tab: "plan" })} openChecklist={() => show({ tab: "checklist" })} openAgent={(agent) => show({ tab: "agents", agent })} /> : tab === "checklist" ? <ChecklistPanel client={client} data={data} connected={connected} /> : tab === "agents" ? <AgentsPanel client={client} data={data} connected={connected} agent={place.agent} list={agents.data} error={agents.error} repo={places.find((p) => p.part === null)?.repo ?? null} draftOf={draftOf} show={show} toChat={toChat} /> : tab === "plan" ? <PlanPanel client={client} data={data} connected={connected} place={place} show={show} open={open} toChat={toChat} /> : tab === "decisions" ? <Decisions client={client} data={data} connected={connected} /> : tab === "changes" ? (
        <Changes key={thread.id} client={client} thread={thread} places={places} at={place.part} whole={allOpen} setWhole={setAll} open={(repo, diff) => (setAll(false), show({ ...toPart(repo === thread.id ? null : repo), page: "code", list: "changes", diff: diffText(diff) }))} locked={thread.archivedAt !== null} toChat={toChat} toAgent={(agent) => show({ tab: "agents", agent })} connect={connect} />
      ) : tab === "map" ? <MapPanel key={thread.id} client={client} threadId={thread.id} open={(repo, path, line) => show({ ...toPart(repo === thread.id ? null : repo), page: "code", open: path, at: line, diff: null })} /> : tab === "preview" ? <PreviewPanel terminal={terminal} client={client} data={data} connected={connected} place={place} show={show} toChat={toChat} leaveFull={() => setFull(false)} /> : tab === "pull" ? (
        !many ? <PullPanel client={client} data={data} connected={connected} toChat={toChat} pr={place.pr} show={show} draft={draft} /> : place.part === null || !at ? <PullList places={places} pulls={pulls} open={(id) => show(toPart(id))} /> : (
          <>
            <Which>
              <button type="button" onClick={() => show(toPart(null))} className="flex min-h-8 items-center gap-2 text-sm text-quiet hover:text-ink">
                <Icon name="back" size={14} />
                All pull requests
              </button>
              <span className="min-w-0 truncate text-sm text-quiet">{placeText(at)}</span>
            </Which>
            {at.part ? (
              <OfPart key={there} client={client} threadId={there}>
                {(data, _older, live) => <PullPanel client={client} data={data} connected={connected && live} toChat={at.part?.agent ? () => showIn(there, show)({ tab: "agents", agent: null }) : toChat} early={tooEarly(at, places, pulls.views)} pr={place.pr} show={show} draft={at.part?.agent ? draftOf(`chat:${there}`) : draft} />}
              </OfPart>
            ) : (
              <PullPanel client={client} data={data} connected={connected} toChat={toChat} early={tooEarly(at, places, pulls.views)} pr={place.pr} show={show} draft={draft} />
            )}
          </>
        )
      ) : tab === "workflows" && at ? (
        <ChatFlows key={there} client={client} projectId={at.part?.projectId ?? thread.projectId} branch={at.branch} own={at.part === null && thread.workspaceKind === "existing"} places={many ? places : null} at={there} pick={(id) => show(toPart(id === thread.id ? null : id))} run={place.flow ?? null} hrefOf={(flow) => chatViewHref(thread.id, { ...place, tab: "workflows", flow })} connected={connected} draft={at.part?.agent ? draftOf(`chat:${there}`) : draft} toChat={at.part?.agent ? () => showIn(there, show)({ tab: "agents", agent: null }) : toChat} />
      ) : tab === "artifacts" ? <ArtifactsPanel client={client} data={data} connected={connected} place={place} show={show} draft={draft} toChat={toChat} /> : <ResourcesPanel client={client} data={data} draft={draft} places={everywhere} connect={connect} />}
    </>
  );
}

const Which = ({ children }: { children: ReactNode }) => <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line px-5 py-1.5">{children}</div>;
