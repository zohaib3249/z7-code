import { useEffect, useRef, useState } from "react";
import type { FeedMark, FeedRow } from "../../../shared/protocol.ts";
import { dayText } from "../logic/day.ts";
import { allRows, needCount } from "../logic/automations.ts";
import { afterRow, countOf, drawn, FIRST_SHOWS, groupsOf, inboxHref, isTree, placeIn, readInbox, type Show, SHOW_NAME, SHOWS } from "../logic/feed.ts";
import { waited } from "../logic/inbox.ts";
import type { ChatDraft } from "../logic/newChat.ts";
import { toReview } from "../logic/reviews.ts";
import { chatHref, HREF, newChatHref } from "../logic/route.ts";
import { age, recentProject } from "../logic/sidebar.ts";
import { visible } from "../logic/tools.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Blank, Button, ErrorText, IconButton, Link, Menu } from "../ui/bits.tsx";
import { goTo, useAction, useAnswer, useConnection, useNow, useQuery, useShell } from "../ui/hooks.ts";
import { Icon, type IconName } from "../ui/icons.tsx";
import { PullCard, Room } from "../ui/automations/PullCard.tsx";
import { DecisionView } from "../ui/inbox/DecisionView.tsx";
import { OpenList } from "../ui/inbox/Open.tsx";
import { Subject } from "../ui/inbox/Subject.tsx";
import { TicketCard } from "../ui/jira/TicketCard.tsx";

const FROM: Record<FeedRow["from"], { icon: IconName; name: string }> = { github: { icon: "branch", name: "GitHub" }, jira: { icon: "ticket", name: "Jira" }, agent: { icon: "spark", name: "Your agents" } };
const NOTHING: Record<Show, [string, string]> = {
  all: ["Nothing here", "What people write to you on GitHub and in Jira comes here, and what your agents ask you."],
  needs: ["Nothing needs you", "Questions, plans and drafts of your agents come here, and reviews somebody asked you for."],
  named: ["Nobody named you", "When somebody writes your name in a ticket, an issue or a pull request, it comes here."],
  pulls: ["Pick a pull request", "You see what was said there, how its checks are, and you can let the Reviewer read it for you."],
  tickets: ["Pick a ticket", "You see what is asked and what was said, and you can start a chat that works on it."],
  archived: ["Nothing is archived", "What you archive waits here. It goes back to the list by itself when something new happens."],
};

/** Rows of a group, with each press. */
const STEP = 50;

/** The four first, then the one from the menu. */
const place = (s: Show) => (FIRST_SHOWS.includes(s) ? FIRST_SHOWS.indexOf(s) : FIRST_SHOWS.length);

/** Everything about the user, newest first, and what waits for them on top. */
export function Inbox({ client, rest, draftOf }: { client: WsClient; rest: string[]; draftOf: (about: string) => ChatDraft }) {
  const feed = useAnswer(client, "inbox.feed", {}, ["inbox", "decisions", "automations", "jira"]);
  const tree = useAnswer(client, "automations.connected", {}, ["automations", "decisions", "jira", "tickets", "repos"]);
  const query = useQuery();
  const now = useNow();
  const connected = useConnection(client) === "open";
  const act = useAction({ again: true });
  const look = useAction({ again: true });
  const [undo, setUndo] = useState<string[] | null>(null);
  const [older, setOlder] = useState(false);
  /** How many rows are drawn, by list and group. */
  const [most, setMost] = useState<Readonly<Record<string, number>>>({});
  const rows = feed.data?.rows ?? [];
  const { show, picked } = readInbox(rest, query, (key) => rows.some((r) => r.key === key));
  const inTree = isTree(show);
  const groups = groupsOf(rows, show, now);
  /** A wide screen shows what waits longest until another is picked. */
  const first = picked === null && show !== "archived" && !inTree ? (groups.flatMap((g) => g.rows).find((r) => r.needs) ?? null) : null;
  const shown = picked ?? (first && placeIn(first));
  const row = rows.find((r) => r.decisionId === shown || r.key === shown) ?? null;

  const mark = (keys: string[], how: FeedMark) => act.run(() => client.request("inbox.mark", { keys, how }));
  const archive = (keys: string[]) => {
    void mark(keys, "archive");
    setUndo(keys);
    if (row && keys.includes(row.key) && picked !== null) {
      const next = keys.length === 1 ? afterRow(groups, row.key) : null;
      goTo(inboxHref(next && placeIn(next), show), { replace: true });
    }
  };
  useEffect(() => {
    if (undo === null) return;
    const timer = setTimeout(() => setUndo(null), 10_000);
    return () => clearTimeout(timer);
  }, [undo]);

  // Looked at = opened by the user. Once for each news, so "Mark as unread" holds.
  const seen = useRef<string | null>(null);
  const news = picked !== null && row?.unread ? `${row.key} ${row.at}` : null;
  useEffect(() => {
    if (news === null || seen.current === news || !connected) return;
    seen.current = news;
    void client.request("inbox.mark", { keys: [news.slice(0, news.lastIndexOf(" "))], how: "seen" }).catch(() => {});
  }, [news, connected, client]);

  const open = tree.data ? allRows(tree.data) : [];
  const waits: Partial<Record<Show, number>> = { needs: countOf(rows, "needs"), named: countOf(rows, "named"), pulls: needCount(open.filter((r) => r.kind === "pull")), tickets: needCount(open.filter((r) => r.kind === "ticket")) };
  const close = () => goTo(inboxHref(null, show));
  const nextPull = tree.data ? (toReview(open, tree.data.opened).find((r) => r.key !== shown) ?? null) : null;
  const unread = rows.filter((r) => r.unread && !r.archived).map((r) => r.key);
  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="Inbox" className={`${picked ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-line md:w-[340px] md:border-r xl:w-[400px]`}>
        <header className="flex min-h-12 shrink-0 items-center gap-1 pr-2.5 pl-5">
          <h1 className="flex-1 text-lg font-medium">Inbox</h1>
          {unread.length > 0 && (
            <Button look="quiet" disabled={!connected} onClick={() => void mark(unread, "seen")}>
              Mark all as read
            </Button>
          )}
          <IconButton icon="refresh" label={feed.data?.reading || look.phase !== "ready" ? "Looking…" : feed.data?.readAt ? `Look now. Looked ${age(feed.data.readAt, now)}` : "Look now"} disabled={feed.data?.reading || look.phase !== "ready" || !connected} onClick={() => void look.run(() => client.request("automations.refresh", {}))} />
          <Menu label="More of the Inbox" items={SHOWS.filter((s) => !FIRST_SHOWS.includes(s)).map((s) => ({ text: waits[s] ? `${SHOW_NAME[s]} ${waits[s]}` : SHOW_NAME[s], onPick: () => goTo(inboxHref(null, s)) }))} />
        </header>
        <nav aria-label="What to show" className="tabs mx-5">
          {SHOWS.filter((s) => s === show || FIRST_SHOWS.includes(s)).sort((a, b) => place(a) - place(b)).map((s) => {
            const n = waits[s] ?? 0;
            return (
              <Link key={s} href={inboxHref(null, s)} aria-current={s === show ? "page" : undefined}>
                {SHOW_NAME[s]}
                {n > 0 && <span className={`text-xs tabular-nums ${s === "named" ? "text-quiet" : "text-ask"}`}>{n}</span>}
              </Link>
            );
          })}
        </nav>
        <div className="flex min-h-40 flex-1 flex-col overflow-y-auto px-2 pb-3.5">
          <ErrorText>{act.error ?? look.error}</ErrorText>
          {isTree(show) && <OpenList client={client} tree={tree} part={show} picked={picked} connected={connected} />}
          {groups.map((g) => {
            const folds = g.id === "older" && show === "all" && groups.length > 1;
            const keys = g.rows.map((r) => r.key);
            const at = `${show} ${g.id}`;
            const lines = drawn(g.rows, most[at] ?? STEP, row?.key ?? null);
            return (
              <section key={g.id} aria-label={g.name} className="flex flex-col">
                <div className="group/head sticky top-0 z-[1] flex min-h-9 items-center gap-2 bg-page px-3 pt-2 text-xs font-medium text-quiet">
                  {folds ? (
                    <button type="button" aria-expanded={older} onClick={() => setOlder(!older)} className="flex min-h-7 items-center gap-1.5 hover:text-ink">
                      <Icon name="right" size={11} className={`transition-transform ${older ? "rotate-90" : ""}`} />
                      {g.name}
                      <span className="font-normal tabular-nums">{g.rows.length}</span>
                    </button>
                  ) : (
                    <h2 className={g.id === "needs" ? "text-ask" : ""}>{g.name}</h2>
                  )}
                  {show !== "archived" && g.id !== "needs" && (
                    <button type="button" disabled={!connected} onClick={() => archive(keys)} className={`ml-auto min-h-7 font-normal hover:text-ink hover:underline ${folds ? "" : "opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"}`}>
                      Archive all
                    </button>
                  )}
                </div>
                {(!folds || older) && (
                  <ul className="flex flex-col gap-0.5">
                    {lines.map((r) => (
                      <Line key={r.key} r={r} on={r === row} href={inboxHref(placeIn(r), show)} now={now} connected={connected} archive={() => archive([r.key])} back={() => void mark([r.key], "back")} />
                    ))}
                  </ul>
                )}
                {(!folds || older) && lines.length < g.rows.length && (
                  <Button look="quiet" className="self-start" onClick={() => setMost({ ...most, [at]: lines.length + STEP })}>
                    Show more ({g.rows.length - lines.length} left)
                  </Button>
                )}
              </section>
            );
          })}
          {!inTree && feed.data === null && !feed.error && <p className="px-3 pt-3 text-quiet">Loading…</p>}
          {!inTree && feed.error && (
            <div className="flex flex-col items-start gap-2 px-3 pt-3">
              <ErrorText>{feed.error}</ErrorText>
              <Button onClick={feed.refresh}>Try again</Button>
            </div>
          )}
          {!inTree && feed.data && groups.length === 0 && (
            <div className={`m-auto flex flex-col gap-1 px-6 text-center ${show === "all" ? "md:hidden" : ""}`}>
              <h2 className="font-medium">{NOTHING[show][0]}</h2>
              <p className="text-sm text-balance text-quiet">{NOTHING[show][1]}</p>
            </div>
          )}
        </div>
        {undo && (
          <div role="status" className="flex shrink-0 items-center gap-3 border-t border-line px-5 py-2 text-sm">
            <span className="flex-1">{undo.length === 1 ? "Archived until something new happens." : `${undo.length} archived until something new happens.`}</span>
            <Button
              look="quiet"
              disabled={!connected}
              onClick={() => {
                void mark(undo, "back");
                setUndo(null);
              }}
            >
              Undo
            </Button>
          </div>
        )}
        <Today client={client} />
      </section>
      <section aria-label="Opened" className={`${picked ? "flex" : "hidden md:flex"} min-w-0 flex-1 flex-col overflow-y-auto`}>
        {shown !== null && (
          <div className="flex min-h-12 shrink-0 items-center gap-1 px-2.5 md:justify-end">
            <Link href={inboxHref(null, show)} className="mr-auto inline-flex min-h-8 items-center gap-1.5 px-1.5 text-sm text-quiet hover:text-ink md:hidden">
              <Icon name="right" size={14} className="rotate-180" />
              Inbox
            </Link>
            {row && (
              <>
                {picked !== null && !row.unread && (
                  <Button look="quiet" disabled={!connected} onClick={() => void mark([row.key], "unseen")}>
                    Mark as unread
                  </Button>
                )}
                {row.archived ? (
                  <Button look="quiet" disabled={!connected} onClick={() => void mark([row.key], "back")}>
                    <Icon name="back" size={14} />
                    Put it back
                  </Button>
                ) : (
                  <Button look="quiet" disabled={!connected} title="It comes back by itself when something new happens" onClick={() => archive([row.key])}>
                    <Icon name="archive" size={14} />
                    Archive
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        {shown === null ? (
          inTree ? (
            <Blank title={NOTHING[show][0]}>
              <p className="max-w-sm text-balance text-quiet">{NOTHING[show][1]}</p>
            </Blank>
          ) : (
            feed.data && <Empty client={client} rows={rows} />
          )
        ) : shown.startsWith("ticket:") ? (
          <Room key={shown} alone>
            <TicketCard client={client} id={shown.slice("ticket:".length)} connected={connected} close={close} />
          </Room>
        ) : shown.startsWith("pull:") && (row === null || row.watched) ? (
          <PullCard key={shown} client={client} id={shown} alone connected={connected} close={close} next={nextPull} draftOf={draftOf} />
        ) : row && row.decisionId === null ? (
          <div key={row.key} className="mx-auto w-full max-w-[760px] px-4 pb-10 md:px-6">
            <Subject client={client} r={row} />
          </div>
        ) : /^[a-z]+:/.test(shown) ? (
          feed.data && (
            <Blank title="This is not in the Inbox any more">
              <Button onClick={close}>Go to the Inbox</Button>
            </Blank>
          )
        ) : (
          <Detail key={shown} client={client} id={shown} next={groups.flatMap((g) => g.rows).find((r) => r.needs && r.decisionId !== shown) ?? null} draftOf={draftOf} />
        )}
      </section>
    </div>
  );
}

function Line({ r, on, href, now, connected, archive, back }: { r: FeedRow; on: boolean; href: string; now: number; connected: boolean; archive: () => void; back: () => void }) {
  const from = FROM[r.from];
  return (
    <li className="group relative">
      <Link href={href} aria-current={on ? "true" : undefined} className={`flex gap-2.5 rounded-md py-2 pr-3 pl-3 ${on ? "md:bg-picked" : "hover:bg-hover"}`}>
        <span className="relative mt-0.5 shrink-0 text-quiet" title={from.name}>
          <Icon name={from.icon} size={15} />
          {r.unread && <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-accent ring-2 ring-page" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline gap-2 text-xs text-quiet">
            <span className="min-w-0 flex-1 truncate">{r.place}</span>
            <span className="shrink-0 group-focus-within:invisible group-hover:invisible pointer-coarse:visible! pointer-coarse:pr-9">{waited(r.at, now)}</span>
          </span>
          <span className={`line-clamp-2 [overflow-wrap:anywhere] ${r.unread ? "font-medium" : r.needs ? "" : "text-ink/80"}`}>
            {r.unread && <span className="sr-only">Unread: </span>}
            {visible(r.title)}
          </span>
          {r.text !== "" && (
            <span className="truncate text-sm text-quiet">
              {r.named && (
                <span title="Somebody names you here" className="mr-1 font-medium text-accent">
                  @
                </span>
              )}
              {r.who && <span className={r.unread ? "text-ink" : ""}>{r.who}: </span>}
              {visible(r.text)}
            </span>
          )}
        </span>
      </Link>
      <button type="button" disabled={!connected} aria-label={r.archived ? "Put it back" : "Archive"} title={r.archived ? "Put it back in the list" : "Archive. It comes back when something new happens"} onClick={r.archived ? back : archive} className="absolute top-1 right-1.5 flex size-7 items-center justify-center rounded-md bg-hover text-quiet opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-ink pointer-coarse:size-9 pointer-coarse:bg-transparent pointer-coarse:opacity-100">
        <Icon name={r.archived ? "back" : "archive"} size={14} />
      </button>
    </li>
  );
}

function Detail({ client, id, next: after, draftOf }: { client: WsClient; id: string; /** Another one that waits. */ next: FeedRow | null; draftOf: (about: string) => ChatDraft }) {
  const { data: d, error, refresh } = useAnswer(client, "decision.get", { id }, ["decisions"]);
  const next = after && placeIn(after);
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

function Empty({ client, rows }: { client: WsClient; rows: readonly FeedRow[] }) {
  const shell = useShell(client).data;
  const today = useAnswer(client, "automations.today", {}, ["automations", "decisions"]).data;
  const n = today?.now.length ?? 0;
  const news = rows.filter((r) => r.unread && !r.archived).length;
  const recent = shell ? recentProject(shell) : null;
  return (
    <div className="m-auto flex flex-col items-center gap-2 px-6 py-[60px] text-center">
      <h2 className="text-lg font-medium">Nothing needs you</h2>
      <p className="max-w-sm text-balance text-quiet">
        {news > 0 ? `${news === 1 ? "One thing is" : `${news} things are`} new. Pick one on the left to read it.` : n === 0 ? "What people write to you on GitHub and in Jira comes here, and what your agents ask you." : `${n === 1 ? "One agent is" : `${n} agents are`} still working. You will see it here if ${n === 1 ? "it gets" : "one gets"} stuck.`}
      </p>
      {news === 0 && (
        <Button look="main" className="mt-2.5" onClick={() => goTo(recent ? newChatHref(recent) : HREF.home)}>
          New chat
        </Button>
      )}
    </div>
  );
}
