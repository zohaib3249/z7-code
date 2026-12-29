import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactRow } from "../../../shared/protocol.ts";
import { artifactHref, type Filter, filtered, goneOn, KIND, KINDS } from "../logic/artifacts.ts";
import { chatHref, HREF } from "../logic/route.ts";
import { age } from "../logic/sidebar.ts";
import type { WsClient } from "../rpc/socket.ts";
import { Delete, Rename, Viewer } from "../ui/artifacts/Viewer.tsx";
import { KindMark, Small } from "../ui/artifacts/Small.tsx";
import { Button, ButtonLink, ErrorText, Link, Menu, PageHead, Pill, TextField } from "../ui/bits.tsx";
import { Select } from "../ui/Select.tsx";
import { goTo, useAction, useAnswer, useConnection, useNow, useQuery } from "../ui/hooks.ts";
import { Icon } from "../ui/icons.tsx";

/** Everything agents made, of every repo and chat, or one of them. */
export function Artifacts({ client, rest }: { client: WsClient; rest: string[] }) {
  const q = new URLSearchParams(useQuery());
  const connected = useConnection(client) === "open";
  const id = rest[0];
  if (id === undefined) return <All client={client} deleted={q.has("deleted")} />;
  const version = Number(q.get("version")) || null;
  const full = q.has("full");
  return (
    <Viewer
      key={id}
      client={client}
      id={id}
      place={{
        threadId: null,
        hasFolder: true,
        version,
        setVersion: (v) => goTo(artifactHref(id, { full, version: v }), { replace: true }),
        back: full ? null : () => goTo(HREF.artifacts),
        connected,
        toChat: (threadId) => goTo(`${chatHref(threadId)}?tab=artifacts&artifact=${encodeURIComponent(id)}`),
        toChanges: null,
        say: null,
        full,
      }}
    />
  );
}

const STEP = 48;
const KEPT = "artifacts:filter";
const NO_FILTER: Filter = { search: "", repo: null, chat: null, kind: null };
const keptFilter = (): Filter => {
  try {
    return { ...NO_FILTER, ...(JSON.parse(sessionStorage.getItem(KEPT) ?? "{}") as Partial<Filter>) };
  } catch {
    return NO_FILTER;
  }
};

function All({ client, deleted }: { client: WsClient; deleted: boolean }) {
  const list = useAnswer(client, "artifacts.list", { threadId: null, deleted }, ["artifacts"]);
  const [filter, setFilter] = useState(keptFilter);
  const change = (patch: Partial<Filter>) => {
    const next = { ...filter, ...patch };
    setFilter(next);
    sessionStorage.setItem(KEPT, JSON.stringify(next));
  };
  const all = useMemo(() => list.data?.artifacts.filter((a) => (a.deletedAt !== null) === deleted), [list.data, deleted]);
  const slow = useDeferredValue(filter);
  const shown = useMemo(() => filtered(all ?? [], slow), [all, slow]);
  const repos = useMemo(() => [...new Set((all ?? []).flatMap((a) => (a.repo === null ? [] : [a.repo])))].sort(), [all]);
  const chats = useMemo(() => [...new Map((all ?? []).flatMap((a) => (a.threadId === null || (filter.repo !== null && a.repo !== filter.repo) ? [] : [[a.threadId, a.chat ?? "A deleted chat"] as const]))).entries()], [all, filter.repo]);
  const [count, setCount] = useState(STEP);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => setCount(STEP), [slow, deleted]);
  const more = shown.length > count;
  useEffect(() => {
    if (!more || !end.current) return;
    const watcher = new IntersectionObserver(([e]) => e?.isIntersecting && setCount((n) => n + STEP), { rootMargin: "600px" });
    watcher.observe(end.current);
    return () => watcher.disconnect();
  }, [more, count]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-6 px-4 py-5 md:px-8 md:py-10">
        <PageHead title={deleted ? "Deleted artifacts" : "Artifacts"} about={deleted ? "Each is kept for 30 days, then it is gone for good." : "Pages, documents, diagrams and tables your agents made."}>
          <ButtonLink look="quiet" href={deleted ? HREF.artifacts : `${HREF.artifacts}?deleted`}>
            {deleted ? "Back to all artifacts" : "Deleted"}
          </ButtonLink>
        </PageHead>
        {all && all.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <TextField type="search" aria-label="Search artifacts" value={filter.search} onChange={(e) => change({ search: e.target.value })} placeholder="Search by name, repo, chat or words in it" className="min-w-52 flex-1 text-sm! max-sm:basis-full" />
            <Select aria-label="Repo" value={filter.repo ?? ""} onPick={(v) => change({ repo: v || null, chat: null })} options={[{ value: "", label: "All repos" }, ...repos.map((r) => ({ value: r, label: r }))]} className="max-w-56 max-sm:flex-1" />
            <Select aria-label="Chat" value={filter.chat ?? ""} onPick={(v) => change({ chat: v || null })} options={[{ value: "", label: "All chats" }, ...chats.map(([id, title]) => ({ value: id, label: title }))]} className="max-w-56 max-sm:flex-1" />
            <div role="group" aria-label="Kind" className="tabs w-full">
              {([null, ...KINDS] as const).map((k) => {
                const n = k === null ? all.length : all.filter((a) => a.kind === k).length;
                return n === 0 && k !== null ? null : (
                  <button key={k ?? "all"} type="button" aria-pressed={filter.kind === k} onClick={() => change({ kind: k })}>
                    {k === null ? "All" : KIND[k].many}
                    <span className="text-xs text-quiet tabular-nums">{n}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {list.error && (
          <div className="flex flex-col items-start gap-2">
            <ErrorText>{list.error}</ErrorText>
            <Button onClick={list.refresh}>Try again</Button>
          </div>
        )}
        {!all && !list.error && <p className="py-16 text-center text-quiet">Loading…</p>}
        {all?.length === 0 && (deleted ? <p className="py-16 text-center text-quiet">Nothing was deleted in the last 30 days.</p> : <Empty />)}
        {all && all.length > 0 && shown.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <p className="text-quiet">Nothing fits this search.</p>
            <Button onClick={() => change(NO_FILTER)}>Show all</Button>
          </div>
        )}
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-4">
          {shown.slice(0, count).map((a) => (
            <li key={a.id} className="[contain-intrinsic-size:auto_250px] [content-visibility:auto]">
              {a.deletedAt === null ? <Card client={client} artifact={a} /> : <Gone client={client} artifact={a} />}
            </li>
          ))}
        </ul>
        {more && <div ref={end} className="h-8" />}
      </div>
    </div>
  );
}

const BOX = "flex flex-col overflow-hidden rounded-lg border border-line bg-card";

function Card({ client, artifact: a }: { client: WsClient; artifact: ArtifactRow }) {
  const now = useNow();
  const [doing, setDoing] = useState<"rename" | "delete" | null>(null);
  const pin = useAction({ again: true });
  return (
    <article className={`${BOX} group relative hover:border-edge`}>
      <Link href={artifactHref(a.id)} aria-label={`${a.title}, ${KIND[a.kind].words}`} className="flex flex-col">
        <span className="relative block aspect-[16/10] border-b border-line">
          <Small client={client} artifact={a} />
        </span>
        <span className="flex flex-col px-3 py-2.5 pr-11">
          <span className="flex items-center gap-1.5">
            {a.pinned && <Icon name="pin" size={13} className="shrink-0 text-quiet" />}
            <span className="truncate font-medium">{a.title}</span>
          </span>
          <span className="flex items-center gap-2 text-xs text-quiet">
            <span className="shrink-0">{KIND[a.kind].words}</span>
            {a.unfinished && <Pill tone="ask">Not finished</Pill>}
            <span className="truncate">{age(a.updatedAt, now)}</span>
          </span>
          {a.repo !== null && (
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-quiet">
              <span className="shrink-0">{a.repo}</span>
              {a.chat !== null && <span className="truncate" title={a.chatGone ? "This chat was deleted" : a.chat}>· {a.chatGone ? <s>{a.chat}</s> : a.chat}</span>}
            </span>
          )}
        </span>
      </Link>
      <Menu
        label={`More for ${a.title}`}
        className="absolute! right-2 bottom-2 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-fine:opacity-0"
        items={[
          { text: a.pinned ? "Unpin" : "Pin to the top", onPick: () => void pin.run(() => client.request("artifacts.pin", { id: a.id, on: !a.pinned })) },
          { text: "Rename", onPick: () => setDoing("rename") },
          ...(a.threadId !== null && !a.chatGone ? [{ text: "Open its chat", onPick: () => goTo(`${chatHref(a.threadId!)}?tab=artifacts&artifact=${encodeURIComponent(a.id)}`) }] : []),
          { text: "Delete", tone: "bad" as const, onPick: () => setDoing("delete") },
        ]}
      />
      {pin.error && (
        <div className="px-3 pb-3">
          <ErrorText>{pin.error}</ErrorText>
        </div>
      )}
      {doing === "rename" && <Rename client={client} artifact={a} close={() => setDoing(null)} />}
      {doing === "delete" && <Delete client={client} artifact={a} close={() => setDoing(null)} />}
    </article>
  );
}

function Gone({ client, artifact: a }: { client: WsClient; artifact: ArtifactRow }) {
  const bring = useAction({ again: true });
  return (
    <article className={`${BOX} h-full gap-2 p-3.5`}>
      <span className="flex items-center gap-2.5">
        <KindMark kind={a.kind} />
        <span className="min-w-0 flex-1 truncate font-medium">{a.title}</span>
      </span>
      <p className="flex-1 text-sm text-quiet">
        {a.repo !== null && `${a.repo}. `}Gone for good on {goneOn(a.deletedAt!)}.
      </p>
      <div>
        <Button disabled={bring.phase !== "ready"} onClick={() => void bring.run(() => client.request("artifacts.bringBack", { id: a.id }))}>
          Bring it back
        </Button>
      </div>
      <ErrorText>{bring.error}</ErrorText>
    </article>
  );
}

const IDEAS = ["Make a dashboard of the test times", "Let me try what a lower price does to our costs", "Draw how the login works, step by step", "List every place that calls the old API as a table"];
function Empty() {
  return (
    <div className="flex w-full max-w-lg flex-col items-start gap-4">
      <div className="px-1">
        <h2 className="font-medium">Nothing made yet</h2>
        <p className="text-sm text-quiet">Agents make a page you can click, filter and explore when that says more than text. You can also ask for one in any chat:</p>
      </div>
      <ul className="rows w-full">
        {IDEAS.map((words) => (
          <li key={words} className="py-2.5">
            “{words}”
          </li>
        ))}
      </ul>
      <ButtonLink look="main" href={HREF.home}>
        Start a chat
      </ButtonLink>
    </div>
  );
}
