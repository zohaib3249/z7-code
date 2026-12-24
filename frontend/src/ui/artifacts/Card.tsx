import { createContext, use, useEffect, useRef, type ReactNode } from "react";
import type { ArtifactRow, ArtifactWriting } from "../../../../shared/protocol.ts";
import { artifactHref, KIND, sizeText } from "../../logic/artifacts.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { KindMark, Small } from "./Small.tsx";

/** In the address while Claude writes: it has no id of its own yet. */
export const WRITING = "writing";

interface OfChat {
  client: WsClient;
  /** Null = not loaded yet. */
  all: ArtifactRow[] | null;
  writing: ArtifactWriting[];
  open: (id: string) => void;
}
const Here = createContext<OfChat | null>(null);

/** The artifacts of a chat, for the cards in it. `peek` = open what Claude writes by itself, as long as the user picked nothing. */
export function OfChat({ client, threadId, open, peek, children }: { client: WsClient; threadId: string; open: (id: string) => void; peek: boolean; children: ReactNode }) {
  const list = useAnswer(client, "artifacts.list", { threadId, deleted: false }, ["artifacts"]);
  const writing = useAnswer(client, "artifacts.writing", { threadId }, ["writing"]).data?.writing ?? NONE;
  const first = writing[0]?.callId;
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (first === undefined || first === seen.current) return;
    seen.current = first;
    if (peek) open(WRITING);
  }, [first, peek]);
  return <Here value={{ client, all: list.data?.artifacts ?? null, writing, open }}>{children}</Here>;
}
const NONE: ArtifactWriting[] = [];

const FRAME = "flex w-full max-w-[460px] items-stretch overflow-hidden rounded-lg border border-line bg-card text-left";

/** Where it was made in the chat. */
export function ArtifactCard({ id, title }: { /** Null = the call still runs. */ id: string | null; title: string }) {
  const here = use(Here);
  if (!here) return null;
  const a = id === null ? undefined : here.all?.find((x) => x.id === id);
  if (!a) {
    const words = id === null || here.all === null ? "One moment…" : "Deleted. For 30 days it is under Deleted on the Artifacts page.";
    // While it is written another card shows it growing.
    if (id === null && here.writing.length > 0) return null;
    return (
      <div className={`${FRAME} items-center gap-3 px-3.5 py-3`}>
        <Icon name="artifact" className="shrink-0 text-quiet" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title || "Artifact"}</span>
          <span className="block text-sm text-quiet">{words}</span>
        </span>
      </div>
    );
  }
  return (
    <div className={`${FRAME} group hover:border-edge`}>
      <button type="button" onClick={() => here.open(a.id)} className="flex min-w-0 flex-1 items-stretch text-left">
        <span className="relative block min-h-[92px] w-[132px] shrink-0 border-r border-line max-[420px]:w-[96px]">
          <Small client={here.client} artifact={a} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-3.5 py-2">
          <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{a.title}</span>
          <span className={`truncate text-sm ${a.unfinished ? "text-ask" : "text-quiet"}`}>{a.unfinished ? "Not finished" : `${KIND[a.kind].words}${a.version > 1 ? `, version ${a.version}` : ""}`}</span>
        </span>
      </button>
      <Link href={artifactHref(a.id)} aria-label={`Open “${a.title}” as a page`} title="Open as a page" className="flex w-10 shrink-0 items-center justify-center text-quiet hover:bg-hover hover:text-ink">
        <Icon name="full" size={14} />
      </Link>
    </div>
  );
}

/** What Claude writes right now, at the end of the chat. */
export function WritingCards() {
  const here = use(Here);
  return here?.writing.map((w) => (
    <button key={w.callId} type="button" onClick={() => here.open(WRITING)} className={`${FRAME} items-center gap-3 px-3.5 py-3 hover:border-edge`}>
      <KindMark kind={w.kind} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{w.title}</span>
        <span className="flex items-center gap-2 text-sm text-quiet">
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-good" />
          Claude is {w.id === null ? "writing" : "changing"} it, {sizeText(w.text.length)} so far
        </span>
      </span>
    </button>
  ));
}
