import { useEffect } from "react";
import { isMoving } from "../../logic/pull.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { useAnswer } from "../hooks.ts";

/** Asked again while somebody looks at it, more often while something on GitHub moves by itself. */
function useFresh<A extends { refresh: () => void }>(answer: A, look: boolean, fast: boolean): A {
  const { refresh } = answer;
  useEffect(() => {
    if (!look) return;
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), fast ? 16_000 : 60_000);
    return () => clearInterval(timer);
  }, [look, fast, refresh]);
  return answer;
}

/** The pull request of the chat. */
export function usePull(client: WsClient, threadId: string | null, repo: string, look: boolean) {
  const answer = useAnswer(client, "pull.get", threadId === null ? null : { threadId, repo }, ["pulls", "files", "decisions", "jobs"]);
  return useFresh(answer, look, isMoving(answer.data?.pull ?? null));
}
/** Another one of the repo. */
export function useOne(client: WsClient, threadId: string, repo: string, number: number) {
  const answer = useAnswer(client, "pull.one", { threadId, repo, number }, ["pulls", "decisions", "jobs"]);
  return useFresh(answer, true, isMoving(answer.data?.pull ?? null));
}
