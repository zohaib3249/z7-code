import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DiffLine } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { folded, type Gap, gapAt, gapWords, type Range, STEP } from "../../logic/fold.ts";
import { ErrorText, IconButton } from "../bits.tsx";
import { Icon } from "../icons.tsx";

interface Whole<T> {
  stamp: string;
  lines: readonly T[];
}
export interface Folding<T> {
  /** What is drawn now. */
  lines: readonly T[] | null;
  /** All of them, once they were asked for. */
  whole: readonly T[] | null;
  error: string | null;
  /** For `<Gaps>`. */
  gaps: Gaps;
}
interface Gaps {
  busy: boolean;
  of: (row: number) => Gap | null;
  open: (range: Range | null) => void;
}

/**
 * The changes of a file, of which more can be shown. All its lines are asked for with the first press; then gaps open and
 * close right here. `stamp` = which state of the file it is: another one is asked for again. `all` = the whole file.
 */
export function useFolding<T extends DiffLine>(some: readonly T[] | null, stamp: string, all: boolean, load: () => Promise<Whole<T> | null>): Folding<T> {
  const [whole, setWhole] = useState<Whole<T> | null>(null);
  const [opened, setOpened] = useState<readonly Range[]>([]);
  /** Pressed before all lines were here. */
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const get = useRef(load);
  get.current = load;
  const have = whole !== null && whole.stamp === stamp ? whole.lines : null;
  const wants = some !== null && (all || asked || opened.length > 0) && have === null;
  useEffect(() => {
    if (!wants) return;
    let gone = false;
    setError(null);
    get.current().then(
      (found) => !gone && (found ? setWhole(found) : setAsked(false)),
      (err: unknown) => !gone && (setError(plainError(err)), setAsked(false), setOpened([])),
    );
    return () => void (gone = true);
  }, [wants, stamp]);
  const wasAll = useRef(all);
  useEffect(() => {
    // Back from the whole file: only the changes again.
    if (wasAll.current && !all) (setOpened([]), setAsked(false), setError(null));
    wasAll.current = all;
  }, [all]);
  const lines = useMemo(() => (have === null ? some : all ? have : folded(have, opened)), [some, have, all, opened]);
  const last = have?.findLast((l) => l.now !== null)?.now ?? null;
  const open = useCallback((range: Range | null) => {
    setAsked(true);
    if (range) setOpened((o) => [...o, range]);
  }, []);
  const gaps = useMemo(() => ({ busy: wants && error === null, of: (row: number) => (lines ? gapAt(lines, row, last) : null), open }), [wants, error, lines, last, open]);
  return { lines, whole: have, error, gaps };
}

/** The gaps of the file around it can be opened. */
export const OfGaps = createContext<Gaps | null>(null);

/** Lines that are left out: press to see them. Many come in steps from either side, or all at once. */
export function GapLine({ row, words, className }: { row: number; /** When they can't be opened here. */ words: string; className: string }) {
  const gaps = use(OfGaps);
  const gap = gaps?.of(row) ?? null;
  if (!gaps) return <div className={className}>{words}</div>;
  const long = gap !== null && gap.to - gap.from >= STEP * 2;
  const small = "size-6! shrink-0 pointer-coarse:size-10!";
  return (
    <div className={`flex items-center justify-center gap-1 ${className}`}>
      {long && gap.from > 1 && <IconButton icon="arrowDown" label={`Show ${STEP} more lines below what stands above`} className={small} disabled={gaps.busy} onClick={() => gaps.open([gap.from, gap.from + STEP - 1])} />}
      <button type="button" disabled={gaps.busy} title={gap ? "Show these lines" : "Show the lines that are left out"} onClick={() => gaps.open(gap && [gap.from, gap.to])} className="flex min-h-6 items-center gap-1.5 rounded-sm px-2 enabled:hover:bg-hover enabled:hover:text-ink pointer-coarse:min-h-10">
        <Icon name="foldAll" size={12} />
        {gaps.busy ? "Loading…" : gap ? gapWords(gap) : "More lines, not changed"}
      </button>
      {long && <IconButton icon="up" label={`Show ${STEP} more lines above what stands below`} className={small} disabled={gaps.busy} onClick={() => gaps.open([gap.to - STEP + 1, gap.to])} />}
    </div>
  );
}

/** In the head of a file: all its lines, or only what changed. */
export function WholeButton({ on, set, className }: { on: boolean; set: (on: boolean) => void; className?: string }) {
  return <IconButton icon="foldAll" label={on ? "Show only what changed" : "Show the whole file"} aria-pressed={on} className={`${on ? "bg-picked text-ink" : ""} ${className ?? ""}`} onClick={() => set(!on)} />;
}

export const FoldError = ({ children }: { children: string | null }) =>
  children === null ? null : (
    <div className="px-4 py-2 font-sans text-sm">
      <ErrorText>{children}</ErrorText>
    </div>
  );
