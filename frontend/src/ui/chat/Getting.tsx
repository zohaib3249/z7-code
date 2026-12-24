import type { ReactNode } from "react";
import type { CloneView } from "../../../../shared/protocol.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { notHere } from "../../../../shared/notHere.ts";
import { HREF, newChatHref } from "../../logic/route.ts";
import { settingsHref } from "../../logic/settingsPages.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link } from "../bits.tsx";
import { goTo, useAction } from "../hooks.ts";

/** The first step of a chat in a repo that is not on this computer yet. */
export function Getting({ clone: { repo, step, percent, folder } }: { clone: CloneView }) {
  const who = useWho();
  return (
    <section aria-label={`Getting ${repo.name}`} className="flex flex-col gap-2">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="size-2 shrink-0 animate-pulse rounded-full bg-good" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">Getting {repo.name} from GitHub</span>
        <span className="text-sm whitespace-nowrap text-quiet">{percent === null ? "Starting…" : `${percent}%`}</span>
      </div>
      <div role="progressbar" aria-label="How far it is" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-valuetext={step ?? undefined} className="h-[3px] overflow-hidden rounded-sm bg-line">
        <div className={`h-full rounded-sm bg-ink transition-[width] ${percent === null ? "animate-pulse" : ""}`} style={{ width: `${Math.max(2, percent ?? 2)}%` }} />
      </div>
      <p className="text-sm text-quiet [overflow-wrap:anywhere]">
        It goes into <span className="font-mono text-xs">{folder}</span>. {who} starts when it is here.
      </p>
    </section>
  );
}

/** The last message did not get to Claude. */
export function TryAgain({ client, threadId, connected, clone, takeBack }: { client: WsClient; threadId: string; connected: boolean; clone: CloneView | null; takeBack: ReactNode }) {
  const again = useAction({ again: true });
  return (
    <span className="flex flex-wrap items-center gap-2 text-ink">
      <Button disabled={again.phase !== "ready" || !connected} onClick={() => void again.run(() => client.request("thread.tryAgain", { threadId }))}>
        Try again
      </Button>
      {takeBack}
      {clone?.problem?.kind === "denied" && (
        <Link href={HREF.setup} className="text-accent underline">
          Sign in with another account
        </Link>
      )}
      {clone?.problem?.kind === "folder" && (
        <Link href={settingsHref("folders")} className="text-accent underline">
          Choose another folder
        </Link>
      )}
      <ErrorText>{again.error}</ErrorText>
    </span>
  );
}

/** The chat goes away; what was written is in the box for a new chat again. */
export function TakeBack({ client, threadId, connected, draftOf, children }: { client: WsClient; threadId: string; connected: boolean; draftOf: (about: string) => ChatDraft; children: string }) {
  const back = useAction();
  const takeBack = () =>
    back.run(async () => {
      const { repo, ...written } = await client.request("thread.takeBack", { threadId });
      draftOf(notHere(repo)).putBack(written);
      goTo(newChatHref(notHere(repo)), { replace: true });
    });
  return (
    <>
      <ErrorText>{back.error}</ErrorText>
      <Button disabled={back.phase !== "ready" || !connected} title="Takes everything back. Your text is kept" onClick={() => void takeBack()}>
        {back.phase === "ready" ? children : "Stopping…"}
      </Button>
    </>
  );
}
