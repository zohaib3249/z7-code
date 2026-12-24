import { useEffect } from "react";
import type { DecisionRow, ReviewRow } from "../../../shared/protocol.ts";
import { needText } from "../logic/automations.ts";
import { nextAfter, placeText, titleFor, waited } from "../logic/inbox.ts";
import type { ChatDraft } from "../logic/newChat.ts";
import { chatHref, HREF, newChatHref, watchedHref } from "../logic/route.ts";
import { dayText } from "../logic/day.ts";
import { recentProject } from "../logic/sidebar.ts";
import { visible } from "../logic/tools.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Button, ErrorText, Link, Pill } from "../ui/bits.tsx";
import { goTo, useAnswer, useNow, useShell } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";
import { DecisionView } from "../ui/inbox/DecisionView.tsx";

const inboxHref = (id: string | null) => (id === null ? HREF.inbox : `${HREF.inbox}/${encodeURIComponent(id)}`);

/** Everything that waits for the user, and below it what goes on without them. */
export function Inbox({ client, rest, draftOf }: { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft }) {
  const list = useAnswer(client, "decision.list", {}, ["decisions"]);
  // Asked for on GitHub, and not read by anybody: they are looked at under Automations.
  const reviews = useAnswer(client, "automations.needs", {}, ["decisions", "automations", "jira"]).data?.reviews ?? [];
  const now = useNow();
  const open = list.data?.open ?? [];
  const all = open.length + reviews.length;
  const picked = rest[0] ?? null;
  /** A wide screen shows the first one until another is picked. */
  const shown = picked ?? open[0]?.id ?? null;
  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="Needs you" className={`${picked ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-line md:w-[300px] md:border-r xl:w-[340px]`}>
        <header className="flex min-h-12 shrink-0 items-center gap-3 px-5">
          <h1 className="flex-1 text-lg font-medium">Inbox</h1>
          {all > 0 && <Pill tone="ask">{needText(all)}</Pill>}
        </header>
        <div className="flex min-h-40 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3.5">
          {open.map((d) => (
            <Row key={d.id} d={d} on={d.id === shown} now={now} />
          ))}
          {list.data && reviews.map((r) => <Line key={r.key} href={watchedHref(r.key)} on={false} title={`Review ${r.title}`} about={`${r.ref.name} ${r.ref.number}, by ${r.author}`} when={waited(r.updatedAt, now)} />)}
          {list.data === null && !list.error && <p className="px-3 text-quiet">Loading…</p>}
          {list.error && (
            <div className="flex flex-col items-start gap-2 px-3">
              <ErrorText>{list.error}</ErrorText>
              <Button onClick={list.refresh}>Try again</Button>
            </div>
          )}
          {list.data && all === 0 && (
            <div className="my-auto md:hidden">
              <Empty client={client} />
            </div>
          )}
        </div>
        <Today client={client} />
      </section>
      <section aria-label="Decision" className={`${picked ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col overflow-y-auto`}>
        <Link href={HREF.inbox} className="inline-flex min-h-8 items-center gap-1.5 self-start px-4 pt-3 text-sm text-quiet hover:text-ink md:hidden">
          <Icon name="right" size={14} className="rotate-180" />
          Inbox
        </Link>
        {shown !== null ? <Detail key={shown} client={client} id={shown} open={open} draftOf={draftOf} /> : reviews.length > 0 ? <ToReview reviews={reviews} /> : list.data && <Empty client={client} />}
      </section>
    </div>
  );
}

function Row({ d, on, now }: { d: DecisionRow; on: boolean; now: number }) {
  const title = titleFor(d, now);
  return <Line href={inboxHref(d.id)} on={on} title={title} about={placeText(d)} when={d.kind === "ticket" && d.details.due !== null ? (title.startsWith("Overdue") ? "Late" : "Today") : waited(d.createdAt, now)} />;
}

function Line({ href, on, title, about, when }: { href: string; on: boolean; title: string; about: string; when: string }) {
  return (
    <Link href={href} aria-current={on ? "true" : undefined} className={`flex shrink-0 gap-3 rounded-md px-3 py-2 ${on ? "md:bg-picked" : "hover:bg-hover"}`}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{visible(title)}</span>
        <span className="truncate text-xs text-quiet">{about}</span>
      </span>
      <span className="pt-0.5 text-xs whitespace-nowrap text-quiet">{when}</span>
    </Link>
  );
}

function ToReview({ reviews: [first] }: { reviews: readonly ReviewRow[] }) {
  return (
    <Blank title="You were asked for a review">
      <p className="text-quiet">Nobody has read “{first!.title}” by {first!.author} yet. The Reviewer can read it first and explain it to you.</p>
      <Button look="main" onClick={() => goTo(watchedHref(first!.key))}>
        Look at it
      </Button>
    </Blank>
  );
}

function Detail({ client, id, open, draftOf }: { client: WsClient; id: string; open: readonly DecisionRow[]; draftOf: (about: string) => ChatDraft }) {
  const { data: d, error, refresh } = useAnswer(client, "decision.get", { id }, ["decisions"]);
  const next = nextAfter(open, id);
  if (!d) {
    return (
      <Blank title={error ? "This can’t be shown" : "Loading…"}>
        <ErrorText>{error}</ErrorText>
        {error && (
          <div className="flex gap-2">
            <Button onClick={refresh}>Try again</Button>
            <Button onClick={() => goTo(HREF.inbox)}>Go to the Inbox</Button>
          </div>
        )}
      </Blank>
    );
  }
  if (d.status === "answered" || d.status === "gone") {
    return (
      <Blank title={visible(d.title)}>
        <p className="text-quiet">{d.status === "gone" ? (d.goneReason ?? "This is no longer needed.") : `This was answered ${dayText(d.answeredAt ?? d.createdAt)}, here or in the chat.`}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {next && (
            <Button look="main" onClick={() => goTo(inboxHref(next), { replace: true })}>
              Show the next one
            </Button>
          )}
          {d.threadId && <Button onClick={() => goTo(chatHref(d.threadId!))}>Open the chat</Button>}
        </div>
      </Blank>
    );
  }
  return <DecisionView client={client} d={d} draftOf={draftOf} onDone={() => goTo(inboxHref(next), { replace: true })} />;
}

/** What agents do now and did since midnight. */
function Today({ client }: { client: WsClient }) {
  const shell = useShell(client).data;
  const { data, refresh } = useAnswer(client, "automations.today", {}, ["automations", "decisions"]);
  const working = shell?.threads.map((t) => `${t.id}${t.runState}`).join() ?? "";
  useEffect(() => refresh(), [working, refresh]);
  if (!data || data.now.length + data.done.length === 0) return null;
  return (
    <div className="flex max-h-[45%] shrink-0 flex-col gap-2.5 overflow-y-auto border-t border-line px-5 py-3">
      {data.now.length > 0 && (
        <>
          <h2 className="text-sm font-medium">Agents are handling</h2>
          <ul className="flex flex-col gap-2">
            {data.now.map((n) => {
              const both = (
                <>
                  <span className="text-sm [overflow-wrap:anywhere]">{n.title}</span>
                  <span className="flex items-baseline gap-2 text-xs text-quiet">
                    <span aria-hidden className="size-1.5 shrink-0 -translate-y-px rounded-full bg-good" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{n.said}</span>
                  </span>
                </>
              );
              return (
                <li key={n.id}>
                  {n.href ? (
                    <Link href={n.href} className="flex flex-col hover:underline">
                      {both}
                    </Link>
                  ) : (
                    <div className="flex flex-col">{both}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {data.done.length > 0 && (
        <details>
          <summary className="text-sm text-quiet hover:text-ink">
            {data.done.length} done today
          </summary>
          <ul className="flex flex-col gap-1.5 pt-2 pl-4 text-sm">
            {data.done.map((x) => (
              <li key={x.id} className="[overflow-wrap:anywhere]">
                {x.href?.startsWith("/") ? (
                  <Link href={x.href} className="hover:underline">
                    {x.said}
                  </Link>
                ) : x.href ? (
                  <a href={x.href} target="_blank" rel="noopener noreferrer" className="hover:underline">
                    {x.said}
                  </a>
                ) : (
                  x.said
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Empty({ client }: { client: WsClient }) {
  const shell = useShell(client).data;
  const today = useAnswer(client, "automations.today", {}, ["automations", "decisions"]).data;
  const n = today?.now.length ?? 0;
  const recent = shell ? recentProject(shell) : null;
  return (
    <div className="m-auto flex flex-col items-center gap-2 px-6 py-[60px] text-center">
      <h2 className="text-lg font-medium">Nothing needs you</h2>
      <p className="max-w-sm text-quiet">{n === 0 ? "Questions, plans and drafts of your agents come here." : `${n === 1 ? "One agent is" : `${n} agents are`} still working. You will see it here if ${n === 1 ? "it gets" : "one gets"} stuck.`}</p>
      <Button look="main" className="mt-2.5" onClick={() => goTo(recent ? newChatHref(recent) : HREF.home)}>
        New chat
      </Button>
    </div>
  );
}
