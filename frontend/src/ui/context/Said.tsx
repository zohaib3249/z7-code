import { useMemo } from "react";
import { readSaid } from "../../logic/context.ts";

/** What was said, line by line, with who and when. */
export function Said({ text, people, most }: { text: string; people: readonly string[]; /** Show only so many lines. */ most?: number }) {
  const lines = useMemo(() => text.split("\n").slice(0, most).map((l) => readSaid(l, people)), [text, people, most]);
  return (
    <div className="flex flex-col gap-1.5 text-sm leading-relaxed [overflow-wrap:anywhere]">
      {lines.map((l, i) => (
        <p key={i} className={`min-h-[1em] ${l.deep ? "border-l-2 border-line pl-3" : ""}`}>
          {l.time && <span className="mr-2 font-mono text-xs text-quiet">{l.time}</span>}
          {l.who && <span className="mr-1.5 font-medium">{l.who}</span>}
          {l.text}
        </p>
      ))}
    </div>
  );
}
