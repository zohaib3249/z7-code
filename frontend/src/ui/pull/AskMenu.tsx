import type { Pull, PullPart } from "../../../../shared/team.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { askWords, type Question } from "../../logic/pull.ts";
import { watchedHref } from "../../logic/route.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { ErrorText, Link, Menu } from "../bits.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Line, LINE_TEXT, type Part } from "./PullParts.tsx";

export const keyOf = (p: Pick<Pull, "host" | "owner" | "name" | "number">) => `pull:${p.host}/${p.owner}/${p.name}#${p.number}`.toLowerCase();

/** Puts a question into the message box of this chat, with what it is about as a file. The user sends it. Problems in all of an open one are the work of the Reviewer. */
export function AskMenu({ client, threadId, repo, connected, toChat, pull, of, n, draft }: Part & { pull: Pull; of: PullPart; /** The number of the revision. */ n?: number | undefined; draft: ChatDraft }) {
  const ask = useOnce();
  const put = (question: Question) =>
    ask.run(async () => {
      const { file } = await client.request("pull.attach", { threadId, repo, number: pull.number, headSha: pull.headSha, part: of });
      draft.take([file]);
      const words = askWords(question, pull.number, of, n);
      const { text } = draft.getState();
      if (!text.includes(words.trim())) draft.change({ text: text.trim() === "" ? words : `${text.trimEnd()}\n\n${words}` });
      toChat();
    });
  const review = () => ask.run((commandId) => client.request("reviews.start", { pull: keyOf(pull), commandId }));
  const toReviewer = of === null && pull.state === "open";
  return (
    <>
      <Menu
        label="Ask Claude about this"
        disabled={ask.busy || !connected}
        className="h-8! w-auto! gap-1.5 px-2! text-sm"
        items={[
          { text: "Explain it", onPick: () => put("explain") },
          { text: toReviewer ? "Let the Reviewer look for problems" : "Look for problems", onPick: () => (toReviewer ? review() : put("problems")) },
          { text: "Ask something else", onPick: () => put("own") },
        ]}
      >
        {ask.busy ? "One moment…" : "Ask Claude"}
        <Icon name="down" size={12} />
      </Menu>
      <ErrorText>{ask.error}</ErrorText>
    </>
  );
}

/** How far the Reviewer is with it. What it found stands on its page in Automations. */
export function ReviewLine({ client, pull }: { client: WsClient; pull: Pull }) {
  const key = keyOf(pull);
  const review = useAnswer(client, "automations.watched", { key }, ["automations", "decisions"]).data?.view?.review;
  if (!review || review.state === "new" || review.state === "sent") return null;
  return (
    <Line>
      <p role="status" className={LINE_TEXT}>
        {review.state === "ready" ? "The Reviewer has read it. What it found waits for you." : review.state === "failed" ? `The Reviewer could not read it. ${visible(review.said)}` : "The Reviewer reads it now. That takes a few minutes, and only you see what it finds."}
      </p>
      <Link href={watchedHref(key)} className="text-sm text-accent hover:underline">
        Open the review
      </Link>
    </Line>
  );
}
