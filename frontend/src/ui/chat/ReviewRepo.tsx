import type { ReactNode } from "react";
import type { ChangeList, Thread } from "../../../../shared/protocol.ts";
import { folderState, type Place, worksNow } from "../../logic/parts.ts";
import type { OfRepo } from "../../logic/review.ts";
import { progress } from "../../logic/review.ts";
import { chatMark } from "../../logic/sidebar.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Menu, type MenuItem } from "../bits.tsx";
import { Small } from "../code/Commits.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { PART, TONE } from "./AgentGraph.tsx";
import { TryAgain } from "./Getting.tsx";

/** A repo a chat works in, as Changes shows it. */
export interface RepoHere extends OfRepo {
  name: string;
  place: Place;
  /** The chat's own; a part brings its state itself. */
  own: Pick<Thread, "runState" | "badge" | "projectId">;
  list: ChangeList | null;
  /** Its changes could not be loaded. */
  error: string | null;
}

export const Progress = ({ done, all }: { done: number; all: number }) => (
  <div className="mt-1 h-0.5 overflow-hidden rounded-full bg-line">
    <div className="h-full bg-good" style={{ width: `${all === 0 ? 0 : (done / all) * 100}%` }} />
  </div>
);

/** Name, branch, what its agent does, and how its folder stands. `children` = what is in it, once it is there. */
export function RepoPart({ client, repo, connected, isOpen, onOpen, toAgent, about, accept, items, again, children }: { client: WsClient; repo: RepoHere; connected: boolean; isOpen: boolean; onOpen: () => void; /** Null = the chat's own agent. */ toAgent: (() => void) | null; /** Beside the name. */ about?: string | null; accept?: { label: string; run: () => void; off: boolean } | null; items: MenuItem[]; /** Loads its changes again. */ again: () => void; children: ReactNode }) {
  const { name, place, own, list, error } = repo;
  const at = place.part ?? own;
  const clone = useAnswer(client, "clone.get", { projectId: at.projectId }, ["clones", "repos"]).data?.clone ?? null;
  const folder = folderState(place.part, list, clone);
  const mark = folder.kind === "failed" ? { text: "Failed", tone: "bad" as const } : chatMark(at);
  const shown = mark && (mark.tone !== "done" || mark.text === "Merged") ? mark : null;
  const state = shown && (
    <>
      <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${worksNow(at) && shown.tone === "busy" ? "bg-good animate-pulse motion-reduce:animate-none" : "bg-current"}`} />
      {shown.text}
    </>
  );
  const look = `flex shrink-0 items-center gap-1.5 text-xs ${shown ? TONE[PART[shown.tone]] : ""}`;
  return (
    <section aria-label={name} data-repo={place.threadId} className="border-t border-line pb-1.5 first-of-type:border-t-0">
      <header className="flex min-h-9 items-center gap-1.5 pl-1.5">
        <h3 className="min-w-0 flex-1 text-sm">
          <button type="button" aria-expanded={isOpen} onClick={onOpen} title={place.branch === null ? name : `${name}, branch ${place.branch}`} className="flex min-h-8 w-full min-w-0 items-center gap-1.5 text-left pointer-coarse:min-h-10">
            <Icon name={isOpen ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
            <span className="max-w-[70%] shrink-0 truncate font-medium">{name}</span>
            {place.branch !== null && <span className="min-w-0 truncate font-mono text-xs text-quiet">{place.branch}</span>}
          </button>
        </h3>
        {state &&
          (toAgent ? (
            <button type="button" onClick={toAgent} title={`Open the agent in ${name}`} className={`${look} min-h-8 hover:underline pointer-coarse:min-h-10`}>
              {state}
            </button>
          ) : (
            <span className={look}>{state}</span>
          ))}
        {about && <span className={`shrink-0 text-xs text-quiet tabular-nums ${accept || items.length > 0 ? "" : "pr-2.5"}`}>{about}</span>}
        {accept && <Small icon="check" label={accept.label} disabled={accept.off} onClick={accept.run} />}
        {items.length > 0 && <Menu label={`More for ${name}`} items={items} className="size-6! pointer-coarse:size-10!" />}
      </header>
      {isOpen && (folder.kind === "ready" ? (error && !repo.review ? <Failed again={again}>{error}</Failed> : children) : <NotThere client={client} threadId={place.threadId} connected={connected} folder={folder} clone={clone} />)}
      {isOpen && folder.kind === "ready" && error && repo.review && <Failed again={again}>{error}</Failed>}
    </section>
  );
}

const Failed = ({ again, children }: { again: () => void; children: string }) => (
  <div className="flex flex-wrap items-center gap-2 px-1.5 py-1">
    <ErrorText>{children}</ErrorText>
    <Button look="quiet" onClick={again}>
      Try again
    </Button>
  </div>
);

/** Its folder is on its way, or it is not coming. */
function NotThere({ client, threadId, connected, folder, clone }: { client: WsClient; threadId: string; connected: boolean; folder: ReturnType<typeof folderState>; clone: Parameters<typeof TryAgain>[0]["clone"] }) {
  if (folder.kind === "failed")
    return (
      <div className="flex flex-col gap-2 px-1.5 pt-0.5 pb-1.5 text-sm">
        <ErrorText>{folder.words}</ErrorText>
        <TryAgain client={client} threadId={threadId} connected={connected} clone={clone} takeBack={null} />
      </div>
    );
  return (
    <div className="px-1.5 pt-0.5 pb-1.5">
      <p role="status" className="text-sm text-quiet [overflow-wrap:anywhere]">
        {folder.words}
      </p>
      {folder.percent !== undefined && <Progress done={Math.max(2, folder.percent ?? 2)} all={100} />}
    </div>
  );
}

/** "2 of 3", for the head of a repo. */
export const doneOf = ({ review }: OfRepo): string | null => {
  if (!review) return null;
  const { done, all } = progress(review);
  return all === 0 ? null : `${done}/${all}`;
};
