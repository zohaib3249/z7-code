import { useEffect, useState, type ReactNode } from "react";
import type { DecisionRow, PullAbout, WatchedRow, WatchedView } from "../../../../shared/protocol.ts";
import { pathText } from "../../logic/automations.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { many } from "../../logic/pull.ts";
import { CHECKS, placeWords, readSpot } from "../../logic/reviews.ts";
import { chatHref, watchedHref } from "../../logic/route.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton, Link, Pill } from "../bits.tsx";
import { goTo, useAction, useAnswer, useOnce, useQuery } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import { Outside, Part, type Of } from "../inbox/parts.tsx";
import { InPage, PullPage } from "../reviews/PullFiles.tsx";
import { ChangesPane, useAsk } from "../reviews/ChangesPane.tsx";
import { Place } from "../reviews/FileChanges.tsx";
import { DraftCard } from "../reviews/LineCards.tsx";
import { Head, PullTabs, Said } from "../reviews/parts.tsx";
import { usePull } from "../reviews/pullLook.ts";
import { ReviewView } from "../reviews/ReviewView.tsx";
import { type Choice, notSent, SendBar, SendDialog } from "../reviews/SendDialog.tsx";
import { BUTTON, CARD, DraftReply, Empty, PILL, Story, Waits } from "./parts.tsx";

interface Props {
  client: WsClient;
  id: string;
  connected: boolean;
  close: () => void;
  /** It stands above everything on the page. */
  alone: boolean;
  /** Another one that waits for the user's review. */
  next: WatchedRow | null;
  draftOf: (about: string) => ChatDraft;
}

/** One pull request: what happened, what waits for the user, and its review. A review that is ready takes the whole page. */
export function PullCard(props: Props) {
  const { client, id, close, connected } = props;
  const inCode = readSpot(useQuery()) !== null;
  const { data, error, refresh } = useAnswer(client, "automations.watched", { key: id }, ["automations", "decisions"]);
  const view = data?.view ?? null;
  // Once it is answered nothing names the review any more, and what was done still has to be said.
  const [last, setLast] = useState<string | null>(null);
  const ready = view?.review?.decisionId ?? null;
  useEffect(() => {
    if (ready !== null) setLast(ready);
  }, [ready]);
  const state = view?.review?.state;
  const shown = ready ?? (state === "waiting" || state === "reading" || state === "failed" ? null : last);
  const decision = useAnswer(client, "decision.get", { id: shown ?? "none" }, ["decisions"]);
  const d = shown !== null && decision.data?.id === shown && decision.data.kind === "review" ? decision.data : null;

  if (!data || (ready !== null && d === null)) {
    return (
      <Room alone={props.alone}>
        <Empty error={error ?? (ready === null ? null : decision.error)} again={data ? decision.refresh : refresh} close={close} />
      </Room>
    );
  }
  if (d !== null && d.status !== "answered" && d.status !== "gone") {
    return (
      <ReviewView
        key={d.id}
        client={client}
        d={d}
        draftOf={props.draftOf}
        onDone={() => goTo(watchedHref(id), { replace: true })}
        above={
          <>
            <div className="-mb-3 flex items-center gap-2 text-sm text-quiet">
              <span className="min-w-0 flex-1 truncate">{pathText(view!.row)}</span>
              <IconButton icon="close" label="Close the review" className="-mr-2" onClick={close} />
            </div>
            {view!.decisionId !== null && <Waits key={view!.decisionId} client={client} id={view!.decisionId} connected={connected} events={view!.events} />}
          </>
        }
        below={
          view!.events.length > 0 && (
            <Part title="What happened">
              <Story events={view!.events} />
              <Doing client={client} id={id} connected={connected} view={view!} />
            </Part>
          )
        }
      />
    );
  }
  return (
    <Room alone={props.alone} wide={inCode}>
      <Card {...props} view={view} d={d} />
    </Room>
  );
}

export const Room = ({ alone, wide = false, children }: { alone: boolean; /** For code. */ wide?: boolean; children: ReactNode }) => (alone ? <div className={`mx-auto w-full ${wide ? "max-w-[1240px]" : "max-w-[860px]"} px-4 pt-5 md:px-8 md:pt-10`}>{children}</div> : children);

function Card({ client, id, connected, close, next, view, d, draftOf }: Omit<Props, "alone"> & { /** Null = nobody asked, and the app does not follow it. */ view: WatchedView | null; /** The review that was answered just now. */ d: Of<"review"> | null }) {
  const review = view?.review ?? null;
  const row = view?.row ?? null;
  const spot = readSpot(useQuery());
  const about = useAnswer(client, "reviews.about", { key: id }, ["pulls"]);
  const look = usePull(client, id, null, spot !== null);
  const a = about.data;
  // Others wait for the user, or a link was opened: then it is about the review.
  const wanted = review !== null || view === null;
  const state = review?.state ?? null;
  const read = useOnce();
  const start = () => read.run((commandId) => client.request("reviews.start", { pull: id, commandId }));
  const answer = useAnswerTo(client, id, look);
  const ask = useAsk(client, draftOf, { ref: a?.ref ?? NOWHERE, title: a?.title ?? "", author: a?.author ?? "", url: a?.url ?? null, branch: a && !a.fork && a.state === "open" ? a.branch : null });
  const { drafts } = look;
  const { title, author, url } = a ?? review ?? { title: row?.title ?? "", author: null, url: row?.url ?? null };
  const number = a?.ref.number ?? review?.ref.number ?? row?.number;
  return (
    <section aria-label="Selected" className={CARD}>
      <div className="flex items-center gap-2 text-sm text-quiet">
        <span className="min-w-0 flex-1 truncate">{row ? pathText(row) : "GitHub"}</span>
        {!wanted && row && row.state.text !== (a?.checks && CHECKS[a.checks].words) && <Pill tone={PILL[row.state.tone]}>{row.state.text}</Pill>}
        <IconButton icon="close" label="Close" className="-my-2 -mr-2" onClick={close} />
      </div>
      {author !== null && number !== undefined ? (
        <Head title={title} author={author} repo={a?.ref.name ?? review?.ref.name ?? row?.repo?.name ?? ""} number={Number(number)} url={url} branch={undefined} about={a} own={a?.own ?? false} />
      ) : (
        <>
          <h2 className="text-xl leading-tight font-medium [overflow-wrap:anywhere]">{visible(title)}</h2>
          {about.error ? <ErrorText>{about.error}</ErrorText> : <p className="text-quiet">Loading…</p>}
          <Outside url={url}>Open on GitHub</Outside>
        </>
      )}
      <PullTabs first={wanted ? "Review" : "What happened"} look={look} spot={spot} />
      {spot !== null ? (
        <PullPage title={`Pull request ${number ?? ""}`} about={visible(title)}>
          <InPage>
          {a ? (
            <ChangesPane look={look} spot={spot} about={a} state={state === "ready" ? "waiting" : state} review={null} onRead={start} reading={read.busy || !connected} readError={read.error} onAsk={ask} toFix={drafts.map((x) => ({ id: x.id, mine: true, where: `${x.path}, ${placeWords(x.place ?? x.was)}`, text: x.text }))} onFixing={(threadId) => goTo(chatHref(threadId))} />
          ) : (
            about.error && <ErrorText>{about.error}</ErrorText>
          )}
          {a?.state === "open" && (
            <div className="sticky bottom-0 z-10 -mx-4 -mb-4 rounded-b-lg border-t border-line bg-card px-4 py-3">
              <SendBar look={look} author={a.author} words={answer.sent ?? notSent(drafts.length)} good={answer.sent !== null} off={!connected || !look.shown} onOpen={answer.open} />
            </div>
          )}
          </InPage>
        </PullPage>
      ) : (
        <>
          {d?.status === "answered" && <Done client={client} id={id} d={d} next={next} />}
          {answer.sent && (
            <Box tone="good">
              <p role="status">{answer.sent}</p>
            </Box>
          )}
          {drafts.length > 0 && (
            <Part title="Your comments that were not sent">
              {drafts.map((x) => (
                <div key={x.id} className="flex flex-col gap-1.5">
                  <Place path={x.path} place={x.place ?? x.was} />
                  <DraftCard look={look} draft={x} closed={a !== null && a.state !== "open"} />
                </div>
              ))}
              {a?.state === "open" && (
                <div>
                  <Button disabled={!connected} onClick={answer.open}>
                    Send your answer
                  </Button>
                </div>
              )}
            </Part>
          )}
          {wanted && <Unread client={client} id={id} connected={connected} view={view} about={about} read={{ busy: read.busy, error: read.error, start }} answered={d?.status === "answered"} note={d?.status === "gone" ? d.goneReason : null} />}
          {view && (
            <>
              {view.decisionId !== null && <Waits key={view.decisionId} client={client} id={view.decisionId} connected={connected} events={view.events} />}
              {(view.events.length > 0 || !wanted) && (
                <Part title="What happened">
                  {view.events.length === 0 && <p className="text-quiet">Nothing happened here since the app began to look.</p>}
                  <Story events={view.events} />
                </Part>
              )}
              <Doing client={client} id={id} connected={connected} view={view} read={!wanted} />
            </>
          )}
        </>
      )}
      {a && answer.dialog(a.author, a.own)}
    </section>
  );
}
const NOWHERE = { host: "", owner: "", name: "", number: 0 };

/** The user's own answer to a pull request that no review waits for. */
export function useAnswerTo(client: WsClient, key: string, look: ReturnType<typeof usePull>) {
  const [asking, setAsking] = useState(false);
  const [text, setText, forgetText] = useKept(`review:${key}:text`, "");
  const [without, setWithout] = useState<string[]>([]);
  const [sent, setSent] = useState<string | null>(null);
  const send = useOnce();
  const { drafts, shown } = look;
  const go = (choice: Choice) =>
    send.run(async (commandId) => {
      const draftIds = drafts.filter((x) => x.place !== null && !without.includes(x.id)).map((x) => x.id);
      await client.request("reviews.send", { key, headSha: shown!.headSha, choice, text, draftIds, commandId });
      setText("");
      forgetText();
      setAsking(false);
      setSent(`${{ approve: "You approved it", changes: "You asked for changes", comment: "Sent" }[choice]}${draftIds.length > 0 ? `, with ${many(draftIds.length, "comment")}` : ""}. It is on GitHub now.`);
      look.readRemarks();
    });
  // Something else is sent then, so it is another click.
  const change =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      send.fresh();
      set(v);
    };
  return {
    sent,
    open: () => {
      setSent(null);
      setAsking(true);
    },
    dialog: (author: string, own: boolean) =>
      asking && <SendDialog look={look} author={author} own={own} all={drafts.map((x) => ({ id: x.id, path: x.path, place: x.place, text: x.text, by: "You" }))} without={without} setWithout={change(setWithout)} text={text} setText={change(setText)} busy={send.busy} error={send.error} onSend={go} onClose={() => setAsking(false)} />,
  };
}

/** The quiet buttons below what happened. */
function Doing({ client, id, connected, view, read = false }: Pick<Props, "client" | "id" | "connected"> & { view: WatchedView; /** Nobody asked for a review; the user can have one all the same. */ read?: boolean }) {
  const start = useOnce();
  return (
    <div className="flex flex-wrap items-center gap-2 empty:hidden">
      <DraftReply client={client} id={id} view={view} connected={connected} />
      {view.threadId !== null && (
        <Link href={chatHref(view.threadId)} className={BUTTON}>
          Open the chat
        </Link>
      )}
      {read && (
        <Button disabled={start.busy || !connected} onClick={() => start.run((commandId) => client.request("reviews.start", { pull: id, commandId }))}>
          {start.busy ? "Starting…" : "Explain and review it"}
        </Button>
      )}
      <ErrorText>{start.error}</ErrorText>
    </div>
  );
}

const Box = ({ tone, children }: { tone: "good" | "bad" | "quiet"; children: ReactNode }) => <div className={`flex flex-col gap-1 rounded-lg border p-3.5 ${{ good: "border-good", bad: "border-bad", quiet: "border-line" }[tone]}`}>{children}</div>;

/** What the answer did, and where to go on. */
function Done({ client, id, d, next }: { client: WsClient; id: string; d: Extract<DecisionRow, { kind: "review" }>; next: WatchedRow | null }) {
  const again = useOnce();
  const { author, branch } = d.details;
  const { choice = "skip", withFix = false, commentIds = [], draftIds = [] } = d.answer ?? {};
  const n = withFix ? 0 : commentIds.length + draftIds.length;
  const words = n > 0 ? ` with ${many(n, "comment")}` : "";
  const heading = choice === "skip" ? "Put away" : choice === "changes" ? "You asked for changes" : choice === "comment" ? "You commented" : withFix ? "Changes sent and approved" : "You approved it";
  const said =
    choice === "skip"
      ? "Nothing was sent to GitHub. It stays in the list as long as somebody waits for you."
      : choice === "changes"
        ? `${author} sees it on GitHub now${words}. When something new is pushed, it waits for your review again.`
        : choice === "comment"
          ? `${d.details.own ? "It" : `${author} sees it. It`} is on GitHub now${words}.`
          : withFix
          ? `The changes are on ${author}’s branch${branch ? ` ${branch}` : ""} now, and the pull request is approved in your name.`
          : `${author} sees your approval on GitHub now${words}.`;
  return (
    <Box tone={choice === "skip" ? "quiet" : "good"}>
      <p role="status" className={`font-medium ${choice === "skip" ? "" : "text-good"}`}>
        {heading}
      </p>
      <p className="[overflow-wrap:anywhere]">{said}</p>
      <div className="flex flex-wrap items-center gap-2 pt-2">
        {next && (
          <Button look="main" onClick={() => goTo(watchedHref(next.key))}>
            Show the next one
          </Button>
        )}
        <Button disabled={again.busy} onClick={() => again.run((commandId) => client.request("reviews.start", { pull: id, commandId }))}>
          Read it again
        </Button>
      </div>
      <p className="text-sm text-quiet [overflow-wrap:anywhere]">{next ? `Next: ${visible(next.title)}` : "Nobody else waits for you."}</p>
      <ErrorText>{again.error}</ErrorText>
    </Box>
  );
}

/** What the author says about it, and the click that lets it be read. */
function Unread({ client, id, connected, view, about, read, answered, note }: { client: WsClient; id: string; connected: boolean; view: WatchedView | null; about: { data: PullAbout | null; error: string | null }; read: { busy: boolean; error: string | null; start: () => void }; answered: boolean; note: string | null }) {
  const stop = useAction({ again: true });
  const a = about.data;
  const review = view?.review ?? null;
  const state = review?.state ?? "new";
  if (!a && !review) return null;
  const { author } = a ?? review!;
  const under = state === "waiting" || state === "reading";
  const over = a !== null && a.state !== "open";
  return (
    <>
      {under && (
        <Box tone="good">
          <p role="status" className="font-medium text-good">
            {state === "waiting" ? "Waiting. The Reviewer starts soon." : "The Reviewer reads the changes and the code around them."}
          </p>
          <p className="text-quiet">{state === "waiting" ? review!.said : "That takes a few minutes. You can leave this page: the review stays here, and the Inbox tells you when it is ready."}</p>
          <div className="pt-2">
            <Button disabled={stop.phase !== "ready" || !connected} onClick={() => void stop.run(() => client.request("reviews.stop", { key: id }))}>
              Stop
            </Button>
          </div>
          <ErrorText>{stop.error}</ErrorText>
        </Box>
      )}
      {state === "failed" && (
        <Box tone="bad">
          <p className="font-medium text-bad">It could not be read</p>
          <p className="[overflow-wrap:anywhere]">{review!.said}</p>
        </Box>
      )}
      {over && <p className="text-quiet">This pull request is {a.state} already, so there is nothing to review any more.</p>}
      {!under && !over && !answered && (
        <div className="flex flex-col items-start gap-2.5">
          <Button look={state === "sent" ? "plain" : "main"} disabled={read.busy || !connected} onClick={read.start}>
            {read.busy ? "Starting…" : state === "failed" ? "Try again" : state === "sent" ? "Read it again" : "Explain and review it"}
          </Button>
          <ErrorText>{read.error}</ErrorText>
          <p className="text-sm text-quiet">{note ?? (state === "sent" ? "You answered this one. It can be read again when you want a second look." : "The Reviewer reads all changes, explains them and drafts a review. Only you see it, and nothing goes to GitHub.")}</p>
        </div>
      )}
      <Part title={`What ${a?.own ? "you wrote" : `${author} wrote`} about it`}>{a ? a.text.trim() ? <Said>{a.text}</Said> : <p className="text-quiet">Nothing. The review will explain it.</p> : about.error ? <ErrorText>{about.error}</ErrorText> : <p className="text-quiet">Loading…</p>}</Part>
    </>
  );
}
