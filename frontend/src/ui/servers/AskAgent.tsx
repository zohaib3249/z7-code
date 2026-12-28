import { createContext, useEffect, useMemo, useState } from "react";
import { WITHOUT_REPO } from "../../../../shared/withoutRepo.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { chatHref, chatViewHref, readChatView, type ChatView } from "../../logic/route.ts";
import { isActive, timeline } from "../../logic/timeline.ts";
import { whoAnswers } from "../../../../shared/providers.ts";
import { Who } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { OfChat } from "../artifacts/Card.tsx";
import { HaltButton, HaltError } from "../auto/InChat.tsx";
import { Button, IconButton, Link } from "../bits.tsx";
import { OfPart } from "../chat/Parts.tsx";
import { Rows } from "../chat/Rows.tsx";
import { Scroller } from "../chat/Scroller.tsx";
import { Write } from "../chat/Write.tsx";
import { goTo, useAction } from "../hooks.ts";
import { StartCard } from "../StartCard.tsx";
import { SMALL } from "./parts.tsx";

/** Opens the agent beside the page, with this text of a terminal. Null = there is none here. */
export const AskHere = createContext<((terminal: string) => void) | null>(null);

const KEY = "z7:servers:asked";
const readAsked = (): Record<string, string> => {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return typeof all === "object" && all !== null ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
};
/** The chat that was started from a place last. */
export const askedAt = (place: string): string | null => readAsked()[place] ?? null;

/** What an agent is asked about it stays a normal chat, also in the list on the left. */
export function AskAgent({ client, place, about, draftOf, onClose }: { client: WsClient; place: string; /** "the server web-1" */ about: string; draftOf: (about: string) => ChatDraft; onClose: () => void }) {
  const [chat, setChat] = useState(() => askedAt(place));
  const keep = (id: string | null) => {
    const { [place]: _, ...rest } = readAsked();
    try {
      localStorage.setItem(KEY, JSON.stringify(id === null ? rest : { ...rest, [place]: id }));
    } catch {
      // Only not kept.
    }
    setChat(id);
  };
  const draft = draftOf(`servers:${place}`);
  // It should be able to do something here, whatever chats usually begin with.
  useEffect(() => {
    if (draft.getState().mode === null) draft.change({ mode: "auto" });
  }, [draft]);
  return (
    <section aria-label="Ask an agent" className="flex min-h-0 min-w-0 flex-1 flex-col bg-page">
      <header className="flex min-h-12 shrink-0 items-center gap-1 border-b border-line pr-2 pl-4">
        <h2 className="min-w-0 flex-1 truncate font-medium">Ask an agent</h2>
        {chat !== null && (
          <>
            <Link href={chatHref(chat)} className="px-2 text-sm text-quiet hover:text-ink hover:underline">Open as chat</Link>
            <Button look="quiet" className={SMALL} onClick={() => keep(null)}>New</Button>
          </>
        )}
        <IconButton icon="close" label="Close the agent. It goes on working" onClick={onClose} />
      </header>
      {chat === null ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          <p className="text-sm text-quiet">It knows that this is about {about}. If agents may not use it yet, it asks you here first.</p>
          <StartCard
            client={client}
            draft={draft}
            projectId={WITHOUT_REPO}
            placeholder="What should it look at or do?"
            blocked={false}
            start={async (chat) => {
              const { threadId } = await client.request("chat.start", { ...chat, text: `${chat.text}\n\nThis is about ${about}. Use the tool “servers” for it.`.trim(), projectId: WITHOUT_REPO });
              keep(threadId);
            }}
          />
        </div>
      ) : (
        <OfPart key={chat} client={client} threadId={chat}>
          {(data, older, live) => <Talk client={client} data={data} older={older} live={live} draft={draftOf(`chat:${chat}`)} />}
        </OfPart>
      )}
    </section>
  );
}

function Talk({ client, data, older, live, draft }: { client: WsClient; data: ThreadData; older: (() => Promise<void>) | null; live: boolean; draft: ChatDraft }) {
  const { thread, runs } = data;
  const rows = useMemo(() => timeline(data.items, data.runs, data.checkpoints), [data]);
  const running = runs.find(isActive);
  const stop = useAction({ again: true });
  const stopping = (running?.stopRequestedAt ?? null) !== null || stop.phase !== "ready";
  /** What needs more room opens in the chat itself. */
  const show = (patch: Partial<ChatView>) => goTo(chatViewHref(thread.id, { ...readChatView(""), ...patch }));
  return (
    <Who value={whoAnswers(thread.model)}>
      <Scroller asking={running?.status === "waiting"} working={running !== undefined} older={older} cut={data.cut === true} live={live}>
        <OfChat client={client} threadId={thread.id} peek={false} open={(artifact) => show({ tab: "artifacts", artifact, version: null })}>
          <Rows client={client} rows={rows} data={data} connected={live} clone={null} takeBack={null} onOpenPull={() => show({ tab: "pull" })} onOpenChanges={() => show({ tab: "changes" })} onOpenPlan={(plan) => show({ tab: "plan", plan })} onOpenAgent={(agent) => show({ tab: "agents", agent })} />
        </OfChat>
      </Scroller>
      <Write client={client} data={data} repoId={thread.projectId} draft={draft} connected={live} byItself={false} needsClaude={null} halt={running ? (
        <>
          <HaltError>{stop.error}</HaltError>
          <HaltButton icon="stop" label={stopping ? "Stopping…" : "Stop"} title={stopping ? "Stopping…" : "Stop the answer"} tone="bad" disabled={stopping || !live} onClick={() => void stop.run(() => client.request("thread.stop", { threadId: thread.id }))} />
        </>
      ) : null} />
    </Who>
  );
}
