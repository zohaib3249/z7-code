import { Fragment, memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { LineComment, ReviewFile, ReviewLine } from "../../../../shared/protocol.ts";
import { coloured, gapText, hang, type Piece } from "../../logic/diffColours.ts";
import { placeComments, sideOf } from "../../logic/lineComments.ts";
import { between, changedOf, groups, markNext } from "../../logic/review.ts";
import { folderOf, nameOf } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Bones, Button, ErrorText, IconButton } from "../bits.tsx";
import { FileKind } from "../code/FileKind.tsx";
import { useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { NOT_FOR_US } from "../WholeScreen.tsx";
import { PlusMinus } from "./Changed.tsx";
import { Comment, CommentBox, NOT_SHOWN } from "./Changes.tsx";
import { Coloured } from "./Coloured.tsx";
import { InParts, MANY } from "./Near.tsx";
import { FoldError, GapLine, OfGaps, useFolding, WholeButton } from "./fold.tsx";

export type What = "accept" | "takeBack" | "reject";
const DO: Record<What, string> = { accept: "Accept", takeBack: "Take back", reject: "Reject" };
const SAY = { inner: "This folder is a repo of its own. Another version of it is used now.", gone: "Nothing is different here any more." };

const KIND = { new: "New", deleted: "Deleted", moved: "Moved", changed: null };

const isFinger = () => matchMedia("(pointer: coarse)").matches;

export interface OneFile {
  client: WsClient;
  threadId: string;
  accepted: boolean;
  file: ReviewFile;
  comments: readonly LineComment[];
  off: boolean;
  isSettled: boolean;
  locked: boolean;
  /** The keys work on this one. */
  isNow: boolean;
  decide: (what: What, lines: number[] | null, version?: string) => void;
  /** To another file; false = there is none. */
  go: (step: 1 | -1) => boolean;
  /** What the keys do in it while it is open. */
  onKeys: (run: ((e: KeyboardEvent) => void) | null) => void;
}

/** One of all files, one below the other. Its lines are asked for once it comes near the screen. */
export function FileView({ id, folded, fold, use, open, top, ...one }: OneFile & { id: string; folded: boolean; fold: () => void; /** The user is at it. */ use: () => void; open: () => void; /** Something else stays above its head. */ top: boolean }) {
  const { accepted, file, off, isSettled, locked, decide } = one;
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!el || near) return;
    const watcher = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setNear(true), { rootMargin: "800px" });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [el, near]);
  const [isWhole, setWhole] = useState(false);
  const isOff = off || isSettled;
  const whole = (what: What) => decide(what, null);
  return (
    <section ref={setEl} data-file={id} aria-label={file.path} onFocus={use} onPointerDown={use} className={`border-b border-line ${top ? "scroll-mt-9" : ""}`}>
      <header className={`sticky z-10 flex min-h-10 items-center gap-1.5 bg-raised pr-2 pl-3 text-sm ${folded ? "" : "border-b border-line"} ${top ? "top-9" : "top-0"}`}>
        <h4 className="min-w-0 flex-1">
          <button type="button" aria-expanded={!folded} onClick={fold} title={file.from ? `${file.from} is now ${file.path}` : file.path} className="flex min-h-9 w-full min-w-0 items-center gap-2 text-left">
            <Icon name={folded ? "right" : "down"} size={12} className="shrink-0 text-quiet" />
            <FileKind path={file.path} />
            <span className={`min-w-12 truncate font-medium ${file.kind === "deleted" ? "line-through" : ""}`}>{nameOf(file.path)}</span>
            <span className="min-w-0 flex-[0_1000_auto] truncate text-xs text-quiet">{folderOf(file.path)}</span>
          </button>
        </h4>
        {KIND[file.kind] && <span className={`text-xs max-sm:hidden ${file.kind === "deleted" ? "text-bad" : "text-quiet"}`}>{KIND[file.kind]}</span>}
        <PlusMinus plus={file.additions} minus={file.deletions} />
        {file.kind !== "deleted" && file.kind !== "new" && !file.secret && <WholeButton on={isWhole} set={(on) => (setWhole(on), folded && fold())} />}
        <IconButton icon="split" label="Open it in Code, before and after" onClick={open} />
        {!locked &&
          (accepted ? (
            <Button className="min-h-8! px-2.5!" disabled={isOff} title="Take the whole file back (Shift A)" onClick={() => whole("takeBack")}>
              Take back
            </Button>
          ) : (
            <>
              {!file.clash && (
                <Button look="quiet" className="min-h-8! px-2!" disabled={isOff} title="Reject the whole file (Shift R)" onClick={() => whole("reject")}>
                  Reject
                </Button>
              )}
              <Button className="min-h-8! px-2.5!" disabled={isOff} title="Accept the whole file (Shift A)" onClick={() => whole("accept")}>
                {file.clash ? "It is settled" : "Accept"}
              </Button>
            </>
          ))}
      </header>
      {!folded && (near ? <Lines {...one} isWhole={isWhole} /> : <div style={{ height: Math.min(1200, (file.additions + file.deletions + 7) * 22) }} />)}
    </section>
  );
}

/** Of a line that does not wrap, in pixels. */
const ROW = 22;
/** Its blocks of changes, one after the other. */
function Lines({ client, threadId, accepted, file, comments, off, isSettled, locked, isNow: isHere, decide, go, onKeys, isWhole }: OneFile & { isWhole: boolean }) {
  const which = { threadId, accepted, path: file.path, from: file.from };
  const { data, error } = useAnswer(client, "code.reviewFile", which, ["files"]);
  const region = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const [marked, setMarked] = useState<{ from: number; to: number } | null>(null);
  const [writing, setWriting] = useState<ReviewLine | null>(null);
  const [used, setUsed] = useState("");
  const folding = useFolding(data?.state === "lines" ? data.lines : null, data?.version ?? "", isWhole, async () => {
    const all = await client.request("code.reviewFile", { ...which, whole: true });
    return all.state === "lines" ? { stamp: all.version, lines: all.lines } : null;
  });
  const { lines } = folding;
  const blocks = data?.state === "lines" ? data.blocks : 0;
  const now = Math.min(at, Math.max(0, blocks - 1));
  // The numbers of marked lines are those of the text that was shown.
  const version = data?.version;
  useEffect(() => setMarked(null), [version]);
  const pieces = useMemo(() => (lines ? coloured(lines, file.path) : []), [lines, file.path]);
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
  const see = (n: number) => region.current?.querySelector(`[data-block="${n}"]`)?.scrollIntoView({ block: "nearest", container: "nearest" } as ScrollIntoViewOptions);
  const keys = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest(NOT_FOR_US)) return;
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
  useEffect(() => {
    onKeys(keys);
    return () => onKeys(null);
  });
  const mark = (line: ReviewLine, more: boolean) => {
    if (line.block !== null) setAt(line.block);
    setMarked((m) => markNext(m, line.at, more, isFinger()));
  };
  const row = (l: ReviewLine, i: number, actions: ReactNode) => (
    <Fragment key={l.at < 0 ? `gap ${i}` : l.at}>
      {l.kind === "gap" ? <GapLine row={i} words={gapText(lines!, i)} className="border-y border-line bg-canvas px-4 text-center font-sans text-xs leading-6 text-quiet select-none" /> : <Line line={l} pieces={pieces[i]!} marked={chosen?.has(l.at) === true} tab={isHere && l.block === now} onMark={mark} onComment={setWriting}>
        {actions}
      </Line>}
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
  const many = (lines?.length ?? 0) > MANY;
  const rows = (some: readonly ReviewLine[], from: number, actions: ReactNode) => (many && some.length > 20 ? <InParts rows={some} height={ROW} row={(l, i) => row(l, from + i, i === 0 ? actions : null)} /> : some.map((l, i) => row(l, from + i, i === 0 ? actions : null)));
  let n = 0;
  return (
    <>
      <div ref={region} tabIndex={-1} className="outline-none [contain-intrinsic-size:auto_600px] [content-visibility:auto]">
        {file.clash && <Note tone="ask">Both sides of the merge changed this file. Open it, keep what should stay, take the marks out, then say that it is settled.</Note>}
        {file.from !== null && <Note>It was {file.from} before.</Note>}
        {data?.runs != null && <Note>{data.runs ? "It can be run as a program now." : "It can no longer be run as a program."} This is accepted with the whole file.</Note>}
        {!data ? (
          error ? <Note><ErrorText>{error}</ErrorText></Note> : <Bones className="px-4 py-3" />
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
            <FoldError>{folding.error}</FoldError>
            <OfGaps value={folding.gaps}>
            <div className="py-1 font-mono text-sm leading-[1.65] [tab-size:4]">
              {groups(lines!).map((g) => {
                const from = n;
                n += g.lines.length;
                const id = g.block;
                if (id === null) return <Fragment key={`between ${from}`}>{rows(g.lines, from, null)}</Fragment>;
                const isNow = isHere && id === now;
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
                    {rows(g.lines, from, actions)}
                  </div>
                );
              })}
            </div>
            </OfGaps>
            {data.more > 0 && !folding.whole && <Note>{data.more.toLocaleString("en")} more lines are not shown. They count with the whole file.</Note>}
          </>
        )}
      </div>
      {chosen && (
        <div role="group" aria-label="Marked lines" className="sticky bottom-0 z-10 flex min-h-10 flex-wrap items-center gap-1.5 border-t border-line bg-raised py-1 pr-2 pl-4 text-sm">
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
    </>
  );
}

const Note = ({ tone, children }: { tone?: "ask"; children: ReactNode }) => <div className={`px-4 py-2 text-sm [overflow-wrap:anywhere] ${tone ? "text-ask" : "text-quiet"}`}>{children}</div>;

const LOOK = { same: "", add: "bg-added", del: "bg-removed" };
const SIGN = { same: "", add: "+", del: "−" };
const TONE = { same: "", add: "text-good", del: "text-bad" };
const ENDS = { none: "no line break at the end", crlf: "line ends as on Windows", lf: "line ends as on Mac and Linux" };
/** It wraps, a little further in than it began, so nothing has to be scrolled sideways. */
const Line = memo(function Line({ line, pieces, marked, tab, onMark, onComment, children }: { line: ReviewLine; pieces: readonly Piece[]; marked: boolean; /** Reached with Tab: only the lines of the open block are. */ tab: boolean; onMark: (line: ReviewLine, more: boolean) => void; onComment: (line: ReviewLine) => void; children: ReactNode }) {
  if (line.kind === "gap") return null;
  const number = line.now ?? line.old;
  const inside = hang(line.text);
  return (
    <div className={`group/line flex ${LOOK[line.kind]}`}>
      <button type="button" tabIndex={-1} aria-label={`Comment on line ${number}`} title="Comment on this line" onClick={() => onComment(line)} className="flex w-6 shrink-0 items-start justify-end pt-1.5 text-quiet opacity-0 group-hover/line:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:hidden">
        <Icon name="comment" size={12} />
      </button>
      <button type="button" tabIndex={tab ? 0 : -1} aria-pressed={marked} aria-label={`Mark line ${number}`} title="Mark this line, with Shift all up to it" onClick={(e) => onMark(line, e.shiftKey)} className={`flex shrink-0 self-stretch text-right text-xs leading-[1.9] tabular-nums select-none focus-visible:-outline-offset-2 pointer-coarse:py-1 ${marked ? "bg-main text-on-main" : "text-quiet hover:bg-hover hover:text-ink"}`}>
        <span className="w-10 pr-1.5 max-md:hidden">{line.old}</span>
        <span className="w-10 pr-1.5 max-md:hidden">{line.now}</span>
        <span className="w-10 pr-1.5 md:hidden">{number}</span>
      </button>
      <span aria-hidden className={`w-6 shrink-0 text-center select-none pointer-coarse:py-1 ${TONE[line.kind]}`}>
        {SIGN[line.kind]}
      </span>
      <div className="min-w-0 flex-1 pr-2 whitespace-pre-wrap pointer-coarse:py-1 [overflow-wrap:anywhere]">
        {children}
        <div style={{ paddingLeft: `${inside}ch`, textIndent: `-${inside}ch` }}>
          {line.text ? <Coloured pieces={pieces} side={line.kind === "same" ? undefined : line.kind} /> : line.end ? "" : " "}
          {line.end && <span className="pl-2 font-sans text-xs text-quiet select-none">{ENDS[line.end]}</span>}
        </div>
      </div>
    </div>
  );
});
