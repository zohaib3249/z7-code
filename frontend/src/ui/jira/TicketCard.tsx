import { useMemo, useState, type ReactNode } from "react";
import type { RepoName, TicketChat, TicketView, WatchedView } from "../../../../shared/protocol.ts";
import { notHere } from "../../../../shared/notHere.ts";
import { sameRepo } from "../../logic/inbox.ts";
import { dueText, storyOf } from "../../logic/jira.ts";
import { chatHref, newChatHref } from "../../logic/route.ts";
import { age, chatMark } from "../../logic/sidebar.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { BUTTON, CARD, DraftReply, Empty, PILL, Story, Waits } from "../automations/parts.tsx";
import { Button, ErrorText, IconButton, Link, Pill } from "../bits.tsx";
import { goTo, useAction, useAnswer, useNow, useOnce, useShell } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import { Outside, Part } from "../inbox/parts.tsx";
import { Said } from "../reviews/parts.tsx";
import { Select } from "../Select.tsx";
import { AREA } from "../skills/frame.tsx";
import { PHASE } from "./TicketPicker.tsx";

const nameOf = (r: RepoName) => `${r.owner}/${r.name}`;
const INK = { busy: "text-good", done: "text-good", ask: "text-ask", bad: "text-bad", quiet: "text-quiet" };

/** One ticket, also of others: what it says, what happened, what waits for the user, and the chats that work on it. */
export function TicketCard({ client, id, connected, close }: { client: WsClient; id: string; connected: boolean; close: () => void }) {
  const ticket = useAnswer(client, "jira.ticket", { key: id }, ["tickets", "jira"]);
  const watched = useAnswer(client, "automations.watched", { key: `ticket:${id}` }, ["automations", "decisions"]);
  const view = watched.data?.view ?? null;
  // Jira may be away; what the app knows by itself is shown then.
  if (!ticket.data && (view === null || ticket.error === null)) return <Empty error={ticket.error ?? watched.error} again={() => (ticket.refresh(), watched.refresh())} close={close} />;
  return <View client={client} id={id} data={ticket.data} error={ticket.error} again={ticket.refresh} view={view} connected={connected} close={close} />;
}

function View({ client, id, data, error, again, view, connected, close }: { client: WsClient; id: string; /** Null = Jira can't be asked. */ data: TicketView | null; error: string | null; again: () => void; /** Null = the app does not follow it. */ view: WatchedView | null; connected: boolean; close: () => void }) {
  const now = useNow();
  const move = useAction({ again: true });
  const t = data?.ticket ?? null;
  const steps = data?.steps ?? [];
  const chats = data?.chats ?? [];
  const url = t?.url ?? view?.row.url ?? null;
  const events = useMemo(() => (data ? storyOf(view?.events ?? [], data.comments, data.ticket.url) : (view?.events ?? [])), [data, view]);
  const due = t && dueText(t, now);
  const facts: [string, string][] = t
    ? [
        ["For", t.assignee === null ? "Nobody yet" : t.assignedToMe ? `${t.assignee} (you)` : t.assignee],
        ...(t.reporter ? [["From", t.reporter] as [string, string]] : []),
        ...(due ? [["", due.text] as [string, string]] : []),
        ...(t.labels.length > 0 ? [["Labels", t.labels.join(", ")] as [string, string]] : []),
      ]
    : [];
  // The state in Jira stands there already.
  const news = view && view.row.state.text !== t?.status ? view.row.state : null;
  return (
    <section aria-label={`Ticket ${id}`} className={`${CARD} gap-5!`}>
      <div className="flex items-center gap-2 text-sm text-quiet">
        <span className="min-w-0 flex-1 truncate">
          Jira{t?.type && ` / ${t.type}`} / <span className="font-mono">{id}</span>
        </span>
        <Outside url={url}>Open in Jira</Outside>
        <IconButton icon="close" label="Close the ticket" className="-my-2 -mr-2" onClick={close} />
      </div>
      <header className="flex flex-col gap-3">
        <h2 className="text-xl leading-tight font-medium [overflow-wrap:anywhere]">{visible(t?.title ?? view!.row.title)}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {t && <Pill tone={PHASE[t.phase]}>{t.status}</Pill>}
          {news && <Pill tone={PILL[news.tone]}>{news.text}</Pill>}
          {steps.length > 0 && <Select aria-label="Move the ticket in Jira" disabled={move.phase !== "ready" || !connected} value="" onPick={(step) => step && void move.run(() => client.request("jira.move", { key: id, step }))} options={[{ value: "", label: move.phase === "ready" ? "Move to…" : "Moving…" }, ...steps.map((s) => ({ value: s.id, label: s.name }))]} className="text-sm" />}
        </div>
        <ErrorText>{move.error}</ErrorText>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {facts.map(([name, value]) => (
            <div key={name} className="flex gap-1.5">
              <dt className={name === "" ? "sr-only" : "text-quiet"}>{name || "Due"}</dt>
              <dd className={`[overflow-wrap:anywhere] ${name === "" && due?.late ? "text-ask" : ""}`}>{value}</dd>
            </div>
          ))}
        </dl>
      </header>
      {error && (
        <div className="flex flex-col items-start gap-2 border-t border-line pt-3">
          <ErrorText>{error}</ErrorText>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
      {view && view.decisionId !== null && <Waits key={view.decisionId} client={client} id={view.decisionId} connected={connected} events={events} />}
      {t && (
        <Part title="What is asked">
          <Asked text={t.text.trim() || "The ticket has no text."} />
        </Part>
      )}
      <Part title="What happened">
        {events.length === 0 && <p className="text-quiet">Nobody wrote anything yet.</p>}
        <Story events={events} />
        {t && <Comment client={client} ticket={id} connected={connected}>{view && <DraftReply client={client} id={view.row.key} view={view} connected={connected} />}</Comment>}
      </Part>
      {data && (
        <section aria-label="Chats" className="flex flex-col gap-2.5 border-t border-line pt-4">
          <h3 className="font-medium">{chats.length === 0 ? "No chat works on this yet" : chats.length === 1 ? "1 chat works on this" : `${chats.length} chats work on this`}</h3>
          {chats.length > 0 && <ChatList client={client} chats={chats} now={now} />}
          <Start client={client} ticket={id} known={data.repo} />
        </section>
      )}
      {view?.threadId && !chats.some((c) => c.threadId === view.threadId) && (
        <div>
          <Link href={chatHref(view.threadId)} className={BUTTON}>
            Open the chat that worked on it
          </Link>
        </div>
      )}
    </section>
  );
}

function Asked({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const long = text.length > 1200 || text.split("\n").length > 16;
  return (
    <div className="flex flex-col items-start gap-1">
      <div className={long && !whole ? "max-h-72 overflow-hidden mask-b-from-70%" : ""}>
        <Said exact>{text}</Said>
      </div>
      {long && (
        <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="text-sm text-quiet underline underline-offset-2 hover:text-ink">
          {whole ? "Show less" : "Show all of it"}
        </button>
      )}
    </div>
  );
}

function ChatList({ client, chats, now }: { client: WsClient; chats: readonly TicketChat[]; now: number }) {
  const threads = useShell(client).data?.threads ?? [];
  return (
    <ul className="flex flex-col">
      {chats.map((c) => {
        const thread = threads.find((t) => t.id === c.threadId);
        const mark = thread && chatMark(thread);
        return (
          <li key={c.threadId}>
            <Link href={chatHref(c.threadId)} className="-mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 py-1.5 hover:bg-hover">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{c.title}</span>
                <span className="truncate text-xs text-quiet">
                  {c.repo}, {age(c.updatedAt, now)}
                </span>
              </span>
              {mark && <span className={`text-xs whitespace-nowrap ${INK[mark.tone]}`}>{mark.text}</span>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** A new chat with the ticket already connected. */
function Start({ client, ticket, known }: { client: WsClient; ticket: string; known: RepoName | null }) {
  const { data, error } = useAnswer(client, "repos.list", {}, ["repos"]);
  const [picked, setPicked] = useState<RepoName | null>(null);
  const repo = picked ?? known;
  const all = useMemo(() => {
    const list: RepoName[] = [...(data?.local.flatMap((l) => (l.github && !l.missing ? [l.github] : [])) ?? []), ...(data?.remote ?? [])];
    if (repo && !list.some((r) => sameRepo(r, repo))) list.unshift(repo);
    return list;
  }, [data, repo]);
  const start = () => {
    if (!repo) return;
    const local = data?.local.find((l) => l.github && !l.missing && !l.coming && sameRepo(l.github, repo));
    goTo(newChatHref(local?.projectId ?? notHere(repo), null, ticket));
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Repo for the chat" value={repo ? nameOf(repo) : ""} onPick={(v) => setPicked(all.find((r) => nameOf(r) === v) ?? null)} options={[...(repo ? [] : [{ value: "", label: "Pick the repo" }]), ...all.map((r) => ({ value: nameOf(r), label: nameOf(r) }))]} className="flex-[1_1_180px] text-sm" />
        <Button look="main" disabled={!repo || !data} onClick={start}>
          Start a chat
        </Button>
      </div>
      <p className="text-sm text-quiet">Start in the main repo. Claude looks at connected repos by itself.</p>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

/** `children` = stands beside the button. */
function Comment({ client, ticket, connected, children }: { client: WsClient; ticket: string; connected: boolean; children: ReactNode }) {
  const [text, setText] = useKept(`jira-comment:${ticket}`, "");
  const send = useOnce();
  return (
    <div className="flex flex-col items-start gap-2">
      <textarea aria-label="Your comment" rows={2} placeholder="Write a comment. Everyone who sees the ticket can read it" value={text} disabled={send.busy} onChange={(e) => setText(e.target.value)} className={`${AREA} field-sizing-content max-h-[40vh] resize-none`} />
      <ErrorText>{send.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-2">
      <Button
        disabled={text.trim() === "" || send.busy || !connected}
        onClick={() =>
          send.run(async () => {
            await client.request("jira.comment", { key: ticket, text: text.trim() });
            setText("");
          })
        }
      >
        {send.busy ? "Sending…" : "Comment in Jira"}
      </Button>
      {children}
      </div>
    </div>
  );
}
