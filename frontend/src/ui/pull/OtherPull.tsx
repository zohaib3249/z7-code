import { careful } from "../../logic/pull.ts";
import { Button, ErrorText } from "../bits.tsx";
import { Said } from "../reviews/parts.tsx";
import { ReviewLine } from "./AskMenu.tsx";
import { Checks, Comments, MergeBar } from "./PullParts.tsx";
import { type InOne, PullTabs } from "./PullTabs.tsx";
import { useOne } from "./usePull.ts";

/** One that is not of this chat: to read, to answer, and to merge where that is allowed. The chat's agent does not work on it. */
export function OtherPull({ number, ...props }: Omit<InOne, "pull" | "mine" | "refresh"> & { number: number }) {
  const { client, threadId, repo } = props;
  const { data, error, refresh } = useOne(client, threadId, repo, number);
  if (!data) {
    return error ? (
      <div className="flex flex-col items-start gap-2 px-5 py-5">
        <ErrorText>{error}</ErrorText>
        <Button onClick={refresh}>Try again</Button>
      </div>
    ) : (
      <p className="px-5 py-5 text-quiet">Loading…</p>
    );
  }
  const { pull, mine, comments } = data;
  const part = { ...props, number, refresh };
  const text = pull.text.trim();
  return (
    <PullTabs
      {...part}
      pull={pull}
      mine={mine}
      overview={
        <div className="flex flex-col gap-6 px-5 py-5">
          <ErrorText>{error}</ErrorText>
          {pull.state === "open" ? (
            <div className="flex flex-col gap-3 empty:hidden">
              <ReviewLine client={client} pull={pull} />
              {pull.draft && !mine && !pull.mayMerge ? <p className="text-sm text-quiet">It is still a draft.</p> : pull.mayMerge || mine ? <MergeBar {...part} pull={pull} off={error !== null} notes={[...(mine ? [] : [`${pull.author} made this one, not you.`]), ...careful({ here: null, pull })]} /> : <p className="text-sm text-quiet">Your account may not merge in this repo. You can read it and write comments.</p>}
            </div>
          ) : (
            <p className="text-quiet">{pull.state === "merged" ? `It is merged into ${pull.base}.` : "It was closed without a merge."}</p>
          )}
          <section aria-label="What it is about" className="flex flex-col gap-2">
            <h2 className="text-base font-medium">What {mine ? "you" : pull.author} wrote about it</h2>
            {text === "" ? <p className="text-sm text-quiet">Nothing.</p> : <Said>{text}</Said>}
          </section>
          {pull.state === "open" && <Checks {...part} pull={pull} working={false} />}
          <Comments {...part} pull={pull} comments={comments} />
        </div>
      }
    />
  );
}
