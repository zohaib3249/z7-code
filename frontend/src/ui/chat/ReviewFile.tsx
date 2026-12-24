import { Fragment, memo, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LineComment, ReviewFile, ReviewLine } from "../../../../shared/protocol.ts";
import { placeComments, sideOf } from "../../logic/lineComments.ts";
import { between, changedOf, groups, markNext } from "../../logic/review.ts";
import { folderOf, nameOf } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { PlusMinus } from "./Changed.tsx";
import { Comment, CommentBox, NOT_SHOWN } from "./Changes.tsx";

export type What = "accept" | "takeBack" | "reject";
const DO: Record<What, string> = { accept: "Accept", takeBack: "Take back", reject: "Reject" };
const SAY = { inner: "This folder is a repo of its own. Another version of it is used now.", gone: "Nothing is different here any more." };

const KIND = { new: "New", deleted: "Deleted", moved: "Moved", changed: null };

const isFinger = () => matchMedia("(pointer: coarse)").matches;

/** One file, with its blocks of changes one after the other. */
export function FileView({ client, threadId, of, accepted, file, comments, off, isSettled, locked, region, decide, go, open }: { client: WsClient; threadId: string; /** The repo, in a chat with more than one. */ of: string | null; accepted: boolean; file: ReviewFile; comments: readonly LineComment[]; off: boolean; isSettled: boolean; locked: boolean; region: React.RefObject<HTMLDivElement | null>; decide: (what: What, lines: number[] | null, version?: string) => void; /** To another file; false = there is none. */ go: (step: 1 | -1) => boolean; open: () => void }) {
  const { data, error } = useAnswer(client, "code.reviewFile", { threadId, accepted, path: file.path, from: file.from }, ["files"]);
  const [at, setAt] = useState(0);
  const [marked, setMarked] = useState<{ from: number; to: number } | null>(null);
  const [writing, setWriting] = useState<ReviewLine | null>(null);
  const [used, setUsed] = useState("");
  const lines = data?.state === "lines" ? data.lines : null;
  const blocks = data?.state === "lines" ? data.blocks : 0;
  const now = Math.min(at, Math.max(0, blocks - 1));
  // The numbers of marked lines are those of the text that was shown.
  const version = data?.version;
  useEffect(() => setMarked(null), [version]);
  const placed = useMemo(() => (lines ? placeComments(lines, comments) : new Map<number, LineComment[]>()), [lines, comments]);
  const writeAt = useMemo(() => (lines && writing ? placeComments(lines, [{ ...sideOf(writing)!, id: "", path: "", code: writing.text, text: "" }]).keys().next().value! : null), [lines, writing]);
  const parts = data?.state === "lines" && data.parts && !locked;
  const chosen = lines && marked ? between(lines, marked.from, marked.to) : null;
  const changed = lines && chosen ? changedOf(lines, chosen) : [];
  const last = lines && marked ? lines.find((l) => l.at === marked.to) : undefined;
  const isOff = off || isSettled || (version !== undefined && used === version);
  const some = (what: What, which: number[]) => {
    if (isOff || !parts || which.length === 0) return;
    setUsed(version!);
    decide(what, which, version);
  };
  const block = (n: number) => (lines ?? []).filter((l) => l.block === n).map((l) => l.at);
  const whole = (what: What) => decide(what, null);
  const see = (n: number) => region.current?.querySelector(`[data-block="${n}"]`)?.scrollIntoView({ block: "nearest" });
  const keys = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest("input, textarea, select, dialog, [popover]")) return;
    const which = chosen ? changed : block(now);
    if (e.key === "j" || e.key === "k") {
      const next = now + (e.key === "j" ? 1 : -1);
      if (next < 0 || next >= blocks) go(e.key === "j" ? 1 : -1);
      else {
        setAt(next);
        see(next);
      }
    } else if (e.key === "a") parts ? some(accepted ? "takeBack" : "accept", which) : !locked && !isOff && whole(accepted ? "takeBack" : "accept");
    else if (e.key === "r" && !accepted && !file.clash) parts ? some("reject", which) : !locked && !isOff && whole("reject");
    else if (e.key === "c" && lines) setWriting(last ?? lines.find((l) => l.block === now) ?? null);
    else if (e.key === "Escape" && (marked || writing)) {
      setMarked(null);
      setWriting(null);
      e.stopPropagation();
    } else return;
    e.preventDefault();
  };
  const mark = (line: ReviewLine, more: boolean) => {
    if (line.block !== null) setAt(line.block);
    setMarked((m) => markNext(m, line.at, more, isFinger()));
  };
  const row = (l: ReviewLine, i: number, actions: ReactNode) => (
    <Fragment key={l.at < 0 ? `gap ${i}` : l.at}>
      <Line line={l} marked={chosen?.has(l.at) === true} tab={l.block === now} onMark={mark} onComment={setWriting}>
        {actions}
      </Line>
      {(placed.has(i) || writeAt === i) && (
        <div className="flex max-w-[34rem] flex-col gap-1.5 px-4 py-2 font-sans text-base">
          {placed.get(i)?.map((c) => (
            <Comment key={c.id} client={client} threadId={threadId} comment={c} />
          ))}
          {writeAt === i && writing && <CommentBox client={client} threadId={threadId} path={file.path} line={writing} onDone={() => (setWriting(null), region.current?.focus({ preventScroll: true }))} />}
        </div>
      )}
    </Fragment>
  );
  let n = 0;
  return (
    <section aria-label={file.path} onKeyDown={keys} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-10 shrink-0 items-center gap-1.5 border-b border-line pr-2 pl-4 text-sm">
        <h3 title={file.from ? `${file.from} is now ${file.path}` : file.path} className="flex min-w-0 flex-1 items-baseline gap-x-2 max-sm:flex-col max-sm:items-stretch max-sm:leading-tight">
          <span className="min-w-12 truncate font-mono">{nameOf(file.path)}</span>
          <span className="min-w-0 flex-[0_1000_auto] truncate max-sm:flex-none text-xs text-quiet">{[of, folderOf(file.path)].filter(Boolean).join(" / ")}</span>
        </h3>
        {KIND[file.kind] && <span className={`text-xs ${file.kind === "deleted" ? "text-bad" : "text-quiet"}`}>{KIND[file.kind]}</span>}
        <PlusMinus plus={file.additions} minus={file.deletions} />
        {file.kind !== "deleted" && <IconButton icon="file" label="Open it in Code" onClick={open} />}
        {!locked &&
          (accepted ? (
            <Button className="px-2.5!" disabled={isOff} title="Take the whole file back (Shift A)" onClick={() => whole("takeBack")}>
              Take back
            </Button>
          ) : (
            <>
              {!file.clash && (
                <Button look="quiet" className="px-2.5!" disabled={isOff} title="Reject the whole file (Shift R)" onClick={() => whole("reject")}>
                  Reject
                </Button>
              )}
              <Button className="px-2.5!" disabled={isOff} title="Accept the whole file (Shift A)" onClick={() => whole("accept")}>
                {file.clash ? "It is settled" : "Accept file"}
              </Button>
            </>
          ))}
      </header>
      <div ref={region} tabIndex={0} role="region" aria-label={`Changes in ${file.path}`} className="min-h-0 flex-1 overflow-y-auto pb-6 focus-visible:-outline-offset-2">
        {file.clash && <Note tone="ask">Both sides of the merge changed this file. Open it, keep what should stay, take the marks out, then say that it is settled.</Note>}
        {file.from !== null && <Note>It was {file.from} before.</Note>}
        {data?.runs != null && <Note>{data.runs ? "It can be run as a program now." : "It can no longer be run as a program."} This is accepted with the whole file.</Note>}
        {!data ? (
          <Note>{error ? <ErrorText>{error}</ErrorText> : "Loading…"}</Note>
        ) : data.state !== "lines" ? (
          (data.state !== "same" || data.runs === null) && <Note>{{ ...NOT_SHOWN, ...SAY }[data.state]}</Note>
        ) : (
          <>
            {!data.parts && !locked && !file.clash && file.kind !== "deleted" && <Note>Only the whole file can be accepted or rejected here.</Note>}
            {writeAt === -1 && writing && (
              <div className="px-4 py-2 text-xs text-quiet">
                The line you are writing about was changed.
                <CommentBox client={client} threadId={threadId} path={file.path} line={writing} onDone={() => setWriting(null)} />
              </div>
            )}
            {placed.get(-1)?.map((c) => (
              <div key={c.id} className="px-4 py-2">
                <p className="text-xs text-quiet">About line {c.line}, which is not shown here</p>
                <Comment client={client} threadId={threadId} comment={c} />
              </div>
            ))}
            <div className="py-1.5 font-mono text-sm leading-[1.7]">
              {groups(data.lines).map((g) => {
                const from = n;
                n += g.lines.length;
                const id = g.block;
                if (id === null) return <Fragment key={`between ${from}`}>{g.lines.map((l, i) => row(l, from + i, null))}</Fragment>;
                const isNow = id === now;
                const actions = parts && (
                  <span className={`float-right ml-3 flex gap-1 pr-2 font-sans select-none group-focus-within/block:opacity-100 group-hover/block:opacity-100 pointer-coarse:opacity-100 ${isNow && !chosen ? "" : "opacity-0"}`}>
                    {(accepted ? (["takeBack"] as const) : (["reject", "accept"] as const)).map((what) => (
                      <button key={what} type="button" tabIndex={isNow ? 0 : -1} disabled={isOff} title={`${DO[what]} this change (${what === "reject" ? "R" : "A"})`} onClick={() => (setAt(id), some(what, block(id)))} className="h-[22px] rounded-sm border border-edge bg-card px-2 text-xs text-ink enabled:hover:border-quiet enabled:hover:bg-raised disabled:opacity-50 pointer-coarse:h-10 pointer-coarse:px-3">
                        {DO[what]}
                      </button>
                    ))}
                  </span>
                );
                return (
                  <div key={`block ${id}`} data-block={id} role="group" aria-label={`Change ${id + 1} of ${blocks}`} className={`group/block relative scroll-my-16 ${isNow ? "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-accent" : ""}`}>
                    {g.lines.map((l, i) => row(l, from + i, i === 0 ? actions : null))}
                  </div>
                );
              })}
            </div>
            {data.more > 0 && <Note>{data.more.toLocaleString("en")} more lines are not shown. They count with the whole file.</Note>}
          </>
        )}
      </div>
      {chosen && (
        <div role="group" aria-label="Marked lines" className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-raised py-1 pr-2 pl-4 text-sm">
          <span role="status" className="flex-1 whitespace-nowrap">
            {chosen.size === 1 ? "1 line" : `${chosen.size} lines`} marked
            {chosen.size === 1 && isFinger() && <span className="block text-xs text-quiet">Tap another number for all up to it</span>}
          </span>
          {last && (
            <Button look="quiet" className="px-2.5!" title="Comment on the last marked line (C)" onClick={() => setWriting(last)}>
              Comment
            </Button>
          )}
          {parts && changed.length > 0 && (accepted ? (["takeBack"] as const) : (["reject", "accept"] as const)).map((what) => (
            <Button key={what} className="px-2.5!" disabled={isOff} onClick={() => some(what, changed)}>
              {DO[what]}
            </Button>
          ))}
          <IconButton icon="close" label="Marks away" onClick={() => setMarked(null)} />
        </div>
      )}
    </section>
  );
}

const Note = ({ tone, children }: { tone?: "ask"; children: ReactNode }) => <div className={`px-4 pt-2.5 text-sm [overflow-wrap:anywhere] ${tone ? "text-ask" : "text-quiet"}`}>{children}</div>;

const LOOK = { same: "text-quiet", add: "bg-added text-added-ink", del: "bg-removed text-removed-ink" };
const SIGN = { same: "", add: "+", del: "−" };
const ENDS = { none: "no line break at the end", crlf: "line ends as on Windows", lf: "line ends as on Mac and Linux" };
/** It wraps, so nothing has to be scrolled sideways. */
const Line = memo(function Line({ line, marked, tab, onMark, onComment, children }: { line: ReviewLine; marked: boolean; /** Reached with Tab: only the lines of the open block are. */ tab: boolean; onMark: (line: ReviewLine, more: boolean) => void; onComment: (line: ReviewLine) => void; children: ReactNode }) {
  if (line.kind === "gap") return <div className="my-1 border-y border-line bg-raised px-4 text-xs leading-5 text-quiet select-none">⋯</div>;
  const number = line.now ?? line.old;
  return (
    <div className={`group/line flex ${LOOK[line.kind]}`}>
      <button type="button" tabIndex={-1} aria-label={`Comment on line ${number}`} title="Comment on this line" onClick={() => onComment(line)} className="flex w-6 shrink-0 items-start justify-end pt-1.5 text-quiet opacity-0 group-hover/line:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:hidden">
        <Icon name="comment" size={12} />
      </button>
      <button type="button" tabIndex={tab ? 0 : -1} aria-pressed={marked} aria-label={`Mark line ${number}`} title="Mark this line, with Shift all up to it" onClick={(e) => onMark(line, e.shiftKey)} className={`w-10 shrink-0 self-stretch pr-1 text-right pointer-coarse:w-12 pointer-coarse:py-1 align-top tabular-nums select-none focus-visible:-outline-offset-2 ${marked ? "bg-main text-on-main" : "text-quiet hover:bg-hover hover:text-ink"}`}>
        <span className="block h-full">{number}</span>
      </button>
      <span aria-hidden className="w-6 shrink-0 text-center select-none pointer-coarse:py-1">
        {SIGN[line.kind]}
      </span>
      <div className="min-w-0 flex-1 pr-2 whitespace-pre-wrap pointer-coarse:py-1 [overflow-wrap:anywhere]">
        {children}
        {line.text || (line.end ? "" : " ")}
        {line.end && <span className="pl-2 font-sans text-xs opacity-80 select-none">{ENDS[line.end]}</span>}
      </div>
    </div>
  );
});
