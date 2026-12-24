import { useState, type ReactNode } from "react";
import { notHere } from "../../../../shared/notHere.ts";
import type { PullAbout, ReviewRow } from "../../../../shared/protocol.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { questionAbout, type Spot } from "../../logic/reviews.ts";
import { chatViewHref, newChatHref, readChatView } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { goTo, useAnswer, useOnce } from "../hooks.ts";
import { FixDialog, type ToFix } from "./FixDialog.tsx";
import { type MarkedLines, PullFiles, type Reviewed } from "./PullFiles.tsx";
import type { PullLook } from "./pullLook.ts";

/** A question about it, in a new chat on its branch. The user finishes it. */
export function useAsk(client: WsClient, draftOf: (about: string) => ChatDraft, { ref, title, author, url, what, branch }: { ref: PullAbout["ref"]; title: string; author: string; url: string | null; what?: string | undefined; /** Null = it is not a branch of the repo. */ branch: string | null }): (lines?: MarkedLines, question?: string) => void {
  const local = useAnswer(client, "repos.list", {}, ["repos"]).data?.local ?? [];
  return (lines, question) => {
    const here = local.find((l) => l.github && !l.coming && !l.missing && notHere(l.github).toLowerCase() === notHere(ref).toLowerCase());
    const id = here?.projectId ?? notHere(ref);
    const draft = draftOf(id);
    const words = questionAbout({ number: ref.number, repo: `${ref.owner}/${ref.name}`, title, author, url, what, lines: lines ?? null, question });
    // Pressed twice, or after a look at something else: it stands there once.
    if (!draft.getState().text.includes(words.trim())) draft.putBack({ text: words, files: [], mode: "auto", agent: null, from: { here: true } });
    goTo(newChatHref(id, branch));
  };
}

/** The code of a pull request: read it, write on its lines, and change it. */
export function ChangesPane({ look, spot, about, state, review, onRead, reading, readError, onAsk, toFix, onFixing }: { look: PullLook; spot: Spot; about: PullAbout; /** How far the review is. Null = nobody asked for one. */ state: ReviewRow["state"] | null; review: Reviewed | null; onRead: () => void; reading: boolean; readError: string | null; onAsk: (lines: MarkedLines, question: string) => void; /** Comments an agent can fix. */ toFix: readonly ToFix[]; /** An agent has begun. */ onFixing: (threadId: string) => void }) {
  const { client, key, shown } = look;
  const { author, own, fork, branch } = about;
  const closed = about.state !== "open";
  const canChange = !fork && !closed;
  const [fixing, setFixing] = useState<{ lines: MarkedLines; wish: string } | null>(null);
  const opening = useOnce();
  const open = (path: string | null, line: number | null) =>
    opening.run(async () => {
      const { threadId } = await client.request("reviews.open", { key });
      goTo(chatViewHref(threadId, { ...readChatView(""), page: "code", open: path, at: line }));
    });
  const unread = state === null || state === "new" || state === "failed" || state === "sent";
  return (
    <>
      <PullFiles
        look={look}
        spot={spot}
        review={review}
        author={own ? "the others" : author}
        closed={closed}
        onAsk={onAsk}
        onChange={canChange ? (lines, wish) => setFixing({ lines, wish }) : null}
        onOpen={canChange && !opening.busy ? open : null}
        above={
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
              {!closed && (
                <p className="flex-[1_1_260px] text-sm text-quiet">
                  Press a line number to write about that line, or drag over several.{" "}
                  {state === "waiting" || state === "reading" ? "The Reviewer reads it now; what it finds will stand here on the lines." : state === "ready" && review ? (review.comments.length > 0 ? "What the Reviewer found stands on the lines." : "The Reviewer found nothing that has to change.") : state === "sent" ? "" : "No agent has read this yet."}
                </p>
              )}
              {!closed && unread && (
                <Button disabled={reading} onClick={onRead}>
                  {reading ? "Starting…" : state === "sent" ? "Let the Reviewer read it again" : "Let the Reviewer read it"}
                </Button>
              )}
              {canChange && (
                <Button disabled={opening.busy} onClick={() => open(null, null)}>
                  {opening.busy ? "Getting the branch…" : "Open the code"}
                </Button>
              )}
            </div>
            {!closed && fork && <p className="text-sm text-quiet">The branch is in {author}’s own copy of the repo. You can comment, but neither you nor an agent can change it from here.</p>}
            {closed && <p className="text-sm text-quiet">This pull request is {about.state} already, so nothing can be sent to it from here any more.</p>}
            <ErrorText>{readError ?? opening.error}</ErrorText>
          </>
        }
      />
      {fixing && shown && (
        <FixDialog
          client={client}
          at={key}
          id={review?.id ?? null}
          headSha={shown.headSha}
          branch={branch}
          lines={fixing.lines}
          firstWish={fixing.wish}
          comments={toFix}
          asked={review?.asked ?? []}
          picked={[]}
          onClose={() => setFixing(null)}
          onDone={(threadId) => {
            setFixing(null);
            onFixing(threadId);
          }}
        />
      )}
    </>
  );
}
