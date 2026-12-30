import { FreeMark, useFree } from "../Free.tsx";
import { createContext, type FormEvent, type ReactNode, useMemo, useState, useSyncExternalStore } from "react";
import { openQuestion } from "../../../../shared/openQuestion.ts";
import { WITHOUT_REPO } from "../../../../shared/withoutRepo.ts";
import { countText } from "../../logic/database/grid.ts";
import { lastAccount } from "../../logic/lastAccount.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { picksOf } from "../../logic/picks.ts";
import { askedBeside } from "../../logic/quoted.ts";
import { chatHref, chatViewHref, readChatView, type ChatView } from "../../logic/route.ts";
import { isActive, timeline } from "../../logic/timeline.ts";
import { whoAnswers } from "../../../../shared/providers.ts";
import { Who } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import type { ThreadData } from "../../rpc/threadStore.ts";
import { OfChat } from "../artifacts/Card.tsx";
import { Button, ErrorText, IconButton, Link } from "../bits.tsx";
import { OfPart } from "../chat/Parts.tsx";
import { Rows } from "../chat/Rows.tsx";
import { useNewest } from "../chat/newest.ts";
import { Scroller } from "../chat/Scroller.tsx";
import { goTo, useAction, useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";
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

/** A small talk beside the page, as Claude is beside a database. Behind it is a normal chat, also in the list on the left. */
export function AskAgent({ client, place, name, about, terminal, onTerminal, draftOf, onClose }: { client: WsClient; place: string; /** On top: "web-1". */ name: string; /** "the server web-1" */ about: string; /** What goes along from a terminal. */ terminal: string | null; onTerminal: (text: string | null) => void; draftOf: (about: string) => ChatDraft; onClose: () => void }) {
  const [chat, setChat] = useState(() => askedAt(place));
  const connected = useConnection(client) === "open";
  const keep = (id: string | null) => {
    const { [place]: _, ...rest } = readAsked();
    try {
      localStorage.setItem(KEY, JSON.stringify(id === null ? rest : { ...rest, [place]: id }));
    } catch {
      // Only not kept.
    }
    setChat(id);
  };
  const along = { terminal, onTerminal, connected };
  const first = draftOf(`servers:${place}`);
  return (
    <section aria-label="Ask an agent" className="flex min-h-0 min-w-0 flex-1 flex-col bg-page">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-1 pl-3 text-sm">
        <h2 className="font-medium">Agent</h2>
        <span className="min-w-0 flex-1 truncate text-xs text-quiet">{name}</span>
        {chat !== null && (
          <>
            <IconButton icon="open" label="Open as a chat, with everything it did" className="size-7!" onClick={() => goTo(chatHref(chat))} />
            <IconButton icon="plus" label="New conversation" className="size-7!" onClick={() => keep(null)} />
          </>
        )}
        <IconButton icon="close" label="Close. The agent goes on working" className="size-7!" onClick={onClose} />
      </header>
      {chat === null ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3 text-sm">
            <p>Ask in plain words. The agent looks at {name} and tells you what it found.</p>
            {useFree(client) === "all" ? <FreeMark client={client} /> : <p className="text-quiet">What it may change is set at the top of this page.</p>}
          </div>
          <Field
            {...along}
            draft={first}
            send={(words) =>
              first.send({ mode: "auto", agent: null, account: lastAccount("claude") }, async (chat) => {
                const { threadId } = await client.request("chat.start", { ...chat, mode: "auto", text: askedBeside(words, terminal, `This is about ${about}. Use the tool “servers” for it.`), projectId: WITHOUT_REPO });
                onTerminal(null);
                keep(threadId);
              })
            }
          />
        </>
      ) : (
        <OfPart key={chat} client={client} threadId={chat}>
          {(data, older, live) => <Talk {...along} client={client} data={data} older={older} live={live} draft={draftOf(`chat:${chat}`)} />}
        </OfPart>
      )}
    </section>
  );
}

interface With {
  terminal: string | null;
  onTerminal: (text: string | null) => void;
  connected: boolean;
}

function Talk({ client, data, older, live, draft, ...rest }: With & { client: WsClient; data: ThreadData; older: (() => Promise<void>) | null; live: boolean; draft: ChatDraft }) {
  const { thread, runs, items } = data;
  const rows = useMemo(() => timeline(items, runs, data.checkpoints), [items, runs, data.checkpoints]);
  const drawn = useNewest(rows, older);
  const running = runs.find(isActive);
  const waits = runs.filter((r) => r.status === "queued").length;
  const question = openQuestion(items);
  const stop = useAction({ again: true });
  const stopping = (running?.stopRequestedAt ?? null) !== null || stop.phase !== "ready";
  /** What needs more room opens in the chat itself. */
  const show = (patch: Partial<ChatView>) => goTo(chatViewHref(thread.id, { ...readChatView(""), ...patch }));
  const send = (words: string) =>
    draft.send({ mode: thread.mode ?? "auto", agent: thread.agentType }, async ({ commandId, attachments }) => {
      await client.request("thread.send", { commandId, threadId: thread.id, text: askedBeside(words, rest.terminal, null), attachments, comments: [], ...(question ? { picked: picksOf(question.id) } : {}) });
      rest.onTerminal(null);
    });
  return (
    <Who value={whoAnswers(thread.model)}>
      <Scroller asking={running?.status === "waiting"} working={running !== undefined} older={drawn.older} hidden={drawn.hidden} cut={data.cut === true} rest={data.rest} live={live}>
        <OfChat client={client} threadId={thread.id} peek={false} open={(artifact) => show({ tab: "artifacts", artifact, version: null })}>
          <Rows client={client} rows={drawn.rows} data={data} connected={live} clone={null} takeBack={null} onOpenPull={() => show({ tab: "pull" })} onOpenChanges={() => show({ tab: "changes" })} onOpenPlan={(plan) => show({ tab: "plan", plan })} onOpenAgent={(agent) => show({ tab: "agents", agent })} />
        </OfChat>
      </Scroller>
      <Field
        {...rest}
        connected={rest.connected && live}
        draft={draft}
        send={send}
        error={stop.error}
        note={waits === 0 ? null : <>{waits === 1 ? "Your message waits" : `${waits} messages wait`}. <Link href={chatHref(thread.id)} className="text-accent hover:underline">Open the chat</Link> to see why.</>}
        stop={running ? <Button className={SMALL} disabled={stopping || !live} onClick={() => void stop.run(() => client.request("thread.stop", { threadId: thread.id }))}>{stopping ? "Stopping…" : "Stop"}</Button> : null}
      />
    </Who>
  );
}

function Field({ draft, send, terminal, onTerminal, connected, note = null, error = null, stop = null }: With & { draft: ChatDraft; send: (words: string) => Promise<void>; note?: ReactNode; error?: string | null; /** Set while it answers. */ stop?: ReactNode }) {
  const s = useSyncExternalStore(draft.onChange, draft.getState);
  const can = connected && !s.sending && (s.text.trim() !== "" || terminal !== null);
  const go = (e?: FormEvent) => {
    e?.preventDefault();
    if (!can) return;
    // Only what is written can be sent.
    if (s.text.trim() === "") draft.change({ text: "What does this say?" });
    void send(draft.getState().text);
  };
  return (
    <form onSubmit={go} className="flex shrink-0 flex-col gap-2 border-t border-line p-3">
      {terminal !== null && (
        <span title={terminal.slice(0, 600)} className="flex items-center gap-1.5 self-start rounded-md bg-raised pl-2 text-xs">
          <Icon name="terminal" size={13} className="text-quiet" />
          {countText(terminal.split("\n").length, "line")} from the terminal
          <IconButton icon="close" label="Leave the terminal lines out" className="size-7! [&_svg]:size-3" onClick={() => onTerminal(null)} />
        </span>
      )}
      <ErrorText>{s.error ?? error}</ErrorText>
      <textarea
        aria-label="Ask the agent"
        autoFocus={matchMedia("(pointer: fine)").matches}
        rows={3}
        value={s.text}
        disabled={s.sending}
        onChange={(e) => draft.change({ text: e.target.value })}
        onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), go())}
        placeholder={terminal !== null ? "What does this say?" : "What is wrong here?"}
        className="field w-full resize-none text-sm!"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 flex-1 text-xs text-ask">{!connected ? "Not connected. What you wrote stays here." : note}</span>
        {stop}
        <Button type="submit" look="main" className={SMALL} disabled={!can}>{s.sending ? "Asking…" : "Ask"}</Button>
      </div>
    </form>
  );
}
