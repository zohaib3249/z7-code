import { useMemo, type ReactNode } from "react";
import type { PartLine } from "../../../../shared/protocol.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { OpenPath } from "../../logic/paths.ts";
import { asksUser, partAgent, type Place, placeText } from "../../logic/parts.ts";
import { chatHref, chatViewHref, readChatView, type ChatView } from "../../logic/route.ts";
import { chatMark } from "../../logic/sidebar.ts";
import { isActive, timeline } from "../../logic/timeline.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { OfChat } from "../artifacts/Card.tsx";
import { Button, Dialog, ErrorText, Link, Menu } from "../bits.tsx";
import { goTo, useAction, useThread } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { PART, TONE } from "./AgentGraph.tsx";
import { HaltButton, HaltError } from "../auto/InChat.tsx";
import { TextPicture } from "../Pictures.tsx";
import { AskCard } from "./AskCard.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { Rows } from "./Rows.tsx";
import { Scroller } from "./Scroller.tsx";
import { Write } from "./Write.tsx";

type Show = (patch: Partial<ChatView>) => void;

/** What the chat of a part has, once it is there. */
export function OfPart({ client, threadId, children }: { client: WsClient; threadId: string; children: (data: ThreadData, older: (() => Promise<void>) | null) => ReactNode }) {
  const { status, message, data, older } = useThread(client, threadId);
  if (data) return children(data, data.cursor === null ? null : older);
  return <div className="px-5 py-4">{status === "gone" || status === "error" ? <ErrorText>{message}</ErrorText> : <p className="text-quiet">Loading…</p>}</div>;
}

/** Where something of a part opens: beside the main chat where that has a place for it, else in the part's own chat. */
export function showIn(threadId: string, show: Show): Show {
  return ({ agent, ...patch }) => {
    const { tab } = patch;
    if (tab !== undefined && tab !== null && !["agents", "changes", "pull"].includes(tab)) return goTo(chatViewHref(threadId, { ...readChatView(""), ...patch }));
    show({ ...patch, part: threadId, ...(agent === undefined ? {} : { agent: partAgent(threadId, agent) }) });
  };
}

/** The agent of another repo, beside the chat it works for: all it did, and a box to write to it. */
export function PartView({ client, data, older, part, connected, draft, focus, show }: { client: WsClient; data: ThreadData; older: (() => Promise<void>) | null; part: PartLine; connected: boolean; draft: ChatDraft; focus: boolean; show: Show }) {
  const { thread, runs } = data;
  const rows = useMemo(() => timeline(data.items, data.runs, data.checkpoints), [data]);
  const running = runs.find(isActive);
  const mark = chatMark(thread);
  const inPart = useMemo(() => showIn(thread.id, show), [thread.id, show]);
  const opener = useMemo(() => ({ folder: thread.worktreePath, open: (path: string, at: number | null) => inPart({ page: "code", open: path, at }), picture: (path: string, name: string) => <TextPicture src={`/api/chat-file?chat=${thread.id}&path=${encodeURIComponent(path)}`} name={name} path={path} /> }), [thread.worktreePath, thread.id, inPart]);
  const stop = useAction({ again: true });
  const stopping = (running?.stopRequestedAt ?? null) !== null || stop.phase !== "ready";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-1 border-b border-line px-5 pt-2 pb-3">
        <div className="flex items-center justify-between gap-3">
          <button type="button" autoFocus={focus} onClick={() => show({ agent: null })} className="flex min-h-8 items-center gap-2 text-sm text-quiet hover:text-ink">
            <Icon name="back" size={14} />
            All agents
          </button>
          <Link href={chatHref(thread.id)} className="text-sm text-quiet hover:text-ink hover:underline">
            Open it alone
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-lg font-medium">{part.repo}</h2>
          {thread.branch && <span className="min-w-0 truncate font-mono text-xs text-quiet">{thread.branch}</span>}
          {mark && <span className={`text-sm ${TONE[PART[mark.tone]]}`}>{mark.text}</span>}
        </div>
        <p className="text-quiet [overflow-wrap:anywhere]">{part.title}</p>
      </header>
      <Scroller asking={running?.status === "waiting"} working={running !== undefined} older={older}>
        <OpenPath value={thread.worktreePath === null ? null : opener}>
          <OfChat client={client} threadId={thread.id} peek={false} open={(artifact) => inPart({ tab: "artifacts", artifact, version: null })}>
            <Rows client={client} rows={rows} data={data} connected={connected} clone={null} takeBack={null} onOpenPull={() => inPart({ tab: "pull" })} onOpenChanges={() => inPart({ tab: "changes" })} onOpenPlan={(plan) => inPart({ tab: "plan", plan })} onOpenAgent={(agent) => inPart({ tab: "agents", agent })} />
          </OfChat>
        </OpenPath>
      </Scroller>
      <Write client={client} data={data} repoId={thread.projectId} draft={draft} connected={connected} byItself={false} needsClaude="This chat does a part for another chat. Only Claude can do that." halt={running ? (
        <>
          <HaltError>{stop.error}</HaltError>
          <HaltButton icon="stop" label={stopping ? "Stopping…" : "Stop this agent"} title={stopping ? "Stopping…" : `Stop the work in ${part.repo}. The main agent goes on`} tone="bad" disabled={stopping || !connected} onClick={() => void stop.run(() => client.request("thread.stop", { threadId: thread.id }))} />
        </>
      ) : null} />
    </div>
  );
}

/** What the parts want to know stands in the main chat too. It is the same card: an answer counts everywhere. */
export function PartAsks({ client, parts, connected, open }: { client: WsClient; parts: readonly PartLine[]; connected: boolean; open: (threadId: string) => void }) {
  return parts.filter(asksUser).map((part) => (
    <section key={part.threadId} aria-label={`${part.repo} needs you`} className="flex flex-col gap-2">
      <button type="button" onClick={() => open(part.threadId)} className="flex items-center gap-1.5 self-start text-sm text-quiet hover:text-ink">
        From the agent in <span className="text-ink">{part.repo}</span>
        <Icon name="right" size={13} />
      </button>
      <OfPart client={client} threadId={part.threadId}>
        {({ items }) =>
          items
            .filter((i) => i.status === "pending")
            .map((i) => (i.type === "approval_request" ? <AskCard key={i.id} client={client} item={i as Parameters<typeof AskCard>[0]["item"]} connected={connected} /> : i.type === "user_input_request" ? <QuestionCard key={i.id} client={client} item={i as Parameters<typeof QuestionCard>[0]["item"]} connected={connected} /> : null))
        }
      </OfPart>
    </section>
  ));
}

/** The other repos in the head of the chat: by name as many as fit, the rest behind "+2". */
export function PartsInHead({ places, fits, open }: { places: readonly Place[]; fits: number; open: (threadId: string) => void }) {
  const rest = places.slice(fits);
  return (
    <>
      {places.slice(0, fits).map((p) => (
        <button key={p.threadId} type="button" onClick={() => open(p.threadId)} title={`This chat works here too. Open its agent in ${p.repo}`} className="group flex min-w-0 items-center gap-1.5">
          <span className="text-quiet">+</span>
          <span className="shrink-0 font-medium group-hover:underline">{p.repo}</span>
          {p.branch !== null && (
            <>
              <span className="text-quiet">/</span>
              <span className="truncate font-mono text-xs text-quiet">{p.branch}</span>
            </>
          )}
        </button>
      ))}
      {rest.length > 0 && (
        <Menu label={`Also works in ${rest.map((p) => p.repo).join(", ")}`} className="w-auto! px-1.5 text-sm pointer-coarse:h-10!" items={rest.map((p) => ({ id: p.threadId, text: placeText(p), onPick: () => open(p.threadId) }))}>
          +{rest.length}
        </Menu>
      )}
    </>
  );
}

/** Stop, while other repos work too: which of it. */
export function StopParts({ client, threadId, repos, main, onClose }: { client: WsClient; threadId: string; repos: string; /** The main agent works too. */ main: boolean; onClose: () => void }) {
  const stop = useAction();
  const go = (parts: boolean) =>
    void stop.run(async () => {
      await client.request("thread.stop", { threadId, parts });
      onClose();
    });
  return (
    <Dialog title={main ? `Stop ${repos} too?` : `Stop the work in ${repos}?`} onClose={onClose}>
      <div className="flex flex-col gap-4 p-4">
        <p>What is done so far stays. You can go on with a new message at any time.</p>
        <ErrorText>{stop.error}</ErrorText>
        <div className="flex flex-wrap justify-end gap-2">
          <Button look="quiet" onClick={onClose}>
            Go back
          </Button>
          {main && (
            <Button disabled={stop.phase !== "ready"} onClick={() => go(false)}>
              Only the main agent
            </Button>
          )}
          <Button look="main" disabled={stop.phase !== "ready"} onClick={() => go(true)}>
            {main ? "Stop all" : "Stop"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
