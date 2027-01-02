import { useEffect, useRef, useState, type ReactNode } from "react";
import type { DecisionAnswer, ReviewExplain, ReviewFix } from "../../../../shared/protocol.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { many } from "../../logic/pull.ts";
import { mainMove, type Move, placeWords, readSpot } from "../../logic/reviews.ts";
import { chatHref, watchedHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link, Menu } from "../bits.tsx";
import { PlusMinus } from "../chat/Changed.tsx";
import { goTo, useAnswer, useOnce, useQuery, useShell } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { useKept } from "../inbox/kept.ts";
import { LINK, Part, useSay, type Of } from "../inbox/parts.tsx";
import { ChangesPane, useAsk } from "./ChangesPane.tsx";
import { FileRow, Files, Place, type ReviewComment } from "./FileChanges.tsx";
import { PullPage } from "./PullFiles.tsx";
import { FixDialog, type ToFix } from "./FixDialog.tsx";
import { DraftCard, FoundCard } from "./LineCards.tsx";
import { Frame, Head, PullTabs, Said } from "./parts.tsx";
import { usePull } from "./pullLook.ts";
import { notSent, SendBar, SendDialog } from "./SendDialog.tsx";

/** A pull request that was read: explained, and answered from here. Also stands in the Inbox. Use the decision's id as `key`. */
export function ReviewView({ client, d, onDone, draftOf, above, below }: { client: WsClient; d: Of<"review">; onDone: () => void; draftOf: (about: string) => ChatDraft; above?: ReactNode; below?: ReactNode }) {
  const { verdict, comments, url, ref, title, author, files, explain, plus = 0, minus = 0, branch, fork, own = false, touches = [], partly = [], headSha } = d.details;
  const key = d.key.split("|")[0]!;
  // Comments on their own pull request only go out when the user ticks them.
  const [without, setWithout, forgetTicks] = useKept<string[]>(`decision:${d.id}`, own ? comments.map((c) => c.id) : []);
  const [text, setText, forgetText] = useKept(`review:${d.id}:text`, verdict);
  const spot = readSpot(useQuery());
  const look = usePull(client, key, d.id, spot !== null);
  const { shown, drafts, found } = look;
  const picked = comments.map((c) => c.id).filter((id) => !without.includes(id) && found[id] !== null);
  const ownIds = drafts.filter((x) => x.place !== null && !without.includes(x.id)).map((x) => x.id);
  const toSend = picked.length + ownIds.length;
  const about = useAnswer(client, "reviews.about", { key }, ["pulls"]).data;
  /** The newest commit whose code the user had in front of them. */
  const [read, setRead] = useState<string | null>(null);
  const inCode = spot !== null && shown !== null ? shown.headSha : null;
  useEffect(() => {
    if (inCode !== null) setRead(inCode);
  }, [inCode]);
  const [answering, setAnswering] = useState(false);
  const { fix, refresh } = useFix(client, d.id);
  const [fixing, setFixing] = useState(false);
  // What was just asked for stands at the top; the button is far below.
  const [begun, setBegun] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const isFixing = fix?.state === "working";
  useEffect(() => {
    if (begun && isFixing) {
      top.current?.scrollIntoView({ block: "center", container: "nearest" } as ScrollIntoViewOptions);
      setBegun(false);
    }
  }, [begun, isFixing]);
  const again = useOnce();
  const { say: answer, off, error } = useSay(client, d, () => {
    forgetTicks();
    forgetText();
    onDone();
  });
  const [sending, setSending] = useState<string | null>(null);
  const say = (words: string, a: DecisionAnswer) => {
    setSending(words);
    answer(a);
  };
  const stale = about !== null && about.headSha !== headSha;
  // Looked at by the user, or read by the Reviewer: only then it can be approved.
  const unseen = stale && read !== about.headSha;
  const canFix = fork === false && branch !== undefined;
  const main = mainMove({ own, picked: toSend, comments: comments.length + drafts.length, fix: fix?.state ?? null, stale, canFix });
  const underWay = fix !== null && ["working", "needs", "ready"].includes(fix.state);

  const ask = useAsk(client, draftOf, { ref, title, author, url, what: explain?.what, branch: canFix ? branch : null });
  const toFix: ToFix[] = [...comments.map((c) => ({ id: c.id, mine: false, where: `${c.path}, line ${c.line}`, text: c.text })), ...drafts.map((x) => ({ id: x.id, mine: true, where: `${x.path}, ${placeWords(x.place ?? x.was)}`, text: x.text }))];
  const begins = () => {
    setBegun(true);
    refresh();
    if (spot !== null) goTo(location.pathname);
  };
  const readAgain = () =>
    again.run(async (commandId) => {
      await client.request("reviews.start", { pull: key, commandId });
      goTo(watchedHref(key));
    });

  /** Nothing to change was found, and the words still say so. */
  const allGood = comments.length + drafts.length === 0 && text === verdict;
  const withLines = { commentIds: picked, draftIds: ownIds, text, ...(shown ? { headSha: shown.headSha } : {}) };
  const moves: Record<Move, { text: string; go: () => void; off?: boolean; show: boolean }> = {
    send: { text: "Send the changes and approve", show: !own && underWay, off: fix?.state !== "ready", go: () => say("Sending the changes, then approving. This can take a minute.", { choice: "approve", commentIds: [], text, withFix: true }) },
    look: { text: "See the changes", show: own && fix?.state === "ready", go: () => goTo(changesHref(fix!.threadId)) },
    chat: { text: fix?.state === "needs" ? "Answer it in the chat" : "Open the chat", show: main === "chat", go: () => goTo(chatHref(fix!.threadId)) },
    approve: { text: underWay ? "Approve without them" : "Approve on GitHub", show: !own, off: unseen && fix === null, go: () => say("Sending…", { choice: "approve", ...withLines }) },
    changes: { text: "Ask for changes", show: !own, off: toSend === 0 && (text.trim() === "" || allGood), go: () => say("Sending…", { choice: "changes", ...withLines }) },
    comment: { text: "Only comment", show: own && toSend > 0, go: () => setAnswering(true) },
    fix: { text: underWay ? "Let it change more" : "Let the agent fix it", show: canFix, off: fix?.state === "working", go: () => setFixing(true) },
    again: { text: "Read it again", show: main === "again", go: readAgain, off: again.busy },
  };
  const order = (Object.keys(moves) as Move[]).filter((m) => moves[m].show).sort((a, b) => Number(b === main) - Number(a === main));
  /** With four buttons the quiet ones don't fit beside them. */
  const crowded = order.length > 3;
  const quiet = [
    { text: "Ask about it", onPick: () => ask() },
    ...(own ? [] : [{ text: "Only comment", onPick: () => setAnswering(true) }]),
    ...(main === "again" ? [] : [{ text: "Read it again", onPick: readAgain }]),
    { text: own ? "Put it away" : "Not now", onPick: () => say("Putting it away…", { choice: "skip", commentIds: [] }) },
  ];

  const dialog = answering && (
    <SendDialog
      look={look}
      author={author}
      own={own}
      all={[...drafts.map((x) => ({ id: x.id, path: x.path, place: x.place, text: x.text, by: "You" })), ...comments.map((c) => ({ id: c.id, path: c.path, place: found[c.id] ?? null, text: c.text, by: "The Reviewer" }))]}
      without={without}
      setWithout={setWithout}
      text={text}
      setText={setText}
      busy={off}
      error={error}
      onSend={(choice) => say("Sending…", { choice, ...withLines })}
      onClose={() => setAnswering(false)}
    />
  );
  if (spot !== null && about !== null) {
    return (
      <PullPage title={`Pull request ${ref.number}`} about={title}>
      <Frame
        wide
        bar={<SendBar look={look} author={author} words={notSent(toSend)} off={about.state !== "open" || !shown} onOpen={() => setAnswering(true)} />}
      >
        {above}
        <Head title={title} author={author} repo={ref.name} number={ref.number} url={url} branch={branch} about={about} own={own} />
        <PullTabs first="Review" look={look} spot={spot} />
        <ChangesPane look={look} spot={spot} about={about} state="ready" review={{ id: d.id, comments, without, setWithout, asked: fix?.commentIds ?? [] }} onRead={readAgain} reading={again.busy} readError={again.error} onAsk={ask} toFix={toFix} onFixing={begins} />
        {dialog}
      </Frame>
      </PullPage>
    );
  }

  return (
    <Frame
      bar={
        <>
          <ErrorText>{error ?? again.error}</ErrorText>
          <p role="status" className="text-sm text-quiet">
            {sending !== null && off && error === null ? sending : <Tells {...{ own, author, branch, fork, fix, underWay, allGood }} stale={unseen} n={toSend} />}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {order.map((m) => (
              <Button key={m} look={m === main ? "main" : "plain"} disabled={(m === "look" || m === "chat" ? false : off) || moves[m].off} onClick={moves[m].go}>
                {moves[m].text}
              </Button>
            ))}
            {!crowded && quiet.map((q) => (
              <Button key={q.text} look="quiet" disabled={off || again.busy} onClick={q.onPick} className="hidden! px-2! @min-[680px]:inline-flex!">
                {q.text}
              </Button>
            ))}
            <Menu label="More to do with it" items={quiet} className={`${crowded ? "" : "@min-[680px]:hidden"}`} />
          </div>
        </>
      }
    >
      {above}
      <Head title={title} author={author} repo={ref.name} number={ref.number} url={url} branch={branch} about={about} own={own} />
      <PullTabs first="Review" look={look} spot={null} />

      {unseen && fix === null && (
        <Box tone="ask">
          <p>{about.headBy ?? author} pushed something new since this was read. What stands here is about the older state, so it can’t be approved like this. Read it again, or look at the changes yourself first.</p>
        </Box>
      )}
      {fix && (
        <div ref={top}>
          <Fixed fix={fix} author={author} own={own} />
        </div>
      )}

      <Part title="What it does">
        {explain?.what ? <Said>{explain.what}</Said> : <p className="text-quiet">{explain ? "Nothing was written about it. Look at the files below." : "This review is from before the app explained pull requests. Press “Read it again” to get the explanation."}</p>}
        <p className="flex items-center gap-2.5 text-sm text-quiet">
          {many(files, "file")} <PlusMinus plus={plus} minus={minus} />
        </p>
      </Part>

      {explain && explain.logic.length > 0 && (
        <Part title="Core logic, step by step">
          <ol className="flex flex-col gap-5 pt-1">
            {explain.logic.map((l, i) => (
              <li key={i} className="flex gap-3">
                <span aria-hidden className="min-w-3.5 shrink-0 text-quiet tabular-nums">
                  {i + 1}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  {l.title && <h4 className="text-base font-medium [overflow-wrap:anywhere]">{l.title}</h4>}
                  <Said>{l.text}</Said>
                  {l.path !== null && <Place path={l.path} line={l.line} />}
                </div>
              </li>
            ))}
          </ol>
        </Part>
      )}

      {explain && explain.files.length > 0 && <ChangedFiles comments={comments} files={explain.files} />}

      {touches.length > 0 && (
        <Part title="Used by other repos too">
          <ul className="flex flex-col gap-1.5">
            {touches.map((t) => (
              <li key={t.text} className={`[overflow-wrap:anywhere] ${t.sure ? "text-ask" : ""}`}>
                {t.text}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {explain && explain.risks.length > 0 && (
        <Part title="What could go wrong">
          <ul className="flex flex-col gap-2">
            {explain.risks.map((r) => (
              <li key={r} className="flex gap-2.5">
                <Icon name="alert" size={15} className="mt-[5px] text-ask" />
                <Said>{r}</Said>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {partly.length > 0 && (
        <Box tone="ask">
          <p>
            {partly.length === 1 ? "One file was" : `${partly.length} files were`} too long to read to the end: <span className="font-mono text-sm [overflow-wrap:anywhere]">{partly.join(", ")}</span>. Look at {partly.length === 1 ? "it" : "them"} yourself before you say yes.
          </p>
        </Box>
      )}

      <Part title={comments.length + drafts.length === 0 ? "Comments" : own ? "What the review found" : `Comments to send, ${toSend} of ${comments.length + drafts.length}`}>
        {comments.length === 0 && <p className="text-quiet">The Reviewer found nothing that has to change.</p>}
        {drafts.map((x) => (
          <div key={x.id} className="flex flex-col gap-1.5 pb-1">
            <Place path={x.path} place={x.place ?? x.was} />
            {x.place === null && <p className="text-sm text-quiet">These lines are gone from the changes, so it can’t be sent.</p>}
            <DraftCard look={look} draft={x} closed={about !== null && about.state !== "open"} />
          </div>
        ))}
        {comments.map((c) => (
          <div key={c.id} className="flex flex-col gap-1.5 pb-1">
            <Place path={c.path} place={found[c.id] ?? { side: "now", line: c.line, from: null }} />
            <FoundCard look={look} review={d.id} comment={c} sent={!without.includes(c.id)} onSend={(on) => setWithout(on ? without.filter((id) => id !== c.id) : [...without, c.id])} asked={fix?.commentIds.includes(c.id) ?? false} />
          </div>
        ))}
      </Part>

      {own ? (
        <Part title="What the Reviewer says">
          <Said>{verdict}</Said>
        </Part>
      ) : (
        <Part title={<label htmlFor={`text-${d.id}`}>What you write to {author}</label>}>
          <textarea id={`text-${d.id}`} rows={3} value={text} placeholder="Nothing. You can approve without a word." onChange={(e) => setText(e.target.value)} className="field field-sizing-content max-h-[50vh] min-h-[84px] w-full resize-none" />
          {fix?.state === "ready" && text === verdict && comments.length > 0 && <p className="text-sm text-ask">This was written before the changes were made. Read it once more before you send it.</p>}
          {text !== verdict && (
            <button type="button" onClick={() => setText(verdict)} className="self-start text-sm text-quiet underline underline-offset-2 hover:text-ink">
              Back to the Reviewer’s words
            </button>
          )}
        </Part>
      )}
      {below}
      {dialog}
      {fixing && (
        <FixDialog
          client={client}
          at={key}
          id={d.id}
          headSha={shown?.headSha ?? headSha}
          branch={branch!}
          comments={toFix}
          asked={fix?.commentIds ?? []}
          picked={[...picked, ...ownIds]}
          onClose={() => setFixing(false)}
          onDone={() => {
            setFixing(false);
            begins();
          }}
        />
      )}
    </Frame>
  );
}

/** The ones to read, and folded away the ones that only follow from them. */
function ChangedFiles({ comments, files }: { comments: readonly ReviewComment[]; files: ReviewExplain["files"] }) {
  const [all, setAll] = useState(false);
  const main = files.filter((f) => f.main);
  const first = main.length > 0 ? main : files;
  const rest = files.length - first.length;
  return (
    <Part title={main.length > 0 ? "Files to read" : "Files"}>
      <Files>
        {(all ? files : first).map((f) => (
          <FileRow key={f.path} file={f} comments={comments.filter((c) => c.path === f.path).length} />
        ))}
      </Files>
      {rest > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="flex min-h-8 items-center gap-1.5 self-start text-sm text-quiet hover:text-ink">
          <Icon name={all ? "down" : "right"} size={12} />
          {all ? `Hide the ${rest} that only ${rest === 1 ? "follows" : "follow"} from these` : `${rest} more that only ${rest === 1 ? "follows" : "follow"} from these`}
        </button>
      )}
    </Part>
  );
}

const changesHref = (threadId: string) => `${chatHref(threadId)}?tab=changes`;

/** How far the chat is that changes something. Looks again whenever that chat goes on or stops. */
function useFix(client: WsClient, id: string): { fix: ReviewFix | null; refresh: () => void } {
  const { data, refresh } = useAnswer(client, "reviews.fixed", { id }, ["automations", "decisions"]);
  const fix = data?.fix ?? null;
  const chat = useShell(client).data?.threads.find((t) => t.id === fix?.threadId)?.runState;
  useEffect(() => {
    if (chat !== undefined) refresh();
  }, [chat, refresh]);
  return { fix, refresh };
}

const TONE = { ask: "border-ask/60 bg-ask/6", good: "border-good/50 bg-good/6", quiet: "border-line bg-card" };
const Box = ({ tone, children }: { tone: keyof typeof TONE; children: ReactNode }) => <div className={`flex flex-col gap-2 rounded-lg border px-3.5 py-3 ${TONE[tone]}`}>{children}</div>;

/** The changes the user asked for. */
function Fixed({ fix, author, own }: { fix: ReviewFix; author: string; own: boolean }) {
  const { state, threadId, commits, unsaved } = fix;
  const chat = (words: string, href = chatHref(threadId)) => (
    <Link href={href} className={LINK}>
      {words}
    </Link>
  );
  switch (state) {
    case "gone":
      return (
        <Box tone="quiet">
          <p>The chat with the changes was deleted. You can let the agent make them again.</p>
        </Box>
      );
    case "working":
      return (
        <Box tone="quiet">
          <p>
            <span className="font-medium text-good">The agent is making the changes.</span> You can leave this page; it goes on without you. {chat("Open the chat")}
          </p>
        </Box>
      );
    case "needs":
      return (
        <Box tone="ask">
          <p>
            <span className="font-medium text-ask">The agent needs an answer from you</span> before it can go on. {chat("Open the chat")}
          </p>
        </Box>
      );
    case "nothing":
      return (
        <Box tone="quiet">
          <p>The agent stopped, and there is no change to send. {chat("Read why in the chat")}</p>
        </Box>
      );
    case "ready":
      return (
        <Box tone="good">
          <p>
            <span className="font-medium text-good">The changes are ready.</span> {own ? "Look at them, then send them from the chat." : `Look at them first: only you and this computer have them, ${author} can’t see them yet.`}
          </p>
          <ul className="flex flex-col gap-1">
            {commits.map((c, i) => (
              <li key={i} className="flex gap-2 [overflow-wrap:anywhere]">
                <Icon name="check" size={14} className="mt-1 text-good" />
                {c}
              </li>
            ))}
            {unsaved > 0 && (
              <li className="text-sm text-quiet">
                {many(unsaved, "changed file")} {unsaved === 1 ? "is" : "are"} in no commit yet.{!own && ` ${unsaved === 1 ? "It is" : "They are"} committed when you send.`}
              </li>
            )}
          </ul>
          <p className="flex flex-wrap gap-4">
            {chat("See the changes", changesHref(threadId))}
            {chat("Open the chat")}
          </p>
          <p className="text-sm text-quiet">The chat shows them together with everything else on this branch.</p>
        </Box>
      );
  }
}

/** What the buttons really do. */
function Tells({ own, author, branch, fork, stale, fix, underWay, allGood, n }: { own: boolean; allGood: boolean; author: string; branch: string | undefined; fork: boolean | undefined; stale: boolean; fix: ReviewFix | null; underWay: boolean; n: number }) {
  const noFix = fork ? `The branch is in ${author}’s copy of the repo, so the agent can’t change it from here.` : branch === undefined ? "To let the agent change something, press “Read it again” first." : "";
  if (own) return <>You made this pull request, and GitHub lets nobody approve or refuse their own. You can comment. {noFix}</>;
  if (fix?.state === "ready") return <>“Send” puts the changes on {author}’s branch, then approves on GitHub in your name with your words. The comments are not sent, because the lines have moved.</>;
  if (underWay) return <>You can send the changes when the agent is done. Approving now leaves them out.</>;
  if (stale && fix === null) return <>Reading it again takes a few minutes. This review is thrown away then.</>;
  if (allGood) return <>What you send shows on GitHub in your name. To ask for changes, write above what should change. {noFix}</>;
  return (
    <>
      Both answers show on GitHub in your name, with your words{n > 0 && ` and ${n === 1 ? "the ticked comment" : `the ${n} ticked comments`}`}. {noFix}
    </>
  );
}
