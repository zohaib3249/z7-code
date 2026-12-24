import { useCallback, useEffect, useRef, useState } from "react";
import type { CodePlace, PullChanges, PullDraft, PullRemark } from "../../../../shared/protocol.ts";
import type { PullPart } from "../../../../shared/team.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { useAnswer } from "../hooks.ts";

/** The changes of a pull request as the user looks at them, and what is written on their lines. */
export interface PullLook {
  client: WsClient;
  key: string;
  /** It stays the same while the user looks, also when something new is pushed. */
  shown: PullChanges | null;
  error: string | null;
  again: () => void;
  /** Something else is on GitHub by now. */
  newer: PullChanges | null;
  showNewer: () => void;
  drafts: PullDraft[];
  /** Where the comments of the review stand. */
  found: Record<string, CodePlace | null>;
  remarks: PullRemark[];
  remarksError: string | null;
  readRemarks: () => void;
  /** Only a commit or a revision of it, to read: nothing can be written on its lines. */
  of?: { threadId: string; repo: string; number: number; part: PullPart };
}

/** `review` = the review that waits for an answer. `open` = its lines are on the screen. */
export function usePull(client: WsClient, key: string, review: string | null, open: boolean): PullLook {
  const { data, error, refresh } = useAnswer(client, "reviews.changes", { key }, ["pulls"]);
  const [shown, setShown] = useState<PullChanges | null>(null);
  useEffect(() => {
    if (data && shown === null) setShown(data);
  }, [data, shown]);
  const newer = data && shown && data.headSha !== shown.headSha ? data : null;
  const notes = useAnswer(client, "reviews.notes", shown && { key, headSha: shown.headSha, id: review }, ["comments", "decisions"]);
  const said = useAnswer(client, "reviews.remarks", open ? { key } : null, ["pulls"]);
  // Lines are counted in the newest changes. What comes in while older ones are shown would stand on a wrong line.
  const remarks = useRef<PullRemark[]>([]);
  if (said.data && !newer) remarks.current = said.data.remarks;
  return {
    client,
    key,
    shown,
    error: shown ? null : error,
    again: refresh,
    newer,
    showNewer: useCallback(() => data && setShown(data), [data]),
    drafts: notes.data?.drafts ?? [],
    found: notes.data?.found ?? {},
    remarks: remarks.current,
    remarksError: said.data ? null : said.error,
    readRemarks: said.refresh,
  };
}
