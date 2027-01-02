import { memo, use, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { CodePlace, DiffLine, PullFile, PullRemark } from "../../../../shared/protocol.ts";
import { coloured, type Piece } from "../../logic/diffColours.ts";
import { bothTexts, sameRow } from "../../logic/fold.ts";
import { inTreeOrder } from "../../logic/fileTree.ts";
import { many } from "../../logic/pull.ts";
import { codeAt, placeOf, placeWords, rowOf, rowsOf, type Spot, startsOpen, threads } from "../../logic/reviews.ts";
import { Bones, Button, ErrorText, IconButton } from "../bits.tsx";
import { PlusMinus } from "../chat/Changed.tsx";
import { ChangedTree } from "../chat/ChangedTree.tsx";
import { Line, NOT_SHOWN } from "../chat/Changes.tsx";
import { FoldError, OfGaps, useFolding, WholeButton } from "../chat/fold.tsx";
import { later } from "../later.tsx";
import { Row } from "../code/Commits.tsx";
import { FileKind } from "../code/FileKind.tsx";
import { useAnswer, useOnce, useWidth } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Whole, WholeScreen } from "../WholeScreen.tsx";
import type { ReviewComment } from "./FileChanges.tsx";
import { AREA, DraftCard, FoundCard, keysFor, RemarkCard } from "./LineCards.tsx";
import type { PullLook } from "./pullLook.ts";

export interface MarkedLines {
  path: string;
  place: CodePlace;
  code: string;
}
export interface Reviewed {
  id: string;
  comments: readonly ReviewComment[];
  /** Those that don't go out. */
  without: readonly string[];
  setWithout: (ids: string[]) => void;
  /** Those an agent was asked to fix. */
  asked: readonly string[];
}
interface Shared {
  look: PullLook;
  review: Reviewed | null;
  author: string;
  closed: boolean;
  onAsk: (lines: MarkedLines, question: string) => void;
  /** Null = nothing can be changed from here. */
  onChange: ((lines: MarkedLines, wish: string) => void) | null;
  onOpen: ((path: string, line: number | null) => void) | null;
}

/** Before and after in the editor, which is big, so it comes when it is needed. */
const TwoSides = later(async () => (await import("../code/TwoSides.tsx")).default);

/** The list stands beside the changes from this width on, as in the classes below. */
const BESIDE = 920;
const KIND = { new: "New", deleted: "Deleted", moved: "Renamed", changed: null };

/** Holds the changes of a pull request, and can show them on the whole screen. */
export function PullPage({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  const [on, setOn] = useState(false);
  return (
    <WholeScreen on={on} open={() => setOn(true)} close={() => setOn(false)} title={title} about={<span className="truncate">{about}</span>} scrolls>
      {children}
    </WholeScreen>
  );
}

/** On the whole screen the edges are the page's own. */
export function InPage({ children }: { children: ReactNode }) {
  return <div className={use(Whole)?.on ? "flex min-h-full flex-col gap-4 px-5 py-4" : "contents"}>{children}</div>;
}

/** All changes of a pull request, file by file, with everything that is written on their lines. `above` = what stands between the list and the first file. */
export function PullFiles({ spot, above, ...shared }: Shared & { spot: Spot; above?: ReactNode }) {
  const { look, review } = shared;
  const { shown, error, again, remarks, drafts } = look;
  const talks = useMemo(() => threads(remarks), [remarks]);
  // A file from the list below; the address says where the user came in.
  const [picked, setPicked] = useState<{ path: string; place: CodePlace | null; n: number } | null>(null);
  useEffect(() => {
    if (spot.path !== null) setPicked((p) => ({ path: spot.path!, place: spot.place, n: (p?.n ?? 0) + 1 }));
  }, [spot.path, spot.place?.line, spot.place?.side]);
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  const page = use(Whole);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const beside = useWidth(el) >= BESIDE;
  const see = (path: string) => {
    // Under the list there is no room to read, so it opens where there is.
    if (page && !page.on && !beside) page.open();
    setPicked({ path, place: null, n: (picked?.n ?? 0) + 1 });
  };
  if (!shown) {
    return error ? (
      <div className="flex flex-col items-start gap-2">
        <ErrorText>{error}</ErrorText>
        <Button onClick={again}>Try again</Button>
      </div>
    ) : (
      <Bones lines={6} className="py-4" />
    );
  }
  const { files } = shown;
  const countOf = (path: string) => talks.filter((t) => t[0]!.path === path).length + drafts.filter((d) => d.path === path).length + (review?.comments.filter((c) => c.path === path).length ?? 0);
  const known = new Set(files.map((f) => f.path));
  const listed = unfolded ?? files.length <= 8;
  const left = drafts.filter((d) => !known.has(d.path));
  return (
    <div ref={setEl} className="@container">
      <div className="grid gap-x-5 gap-y-4 @min-[920px]:grid-cols-[280px_minmax(0,1fr)]">
        <nav aria-label="Changed files" className="@min-[920px]:sticky @min-[920px]:top-3 @min-[920px]:max-h-[calc(100dvh-140px)] @min-[920px]:self-start @min-[920px]:overflow-y-auto">
          <button type="button" aria-expanded={listed} onClick={() => setUnfolded(!listed)} className="flex min-h-8 items-center gap-2 text-sm font-medium @min-[920px]:hidden">
            <Icon name={listed ? "down" : "right"} size={12} className="text-quiet" />
            {many(files.length, "file")}
          </button>
          <div data-files className={`max-h-72 overflow-y-auto @min-[920px]:block @min-[920px]:max-h-none ${listed ? "" : "hidden"}`}>
            <ChangedTree
              files={files}
              row={(f, depth) => {
                const n = countOf(f.path);
                return (
                  <Row
                    path={f.path}
                    from={f.from}
                    kind={f.kind}
                    secret={false}
                    depth={depth}
                    on={picked?.path === f.path}
                    open={() => see(f.path)}
                    end={
                      <span className="flex shrink-0 items-center gap-2">
                        {n > 0 && (
                          <span className="flex items-center gap-1 text-xs text-ask" aria-label={many(n, "comment")}>
                            <Icon name="comment" size={11} />
                            {n}
                          </span>
                        )}
                        <PlusMinus plus={f.plus} minus={f.minus} />
                      </span>
                    }
                  />
                );
              }}
            />
          </div>
        </nav>
        <div className="flex min-w-0 flex-col gap-4">
          {page && !page.on && files.length > 0 && (
            <Button className="self-start px-2.5!" title="All changed files on one page, on the whole screen" onClick={page.open}>
              <Icon name="full" size={14} />
              See all changes
            </Button>
          )}
          {above}
          {look.remarksError && <ErrorText>What others wrote on the lines could not be loaded. {look.remarksError}</ErrorText>}
          {left.map((d) => (
            <div key={d.id} className="flex flex-col gap-1">
              <p className="text-sm text-quiet [overflow-wrap:anywhere]">
                You wrote this about <span className="font-mono">{d.path}</span>. That file is not in the changes any more, so it can’t be sent on a line.
              </p>
              <DraftCard look={look} draft={d} closed={shared.closed} />
            </div>
          ))}
          {files.length === 0 && <p className="text-quiet">{look.of ? "No file is different here." : "This pull request changes no files."}</p>}
          {inTreeOrder(files).map((f) => (
            <OneFile key={f.path} file={f} usual={startsOpen(f, files.length)} talks={talks.filter((t) => t[0]!.path === f.path)} to={picked?.path === f.path ? picked : null} {...shared} onAsk={(lines, question) => (page?.on && page.close(), shared.onAsk(lines, question))} />
          ))}
        </div>
      </div>
    </div>
  );
}

type To = { place: CodePlace | null; n: number };

function OneFile({ file, usual, talks, to, ...shared }: Shared & { file: PullFile; usual: boolean; talks: PullRemark[][]; to: To | null }) {
  const { look, review, onOpen } = shared;
  const [isOpen, setOpen] = useState(usual || to !== null);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(to !== null);
  const [isWhole, setWhole] = useState(false);
  const [sides, setSides] = useState(false);
  useEffect(() => {
    if (!el || near) return;
    const watcher = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setNear(true), { rootMargin: "600px" });
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [el, near]);
  useEffect(() => {
    if (!to || !el) return;
    setOpen(true);
    setNear(true);
    if (to.place === null) el.scrollIntoView({ block: "start", container: "nearest" } as ScrollIntoViewOptions);
  }, [to, el]);
  const drafts = look.drafts.filter((d) => d.path === file.path);
  const found = review?.comments.filter((c) => c.path === file.path) ?? [];
  const n = talks.length + drafts.length + found.length;
  const slash = file.path.lastIndexOf("/") + 1;
  return (
    <section ref={setEl} aria-label={file.path} className="scroll-mt-0 rounded-lg border border-line">
      <h3 className={`sticky top-0 z-[5] flex min-h-9 items-center gap-2.5 bg-raised pr-1.5 pl-3 ${isOpen ? "rounded-t-lg border-b border-line" : "rounded-lg"}`}>
        <button type="button" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)} title={file.from ? `${file.from} is now ${file.path}` : file.path} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left text-sm">
          <Icon name={isOpen ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
          <FileKind path={file.path} />
          <span className="truncate font-medium">
            {file.path.slice(slash)}
            {slash > 0 && <span className="pl-2 text-xs font-normal text-quiet">{file.path.slice(0, slash - 1)}</span>}
          </span>
        </button>
        {n > 0 && !isOpen && <span className="shrink-0 text-xs text-ask">{many(n, "comment")}</span>}
        {KIND[file.kind] && <span className={`shrink-0 text-xs ${file.kind === "deleted" ? "text-bad" : "text-quiet"}`}>{KIND[file.kind]}</span>}
        <PlusMinus plus={file.plus} minus={file.minus} />
        {file.state === "lines" && file.kind !== "new" && file.kind !== "deleted" && (
          <>
            <WholeButton on={isWhole} set={(on) => (setWhole(on), setOpen(true))} />
            <IconButton icon="split" label={sides ? "Show the changes in one column" : "Show before and after side by side"} aria-pressed={sides} className={sides ? "bg-picked text-ink" : ""} onClick={() => (setSides(!sides), setOpen(true))} />
          </>
        )}
        {onOpen && file.kind !== "deleted" && <IconButton icon="code" label={`Open ${file.path.slice(slash)} in Code to change it`} onClick={() => onOpen(file.path, null)} />}
      </h3>
      {isOpen && file.from && (
        <p className="border-b border-line px-4 py-2 text-sm text-quiet [overflow-wrap:anywhere]">
          It was <span className="font-mono">{file.from}</span> before.
        </p>
      )}
      {isOpen && (near ? <Lines file={file} talks={talks} drafts={drafts} found={found} to={to} isWhole={isWhole} sides={sides} {...shared} /> : <div className="font-mono text-sm leading-[1.75]" style={{ height: `calc(${file.rows} * 1.75em + 16px)` }} />)}
    </section>
  );
}

const why = (file: PullFile, state: Exclude<PullFile["state"], "lines">): string => {
  if (state === "same") return file.kind === "new" || file.kind === "deleted" ? "This file is empty." : file.kind === "moved" ? "Only its name changed." : "Its lines are the same. Only how it is stored changed.";
  return state === "huge" ? "GitHub does not show the changes of this file, because they are too long. Open the pull request on GitHub, or open the code." : NOT_SHOWN[state];
};

function Lines({ file, talks, drafts, found, to, isWhole, sides, look, review, author, closed, onAsk, onChange, onOpen }: Shared & { file: PullFile; talks: PullRemark[][]; drafts: PullLook["drafts"]; found: ReviewComment[]; to: To | null; isWhole: boolean; /** Before and after beside each other. */ sides: boolean }) {
  const which = { headSha: look.shown!.headSha, path: file.path };
  const { client } = look;
  const { data, error, refresh } = useAnswer(client, look.of ? "pull.file" : "reviews.file", look.of ? { ...look.of, ...which } : { key: look.key, ...which }, []);
  const stamp = JSON.stringify([look.of ?? look.key, which]);
  const folding = useFolding(data?.state === "lines" ? data.lines : null, stamp, isWhole || sides, async () => {
    const all = await (look.of ? client.request("pull.file", { ...look.of, ...which, whole: true }) : client.request("reviews.file", { key: look.key, ...which, whole: true }));
    return all.state === "lines" ? { stamp, lines: all.lines } : null;
  });
  const box = useRef<HTMLDivElement>(null);
  const { lines, whole } = folding;
  const texts = useMemo(() => (sides && whole ? bothTexts(whole) : null), [sides, whole]);
  const pieces = useMemo(() => (lines ? coloured(lines, file.path) : []), [lines, file.path]);
  /** The marked rows. While the mouse is still down nothing is written yet. */
  const [marked, setMarked] = useState<{ one: number; other: number; writing: boolean } | null>(null);
  const pressed = useRef(false);
  // More or fewer lines are shown: the marks stay on theirs.
  const was = useRef(lines);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = lines;
    if (!before || !lines || before === lines) return;
    setMarked((m) => {
      if (!m) return m;
      const [one, other] = [sameRow(before, lines, m.one), sameRow(before, lines, m.other)];
      return one < 0 || other < 0 ? null : { ...m, one, other };
    });
  }, [lines]);
  // Here and not in the card: it moves to another line when one more is taken, and what was typed must come along.
  const [text, setText] = useState("");
  const [id, setId] = useState(() => crypto.randomUUID());

  const aim = lines && to?.place ? (rowsOf(lines, to.place)?.[1] ?? rowOf(lines, to.place.line)) : -1;
  const isThere = lines !== null;
  /** Gone to already: more lines above it must not lead there again. */
  const went = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (aim < 0 || went.current === to!.n) return;
    // Files above it may still be loading and get their real height a moment later.
    const go = () => box.current?.querySelector(`[data-row="${aim}"]`)?.scrollIntoView({ block: "center", container: "nearest" } as ScrollIntoViewOptions);
    go();
    const again = setTimeout(() => (go(), (went.current = to!.n)), 400);
    return () => clearTimeout(again);
  }, [aim, to?.n, isThere]);

  const at = useMemo(() => {
    const out = new Map<number, ReactNode[]>();
    if (!lines) return out;
    const put = (place: CodePlace | null, card: ReactNode) => {
      const row = place ? (rowsOf(lines, place)?.[1] ?? -1) : -1;
      out.set(row, [...(out.get(row) ?? []), card]);
    };
    const lostNote = (place: CodePlace | null, was: string) => (place && rowsOf(lines, place) ? null : <p className="pb-1 text-sm text-quiet">{place ? `On ${placeWords(place)}, which is not shown here` : was}</p>);
    for (const t of talks) put(t[0]!.place, <div key={t[0]!.id}>{lostNote(t[0]!.place, "On lines that changed since")}<RemarkCard look={look} talk={t} /></div>);
    for (const c of found) {
      const place = look.found[c.id] ?? null;
      put(place, <div key={`found ${c.id}`}>{lostNote(place, `It was on line ${c.line}`)}<FoundCard look={look} review={review!.id} comment={c} sent={!review!.without.includes(c.id)} onSend={(on) => review!.setWithout(on ? review!.without.filter((id) => id !== c.id) : [...review!.without, c.id])} asked={review!.asked.includes(c.id)} /></div>);
    }
    for (const d of drafts) put(d.place, <div key={d.id}>{lostNote(d.place, `The lines you wrote about are gone, so it can’t be sent on a line. It was ${placeWords(d.was)}:`)}{d.place === null && <pre className="overflow-x-auto px-1 py-1 font-mono text-xs text-quiet">{d.code}</pre>}<DraftCard look={look} draft={d} closed={closed} /></div>);
    return out;
  }, [lines, talks, found, drafts, look, review, closed]);

  if (!data) {
    return error ? (
      <div className="flex flex-col items-start gap-2 px-4 py-3">
        <ErrorText>{error}</ErrorText>
        <Button onClick={refresh}>Try again</Button>
      </div>
    ) : (
      <Bones className="px-4 py-3" />
    );
  }
  if (data.state !== "lines") {
    return (
      <div className="flex flex-col gap-2 px-4 py-3">
        <p className="text-sm text-quiet">{why(file, data.state)}</p>
        {talks.map((t) => (
          <RemarkCard key={t[0]!.id} look={look} talk={t} />
        ))}
        {drafts.map((d) => (
          <DraftCard key={d.id} look={look} draft={d} closed={closed} />
        ))}
      </div>
    );
  }
  if (texts)
    return (
      <>
        <TwoSides path={file.path} {...texts} all={isWhole} />
        {at.size > 0 && <p className="border-t border-line px-4 py-2 text-sm text-quiet">Comments stand on the lines when the changes are in one column.</p>}
      </>
    );
  const shown = lines!;
  const place = marked ? placeOf(shown, marked.one, marked.other) : null;
  const rows = place && rowsOf(shown, place);
  /** GitHub takes comments only there. */
  const near = place && rowsOf(data.lines, place);
  const mayComment = near !== null && !data.lines.slice(...near).some((l) => l.kind === "gap");
  const rowAt = (e: PointerEvent) => {
    const row = (e.target as Element).closest<HTMLElement>("[data-row]");
    return row && box.current?.contains(row) && !(e.target as Element).closest("[data-cards]") ? Number(row.dataset.row) : null;
  };
  const down = (e: PointerEvent) => {
    const row = rowAt(e);
    if (e.pointerType !== "mouse" || e.button !== 0 || e.shiftKey || row === null || !(e.target as Element).closest("button")) return;
    pressed.current = true;
    setMarked({ one: row, other: row, writing: false });
    const done = () => {
      pressed.current = false;
      setMarked((m) => m && { ...m, writing: true });
    };
    addEventListener("pointerup", done, { once: true });
  };
  const over = (e: PointerEvent) => {
    const row = pressed.current ? rowAt(e) : null;
    if (row !== null && shown[row]!.kind !== "gap") setMarked((m) => (m && !m.writing ? { ...m, other: row } : { one: row, other: row, writing: false }));
  };
  const press = (line: DiffLine, more: boolean) => {
    const row = shown.indexOf(line);
    setMarked((m) => (m && more ? { ...m, other: row, writing: true } : m && m.one !== m.other && !m.writing ? m : { one: row, other: row, writing: true }));
  };
  const wider = (by: 1 | -1) => {
    const next = (by < 0 ? rows![0] : rows![1]) + by;
    return shown[next] === undefined || shown[next].kind === "gap" ? null : () => setMarked({ one: by < 0 ? rows![1] : rows![0], other: next, writing: true });
  };
  return (
    <>
      {at.has(-1) && <div className="flex flex-col gap-2 border-b border-line px-4 py-3">{at.get(-1)}</div>}
      <FoldError>{folding.error}</FoldError>
      <OfGaps value={folding.gaps}>
      <div ref={box} onPointerDown={down} onPointerOver={over} className="@container overflow-x-auto py-2 font-mono text-sm leading-[1.75]">
        <div className="w-max min-w-full">
          {shown.map((l, i) => (
            <LineRow key={i} i={i} line={l} pieces={pieces[i]!} gap={l.kind === "gap" ? i : undefined} marked={(rows !== null && i >= rows[0] && i <= rows[1]) || i === aim} onNumber={press}>
              {(at.has(i) || (marked?.writing && rows?.[1] === i)) && (
                <div data-cards className="sticky left-0 flex w-[min(100cqw,40rem)] flex-col gap-2 px-3 py-2 font-sans text-base sm:px-4">
                  {at.get(i)}
                  {marked?.writing && place && rows?.[1] === i && (
                    <WriteCard
                      look={look}
                      path={file.path}
                      place={place}
                      id={id}
                      text={text}
                      setText={setText}
                      author={author}
                      closed={closed}
                      far={!mayComment}
                      above={wider(-1)}
                      below={wider(1)}
                      onAsk={() => onAsk({ path: file.path, place, code: codeAt(shown, place) }, text.trim())}
                      onChange={onChange && ((wish) => onChange({ path: file.path, place, code: codeAt(shown, place) }, wish))}
                      onClose={() => setMarked(null)}
                      onKept={() => {
                        setMarked(null);
                        setText("");
                        setId(crypto.randomUUID());
                      }}
                    />
                  )}
                </div>
              )}
            </LineRow>
          ))}
        </div>
      </div>
      </OfGaps>
      {data.more > 0 && !whole && <p className="border-t border-line px-4 py-2 text-sm text-quiet">{data.more.toLocaleString("en")} more lines are not shown, because the file is too long. Look at them on GitHub{onOpen && ", or open the code"}.</p>}
    </>
  );
}

const LineRow = memo(
  ({ i, line, pieces, gap, marked, onNumber, children }: { i: number; line: DiffLine; pieces: readonly Piece[]; gap: number | undefined; marked: boolean; onNumber: (line: DiffLine, more: boolean) => void; children: ReactNode }) => (
    <div data-row={i}>
      <Line line={line} pieces={pieces} gap={gap} marked={marked} onNumber={onNumber} />
      {children}
    </div>
  ),
  // What a press does depends only on the rows, and they come with a new line.
  (a, b) => a.line === b.line && a.i === b.i && a.marked === b.marked && !a.children && !b.children,
);

/** For the marked lines: write a comment, ask an agent, or let one change them. */
function WriteCard({ look, path, place, id, text, setText, author, closed: isClosed, far, above, below, onAsk, onChange, onClose, onKept }: { look: PullLook; path: string; place: CodePlace; id: string; text: string; setText: (text: string) => void; author: string; closed: boolean; /** Not one of the changed lines, nor right beside them. */ far: boolean; /** One line more. Null = the piece ends there. */ above: (() => void) | null; below: (() => void) | null; onAsk: () => void; onChange: ((wish: string) => void) | null; onClose: () => void; onKept: () => void }) {
  const { client, key, shown } = look;
  const closed = isClosed || far;
  const save = useOnce();
  const off = text.trim() === "" || save.busy;
  const keep = (now: boolean) => {
    if (off) return;
    save.run(async (commandId) => {
      const headSha = shown!.headSha;
      await client.request("reviews.write", { key, headSha, id, path, place, text });
      if (now) {
        await client.request("reviews.sendOne", { key, headSha, id, commandId });
        look.readRemarks();
      }
      onKept();
    });
  };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-edge bg-card p-2.5 text-ink">
      <div className="flex items-center gap-0.5">
        <p className="min-w-0 flex-1 truncate pl-1 text-sm text-quiet first-letter:uppercase">{placeWords(place)}</p>
        <IconButton icon="up" label="Also the line above" disabled={!above} onClick={() => above?.()} />
        <IconButton icon="arrowDown" label="Also the line below" disabled={!below} onClick={() => below?.()} />
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <textarea aria-label={`Comment on ${placeWords(place)}`} autoFocus rows={2} value={text} placeholder={look.of ? "Your question about these lines" : `Write to ${author}, or say what an agent should do`} onChange={(e) => setText(e.target.value)} onKeyDown={keysFor(onClose, () => keep(false))} className={AREA} />
      <ErrorText>{save.error}</ErrorText>
      <div className="flex flex-wrap items-center gap-1.5">
        {!closed && (
          <>
            <Button look="main" disabled={off} onClick={() => keep(false)}>
              Add comment
            </Button>
            <Button disabled={off} onClick={() => keep(true)}>
              Send it now
            </Button>
          </>
        )}
        <span className="flex flex-wrap gap-0.5 sm:ml-auto">
          <Button look="quiet" className="px-2!" onClick={onAsk}>
            Ask about this
          </Button>
          {onChange && (
            <Button look="quiet" className="px-2!" onClick={() => onChange(text)}>
              Let the agent change this
            </Button>
          )}
        </span>
      </div>
      {far && !isClosed && <p className="pl-1 text-xs text-quiet">GitHub takes comments only on changed lines and the few around them. You can still ask an agent about this one.</p>}
      {!closed && <p className="pl-1 text-xs text-quiet">“Add comment” keeps it here until you send your answer. Nobody sees it before.</p>}
    </div>
  );
}
