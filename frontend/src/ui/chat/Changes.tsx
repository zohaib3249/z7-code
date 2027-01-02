import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pageOf } from "../../../../shared/pageComment.ts";
import { planOf } from "../../../../shared/plan.ts";
import type { ChangedFile, ChangeList, DiffLine, LineComment, Thread } from "../../../../shared/protocol.ts";
import { coloured, type Piece } from "../../logic/diffColours.ts";
import { inTreeOrder } from "../../logic/fileTree.ts";
import { placeComments, sideOf } from "../../logic/lineComments.ts";
import type { Place } from "../../logic/parts.ts";
import { byRepo } from "../../logic/repos.ts";
import { filesText, inRepos } from "../../logic/review.ts";
import { chatHref, type DiffOf } from "../../logic/route.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Bones, Button, ErrorText, IconButton, Link } from "../bits.tsx";
import { Row } from "../code/Commits.tsx";
import { FileKind } from "../code/FileKind.tsx";
import { useAction, useAnswer, useAnswers, useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { WholeScreen } from "../WholeScreen.tsx";
import { PlusMinus } from "./Changed.tsx";
import { FoldError, GapLine, OfGaps, useFolding, WholeButton } from "./fold.tsx";
import { ChangedTree } from "./ChangedTree.tsx";
import { Coloured } from "./Coloured.tsx";
import { InParts, MANY } from "./Near.tsx";
import { Bar, Review, SeeAll } from "./Review.tsx";
import { type RepoHere, RepoPart } from "./ReviewRepo.tsx";
import { Split } from "./Split.tsx";

const KIND = { new: "New", deleted: "Deleted", moved: "Moved", changed: null };
export const NOT_SHOWN = {
  binary: "This is not a text file, so its lines can't be shown.",
  secret: "This file may hold passwords or keys, so what is in it is not shown.",
  huge: "This file is too big to show its changes here.",
  same: "Its lines are the same as before.",
};
const VIEWS = { now: "Not committed", branch: "Whole branch" };
/** Which of both a chat showed last. */
const shownIn = new Map<string, keyof typeof VIEWS>();

/** The own chat, and what belongs to it. */
interface Given {
  client: WsClient;
  /** The chat that is looked at, not one of its parts. */
  thread: Pick<Thread, "id" | "runState" | "badge" | "projectId">;
  /** All repos it works in, its own first. */
  places: readonly Place[];
  /** The repo that the address names. */
  at: string | null;
  /** One file, before and after. */
  open: (repo: string, diff: DiffOf) => void;
  /** All changes on the whole screen. */
  whole: boolean;
  setWhole: (on: boolean) => void;
  /** The chat is in the archive. */
  locked: boolean;
  toChat: () => void;
  toAgent: (threadId: string) => void;
  connect: (() => void) | null;
}

/** What is not committed yet, to accept and commit; or everything that is different from where the branch started. Of all repos of the chat together. */
export function Changes({ client, thread, places, at, open, whole, setWhole, locked, toChat, toAgent, connect }: Given) {
  const [view, setView] = useState(() => shownIn.get(thread.id) ?? "now");
  const many = places.some((p) => p.part !== null);
  const ids = places.map((p) => p.threadId);
  const lists = useAnswers(client, "changes.get", ids, many ? ["files", "helpers"] : ["files"]);
  const comments = useAnswers(client, "comments.list", ids, ["comments"]).of;
  const own = lists.of[ids[0] ?? ""];
  if (!many && !own?.data && own?.error) return <Blank title="The changes could not be loaded">{<ErrorText>{own.error}</ErrorText>}</Blank>;
  if (!many && own?.data && own.data.state !== "ready") return <NoFolder state={own.data.state} />;
  const show = (v: keyof typeof VIEWS) => (shownIn.set(thread.id, v), setView(v));
  const tabs = (
    <div role="group" aria-label="Which changes" className="segments">
      {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((v) => (
        <button key={v} type="button" aria-pressed={view === v} onClick={() => show(v)}>
          {VIEWS[v]}
        </button>
      ))}
    </div>
  );
  const notices = (repo: string) => {
    const list = lists.of[repo]?.data;
    return (
      list && (
        <>
          <Others others={list.others} narrow={many} />
          {list.files.length > 0 && <Touches client={client} threadId={repo} version={list.version} {...(many ? { className: "px-1.5" } : {})} />}
        </>
      )
    );
  };
  const repos = places.map((place) => ({ id: place.threadId, name: place.repo, place, own: thread, list: lists.of[place.threadId]?.data ?? null, comments: comments[place.threadId]?.data?.comments.filter((c) => planOf(c.path) === null && pageOf(c.path) === null) ?? [] }));
  const page = (children: ReactNode) => (
    <WholeScreen on={whole} open={() => setWhole(true)} close={() => setWhole(false)} title="All changes" about={<span className="truncate">{places.map((p) => (p.branch === null ? p.repo : `${p.repo} / ${p.branch}`)).join(", ")}</span>}>
      {children}
    </WholeScreen>
  );
  if (view === "now") return page(<Review key={`${thread.id} ${many}`} client={client} threadId={thread.id} repos={repos} many={many ? { at, toAgent, connect } : null} locked={locked} whole={whole} open={open} toBranch={() => show("branch")} toChat={toChat} tabs={tabs} notices={notices} />);
  return page(<WholeBranch client={client} many={many} repos={repos.map((r) => ({ ...r, error: lists.of[r.id]?.error ?? null }))} whole={whole} open={open} tabs={tabs} notices={notices} toAgent={toAgent} connect={connect} again={lists.refresh} />);
}

type BranchRepo = Omit<RepoHere, "review"> & { comments: readonly LineComment[] };
/** Everything that is different from where the branches started, committed or not. */
function WholeBranch({ client, many, repos, whole, open, tabs, notices, toAgent, connect, again }: Pick<Given, "client" | "whole" | "open" | "toAgent" | "connect"> & { many: boolean; repos: readonly BranchRepo[]; tabs: ReactNode; notices: (repo: string) => ReactNode; again: (repo: string) => void }) {
  const connected = useConnection(client) === "open";
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const [goal, setGoal] = useState<{ id: string } | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (goal) pane.current?.querySelector(`[data-file="${CSS.escape(goal.id)}"]`)?.scrollIntoView({ block: "start", container: "nearest" } as ScrollIntoViewOptions);
  }, [goal]);
  const known = repos.flatMap((r) => (r.list ? [r.list] : []));
  const sum = (of: "additions" | "deletions") => known.reduce((n, l) => n + l[of], 0);
  const count = known.reduce((n, l) => n + l.files.length + l.more, 0);
  const idOf = (repo: string, path: string) => `${repo} ${path}`;
  const everyId = repos.flatMap((r) => (r.list?.files ?? []).map((f) => idOf(r.id, f.path)));
  const allShut = everyId.length > 0 && everyId.every((id) => shut.has(id));
  const toggle = (set: ReadonlySet<string>, id: string) => (set.has(id) ? new Set([...set].filter((x) => x !== id)) : new Set([...set, id]));
  const see = (repo: string, f: ChangedFile) => {
    if (!whole) return open(repo, { of: "branch", path: f.path, from: f.from });
    const id = idOf(repo, f.path);
    setFolded(new Set([...folded].filter((x) => x !== repo)));
    setShut(new Set([...shut].filter((x) => x !== id)));
    setGoal({ id });
  };
  const rows = (r: BranchRepo) =>
    r.list && (
      <div data-files>
        {byRepo(r.list.files, r.list.inner).map((i) => (
          <Fragment key={i.path}>
            {r.list!.inner.length > 0 && <RepoName repo={i} className="px-1.5 pt-1.5 pb-0.5" />}
            <ChangedTree
              files={i.files}
              root={i.path}
              row={(f, depth) => {
                const n = r.comments.filter((c) => c.path === f.path).length;
                return (
                  <Row
                    path={f.path}
                    from={f.from}
                    kind={f.kind}
                    secret={f.secret}
                    depth={depth}
                    on={goal?.id === idOf(r.id, f.path)}
                    open={() => see(r.id, f)}
                    end={
                      <span className="flex shrink-0 items-center gap-2">
                        {n > 0 && <span className="text-xs text-quiet">{n === 1 ? "1 comment" : `${n} comments`}</span>}
                        <PlusMinus plus={f.additions} minus={f.deletions} />
                      </span>
                    }
                  />
                );
              }}
            />
          </Fragment>
        ))}
        {r.list.files.length === 0 && <p className="px-1.5 pb-1 text-sm text-quiet">Nothing is different yet.</p>}
        {r.list.more > 0 && <p className="px-1.5 py-2 text-xs text-quiet">{r.list.more === 1 ? "1 more file is" : `${r.list.more.toLocaleString("en")} more files are`} changed and not listed here.</p>}
      </div>
    );
  const list = (
    <>
      <p role="status" className="px-1.5 py-2 text-xs text-quiet">
        {many ? inRepos(count, known.filter((l) => l.files.length > 0).length) : filesText(count)}
        {!many && known[0]?.base && ` since the branch started on ${known[0].base}`}, committed or not
      </p>
      {repos.map((r) =>
        many ? (
          <RepoPart key={r.id} client={client} repo={{ ...r, review: null }} connected={connected} isOpen={!folded.has(r.id)} onOpen={() => setFolded(toggle(folded, r.id))} toAgent={r.place.part?.agent ? () => toAgent(r.id) : null} about={r.list && r.list.files.length > 0 ? filesText(r.list.files.length + r.list.more) : null} items={r.place.part?.agent ? [{ text: "Write to its agent", onPick: () => toAgent(r.id) }] : []} again={() => again(r.id)}>
            {!whole && notices(r.id)}
            {rows(r)}
          </RepoPart>
        ) : (
          <Fragment key={r.id}>{rows(r)}</Fragment>
        ),
      )}
      {connect && many && (
        <Button look="quiet" className="mt-1 px-1.5!" onClick={connect}>
          <Icon name="plus" size={13} />
          Add another repo or folder
        </Button>
      )}
    </>
  );
  const all = (
    <div ref={pane} data-pane tabIndex={0} role="region" aria-label="All changes" className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-10 outline-none">
      {repos.map((r) => {
        const isOpen = !folded.has(r.id);
        if (!r.list || (many && r.list.files.length === 0)) return null;
        const branch = <Branch client={client} threadId={r.id} list={r.list} error={r.error} comments={r.comments} notices={notices(r.id)} idOf={(path) => idOf(r.id, path)} shut={shut} fold={(id) => setShut(toggle(shut, id))} top={many} open={(f) => open(r.id, { of: "branch", path: f.path, from: f.from })} />;
        if (!many) return <Fragment key={r.id}>{branch}</Fragment>;
        return (
          <section key={r.id} aria-label={r.name}>
            <h3 className="sticky top-0 z-20 border-b border-line bg-canvas">
              <button type="button" aria-expanded={isOpen} onClick={() => setFolded(toggle(folded, r.id))} className="flex h-9 w-full min-w-0 items-center gap-2 px-3 text-left">
                <Icon name={isOpen ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
                <span className="shrink-0 font-medium">{r.name}</span>
                {r.place.branch !== null && <span className="min-w-0 truncate font-mono text-xs text-quiet">{r.place.branch}</span>}
                <span className="ml-auto shrink-0 text-xs text-quiet">{filesText(r.list.files.length + r.list.more)}</span>
              </button>
            </h3>
            {isOpen && branch}
          </section>
        );
      })}
    </div>
  );
  const own = repos[0]!;
  return (
    <>
      <Bar>
        {tabs}
        <span className="min-w-0 flex-1" />
        <PlusMinus plus={sum("additions")} minus={sum("deletions")} />
        {whole ? (
          count > 0 && (
            <Button look="quiet" className="px-2.5! max-sm:hidden" onClick={() => setShut(allShut ? new Set() : new Set(everyId))}>
              {allShut ? "Open all files" : "Fold all files"}
            </Button>
          )
        ) : (
          <SeeAll />
        )}
      </Bar>
      {!many && !own.list ? (
        <Bones lines={6} className="px-5 py-5" />
      ) : (
        <>
          {!many && !whole && notices(own.id)}
          <Split list={list} pane={whole ? all : null} />
        </>
      )}
    </>
  );
}

/** Other chats in the same files. */
function Others({ others, narrow = false }: { others: ChangeList["others"]; /** In the list of files of one of several repos. */ narrow?: boolean }) {
  if (others.length === 0) return null;
  const working = others.filter((o) => o.working);
  return (
    <p className={`text-sm ${narrow ? "px-1.5 pb-1" : "border-b border-line px-4 py-2"} ${working.length > 0 ? "text-ask" : "text-quiet"}`}>
      {(working.length > 0 ? working : others).map((o, i) => (
        <span key={o.id}>
          {i > 0 && ", "}
          <Link href={chatHref(o.id)} className="underline underline-offset-2">
            {o.title}
          </Link>
        </span>
      ))}
      {working.length > 0 ? " is changing the same files now. This chat waits until it is done." : others.length === 1 ? " works in the same files. Its changes are here too." : " work in the same files. Their changes are here too."}
    </p>
  );
}

/** Everything that is different from where the branch started. */
function Branch({ client, threadId, list, error, comments, notices, idOf, shut, fold, top, open }: { client: WsClient; threadId: string; list: ChangeList; error: string | null; comments: readonly LineComment[]; notices: ReactNode; idOf: (path: string) => string; /** Folded files. */ shut: ReadonlySet<string>; fold: (id: string) => void; /** The name of the repo stays above. */ top: boolean; open: (file: ChangedFile) => void }) {
  const who = useWho();
  const shown = new Set(list.files.map((f) => f.path));
  const left = comments.filter((c) => !shown.has(c.path));
  return (
    <>
      {notices}
      {error && (
        <div className="border-b border-line px-4 py-2.5">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {list.files.length === 0 && (
        <Blank title="Nothing is changed yet">
          <p className="text-quiet">{list.base ? `The files are the same as where this branch started on ${list.base}.` : `Changed files show up here while ${who} works.`}</p>
        </Blank>
      )}
      {left.map((c) => (
        <div key={c.id} className="border-b border-line px-4 py-2">
          <p className="text-xs text-quiet [overflow-wrap:anywhere]">On {c.path}, {list.more > 0 ? "which is not listed here" : "which is no longer changed"}</p>
          <Comment client={client} threadId={threadId} comment={c} />
        </div>
      ))}
      {byRepo(list.files, list.inner).map((r) => (
        <Fragment key={r.path}>
          {list.inner.length > 0 && <RepoName repo={r} className="border-b border-line px-4 py-2" />}
          {inTreeOrder(r.files).map((f) => (
            <FileDiffs key={f.path} id={idOf(f.path)} client={client} threadId={threadId} version={list.version} file={f} comments={comments.filter((c) => c.path === f.path)} isOpen={!shut.has(idOf(f.path))} fold={() => fold(idOf(f.path))} top={top} open={() => open(f)} />
          ))}
        </Fragment>
      ))}
      {list.more > 0 && <p className="px-4 py-3 text-quiet">{list.more === 1 ? "1 more file is" : `${list.more.toLocaleString("en")} more files are`} changed and not listed here.</p>}
    </>
  );
}

/** Over the files of one repo, where there are more in the folder. */
export const RepoName = ({ repo, className = "" }: { repo: { path: string; branch: string | null }; className?: string }) => (
  <h3 className={`text-sm font-medium [overflow-wrap:anywhere] ${className}`}>
    {repo.path || "This repo"}
    {repo.path !== "" && <span className="pl-2 text-xs font-normal text-quiet">a repo of its own, {repo.branch === null ? "on no branch" : `branch ${repo.branch}`}</span>}
  </h3>
);

/** Other repos that may feel this: one line that unfolds. */
export function Touches({ client, threadId, version, className = "border-b border-line px-4" }: { client: WsClient; threadId: string; version: string; className?: string }) {
  const touches = useAnswer(client, "changes.touches", { threadId, version }, ["rules", "settings"]).data?.touches ?? [];
  if (touches.length === 0) return null;
  const repos = [...new Set(touches.map((t) => t.repo))];
  return (
    <details className={`shrink-0 text-sm ${className}`}>
      <summary className="flex min-h-8 items-center text-ask pointer-coarse:min-h-10">
        <span className="min-w-0 truncate">{repos.length === 1 ? `${repos[0]} uses some of this too` : `${repos.length} other repos use some of this too`}</span>
      </summary>
      <ul aria-label="Other repos" className="max-h-60 overflow-y-auto pb-2.5 pl-[18px]">
        {touches.map((t) => (
          <li key={`${t.repo} ${t.what}`} className="[overflow-wrap:anywhere]">
            {t.text}{" "}
            <span className="font-mono text-xs text-quiet">
              {t.path}
              {t.line !== null && `, line ${t.line}`}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function NoFolder({ state }: { state: "none" | "missing" | "plain" }) {
  return state === "plain" ? (
    <Blank title="No list of changes here">
      <p className="text-quiet">This folder has no git, so nobody knows how its files were before. The steps in the chat show what was changed.</p>
    </Blank>
  ) : state === "none" ? (
    <Blank title="There are no files yet">
      <p className="text-quiet">They show up here as soon as the chat has its own copy of the repo. That is made with the first message.</p>
    </Blank>
  ) : (
    <Blank title="The files of this chat are gone">
      <p className="text-quiet">Its folder was deleted from this computer. What you wrote is still here; start a new chat to go on.</p>
    </Blank>
  );
}

function FileDiffs({ id, client, threadId, version, file, comments, isOpen, fold, top, open }: { id: string; client: WsClient; threadId: string; version: string; file: ChangedFile; comments: readonly LineComment[]; isOpen: boolean; fold: () => void; top: boolean; open: () => void }) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!el || near) return;
    const watcher = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setNear(true), { rootMargin: "600px" });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [el, near]);
  const [isWhole, setWhole] = useState(false);
  const slash = file.path.lastIndexOf("/") + 1;
  return (
    <section ref={setEl} data-file={id} aria-label={file.path} className={top ? "scroll-mt-9" : ""}>
      <h4 className={`sticky z-10 flex min-h-10 items-center gap-2.5 border-b border-line bg-raised pr-2 pl-3 ${top ? "top-9" : "top-0"}`}>
        <button type="button" aria-expanded={isOpen} onClick={fold} title={file.from ? `${file.from} is now ${file.path}` : file.path} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left text-sm">
          <Icon name={isOpen ? "down" : "right"} size={12} className="text-quiet" />
          <FileKind path={file.path} />
          <span className="truncate font-medium">
            {file.path.slice(slash)}
            {slash > 0 && <span className="pl-2 text-xs font-normal text-quiet">{file.path.slice(0, slash - 1)}</span>}
          </span>
        </button>
        {comments.length > 0 && !isOpen && <span className="shrink-0 text-xs text-quiet">{comments.length === 1 ? "1 comment" : `${comments.length} comments`}</span>}
        {KIND[file.kind] && <span className={`shrink-0 text-xs ${file.kind === "deleted" ? "text-bad" : "text-quiet"}`}>{KIND[file.kind]}</span>}
        <PlusMinus plus={file.additions} minus={file.deletions} />
        {file.kind !== "deleted" && file.kind !== "new" && <WholeButton on={isWhole} set={(on) => (setWhole(on), isOpen || fold())} />}
        <IconButton icon="split" label={`Open ${file.path.slice(slash)} in Code, before and after`} onClick={open} />
      </h4>
      {isOpen && (near ? <Diff client={client} threadId={threadId} version={version} file={file} comments={comments} isWhole={isWhole} /> : <div style={{ height: Math.min(600, (file.additions + file.deletions) * 22 + 40) }} />)}
    </section>
  );
}

/** Of a line, in pixels. */
const ROW = 23;
function Diff({ client, threadId, version, file, comments, isWhole }: { isWhole: boolean; client: WsClient; threadId: string; version: string; file: ChangedFile; comments: readonly LineComment[] }) {
  const which = { threadId, version, path: file.path, from: file.from };
  const { data, error } = useAnswer(client, "changes.file", which, []);
  const [writing, setWriting] = useState<number | null>(null);
  const folding = useFolding(data?.state === "lines" ? data.lines : null, version, isWhole, async () => {
    const all = await client.request("changes.file", { ...which, whole: true });
    return all.state === "lines" ? { stamp: version, lines: all.lines } : null;
  });
  const { lines } = folding;
  const pieces = useMemo(() => (lines ? coloured(lines, file.path) : []), [lines, file.path]);
  const placed = useMemo(() => (lines ? placeComments(lines, comments) : new Map<number, LineComment[]>()), [lines, comments]);
  const longest = useMemo(() => (lines ?? []).reduce((n, l) => Math.max(n, l.text.length + 3 * (l.text.split("\t").length - 1)), 0), [lines]);
  // The line somebody writes on moves when the file changes.
  const [on, setOn] = useState<DiffLine | null>(null);
  useEffect(() => {
    if (on === null || !lines) return;
    const at = placeComments(lines, [{ ...sideOf(on)!, id: "", path: "", code: on.text, text: "" }]).keys().next().value!;
    setWriting(at);
  }, [lines, on]);
  if (!data) return <div className="border-b border-line px-4 py-3">{error ? <ErrorText>{error}</ErrorText> : <Bones />}</div>;
  if (data.state !== "lines") return <p className="border-b border-line px-4 py-3 text-sm text-quiet">{NOT_SHOWN[data.state]}</p>;
  const stop = () => {
    setOn(null);
    setWriting(null);
  };
  const box = on && <CommentBox client={client} threadId={threadId} path={file.path} line={on} onDone={stop} />;
  const row = (l: DiffLine, i: number) => (
    <div key={i}>
      <Line line={l} pieces={pieces[i]} gap={l.kind === "gap" ? i : undefined} onNumber={setOn} />
      {(placed.has(i) || writing === i) && (
        <div className="sticky left-0 flex w-[min(100%,34rem)] flex-col gap-1.5 px-4 py-2 font-sans text-base">
          {placed.get(i)?.map((c) => (
            <Comment key={c.id} client={client} threadId={threadId} comment={c} />
          ))}
          {writing === i && box}
        </div>
      )}
    </div>
  );
  return (
    <div className="border-b border-line py-2 [contain-intrinsic-size:auto_600px] [content-visibility:auto]">
      {writing === -1 && on && <div className="px-4 pb-2 text-xs text-quiet">The line you are writing about was changed.{box}</div>}
      {placed.get(-1)?.map((c) => (
        <div key={c.id} className="px-4 pb-2">
          <p className="text-xs text-quiet">About line {c.line}, which is no longer there</p>
          <Comment client={client} threadId={threadId} comment={c} />
        </div>
      ))}
      <FoldError>{folding.error}</FoldError>
      <OfGaps value={folding.gaps}>
      <div className="@container overflow-x-auto font-mono text-sm leading-[1.75]">
        {lines!.length > MANY ? (
          // As wide as its longest line from the start, also while that one is not drawn.
          <div className="w-max" style={{ minWidth: `max(100%, calc(${longest}ch + 6.5rem))` }}>
            <InParts rows={lines!} height={ROW} row={row} />
          </div>
        ) : (
          <div className="w-max min-w-full">{lines!.map(row)}</div>
        )}
      </div>
      </OfGaps>
      {data.more > 0 && !folding.whole && <p className="px-4 pt-2 text-sm text-quiet">{data.more.toLocaleString("en")} more lines are not shown.</p>}
    </div>
  );
}

const LOOK = { same: "", add: "bg-added", del: "bg-removed", gap: "" };
const SIGN = { same: "  ", add: "+ ", del: "- ", gap: "" };
const SIGN_TONE = { same: "", add: "text-good", del: "text-bad", gap: "" };
/** Without `onNumber` it is only to read, without `pieces` in one colour. */
export const Line = memo(function Line({ line, pieces, gap = "⋯", onNumber, marked = false }: { line: DiffLine; pieces?: readonly Piece[] | undefined; /** What is left out there, or its row where it can be opened (`OfGaps`). */ gap?: string | number | undefined; onNumber?: (line: DiffLine, more: boolean) => void; /** Beside a mark, also of several lines. */ marked?: boolean }) {
  const at = line.kind === "gap" ? null : sideOf(line);
  if (at === null)
    return (
      <div className="border-y border-line bg-canvas font-sans text-xs leading-6 text-quiet select-none">
        <div className="sticky left-0 w-[min(100cqw,100%)] px-4">{typeof gap === "number" ? <GapLine row={gap} words="⋯" className="" /> : gap}</div>
      </div>
    );
  return (
    <div className={`group flex gap-3.5 px-4 whitespace-pre [tab-size:4] ${LOOK[line.kind]} ${marked ? "shadow-[inset_3px_0_0_var(--color-accent)]" : ""}`}>
      {onNumber ? (
        <button type="button" aria-label={`Comment on line ${at.line}`} title="Comment on this line" onClick={(e) => onNumber(line, e.shiftKey)} className="relative w-9 shrink-0 text-right text-quiet select-none hover:text-ink focus-visible:text-ink">
          <span className="absolute inset-y-0 left-0 hidden items-center group-hover:flex">
            <Icon name="comment" size={11} />
          </span>
          {at.line}
        </button>
      ) : (
        <span className="w-9 shrink-0 text-right text-quiet select-none">{at.line}</span>
      )}
      <span>
        <span className={SIGN_TONE[line.kind]}>{SIGN[line.kind]}</span>
        {pieces ? <Coloured pieces={pieces} side={line.kind === "add" || line.kind === "del" ? line.kind : undefined} /> : line.text}
      </span>
    </div>
  );
});

export function CommentBox({ client, threadId, path, line, old, onDone }: { client: WsClient; threadId: string; path: string; line?: DiffLine; old?: LineComment; onDone: () => void }) {
  const who = useWho();
  const [text, setText] = useState(old?.text ?? "");
  const [id] = useState(() => old?.id ?? crypto.randomUUID());
  const save = useAction();
  const go = () =>
    void save.run(async () => {
      await client.request("comments.save", { threadId, comment: old ? { ...old, text } : { id, path, ...sideOf(line!)!, code: line!.text, text } });
      onDone();
    });
  const off = text.trim() === "" || save.phase !== "ready";
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-card p-2.5 text-ink">
      <textarea
        aria-label="Comment"
        autoFocus
        rows={2}
        value={text}
        placeholder={`What should ${who} change here?`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !off) go();
        }}
        className="field-sizing-content max-h-60 resize-none bg-transparent px-1 font-sans text-base outline-none placeholder:text-quiet"
      />
      <ErrorText>{save.error}</ErrorText>
      <div className="flex justify-end gap-1.5">
        <Button look="quiet" onClick={onDone}>
          Cancel
        </Button>
        <Button look="main" disabled={off} onClick={go}>
          {old ? "Save" : "Add comment"}
        </Button>
      </div>
      {!old && <p className="text-right text-xs text-quiet">It goes to {who} with your next message.</p>}
    </div>
  );
}

/** Not sent yet, so it can still be changed. */
export function Comment({ client, threadId, comment }: { client: WsClient; threadId: string; comment: LineComment }) {
  const [editing, setEditing] = useState(false);
  const remove = useAction();
  if (editing) return <CommentBox client={client} threadId={threadId} path={comment.path} old={comment} onDone={() => setEditing(false)} />;
  return (
    <div className="flex items-start gap-1 rounded-lg border border-line bg-card py-1.5 pr-1.5 pl-3 text-ink">
      <div className="min-w-0 flex-1 py-1">
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{comment.text}</p>
        <ErrorText>{remove.error}</ErrorText>
      </div>
      <Button look="quiet" className="px-2!" onClick={() => setEditing(true)}>
        Edit
      </Button>
      <IconButton icon="close" label="Remove this comment" disabled={remove.phase !== "ready"} onClick={() => void remove.run(() => client.request("comments.remove", { threadId, id: comment.id }))} />
    </div>
  );
}
