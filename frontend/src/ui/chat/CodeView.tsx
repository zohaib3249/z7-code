import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Highlighted, type TokenKind } from "../../logic/highlight.ts";

const ROW = 22;
const SPARE = 20;
const MAX_LETTERS = 5000;
const COLOUR: Record<TokenKind, string> = { comment: "text-quiet italic", string: "text-added-ink", number: "text-ask", keyword: "text-violet", type: "text-accent", call: "text-accent", tag: "text-teal", attribute: "text-accent", heading: "font-medium", plain: "" };

export interface Marked {
  from: number;
  to: number;
}

/** Code with colours and line numbers. Only the rows on the screen exist, so a long file stays quick. */
export function CodeView({ text, path, marked, onMark, goTo }: { text: string; path: string; marked: Marked | null; onMark: (marked: Marked | null) => void; /** A new object goes there again. */ goTo: { line: number } | null }) {
  const code = useMemo(() => new Highlighted(text, path), [text, path]);
  const area = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ top: 0, height: 800 });
  const count = code.lines.length;
  useLayoutEffect(() => {
    const el = area.current!;
    const look = () => setSeen({ top: el.scrollTop, height: el.clientHeight });
    const watcher = new ResizeObserver(look);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  useEffect(() => {
    if (goTo) area.current!.scrollTop = Math.max(0, (goTo.line - 1) * ROW - area.current!.clientHeight / 3);
  }, [goTo]);
  const first = Math.max(0, Math.min(count - 1, Math.floor(seen.top / ROW)) - SPARE);
  const last = Math.min(count, Math.ceil((seen.top + seen.height) / ROW) + SPARE);
  const digits = String(count).length;
  const rows = [];
  for (let i = first; i < last; i++) {
    const n = i + 1;
    const on = marked !== null && n >= marked.from && n <= marked.to;
    const line = code.lines[i]!;
    rows.push(
      <div key={i} className={`flex h-[22px] items-center gap-3.5 pr-4 whitespace-pre ${on ? "bg-picked" : ""}`}>
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Mark line ${n}`}
          title="Mark this line. Hold Shift for several"
          onClick={(e) => {
            if (e.shiftKey && marked) onMark({ from: Math.min(marked.from, n), to: Math.max(marked.from, n) });
            else onMark(on && marked.from === marked.to ? null : { from: n, to: n });
          }}
          style={{ width: `${digits + 3}ch` }}
          className={`sticky left-0 h-full shrink-0 bg-page text-right select-none hover:text-ink ${on ? "text-ask" : "text-quiet"}`}
        >
          {n}
        </button>
        <span>
          {line.length > MAX_LETTERS ? (
            <>
              {line.slice(0, MAX_LETTERS)}
              <span className="text-quiet"> … {(line.length - MAX_LETTERS).toLocaleString("en")} more letters</span>
            </>
          ) : (
            code.tokens(i).map((t, k) => (
              <span key={k} className={COLOUR[t.kind]}>
                {t.text}
              </span>
            ))
          )}
        </span>
      </div>,
    );
  }
  return (
    <div ref={area} tabIndex={0} role="region" aria-label={`Lines of ${path}`} onScroll={(e) => setSeen({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })} className="min-h-0 flex-1 overflow-auto font-mono text-sm focus-visible:outline-offset-[-2px]">
      <div style={{ height: count * ROW }} className="w-max min-w-full">
        <div style={{ transform: `translateY(${first * ROW}px)` }}>{rows}</div>
      </div>
    </div>
  );
}
