import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MethodResult } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useConnection } from "../hooks.ts";
import { Bar, Find, SMALL } from "./parts.tsx";

const KEEP = 20_000;
const LINE = 19;
interface Row {
  n: number;
  text: string;
}

/** A log as it is written. `about` = what it is of: another one starts anew. */
export function LogView({ client, about, start, name, shown: look, children }: { client: WsClient; about: string; start: () => Promise<MethodResult<"servers.logs">>; /** Of the file it can be saved as. */ name: string; /** A line as it is drawn; saved and searched it is whole. */ shown?: (line: string) => string; /** More to choose, before the search. */ children?: ReactNode }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [round, setRound] = useState(0);
  const [end, setEnd] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [view, setView] = useState({ top: 0, height: 600 });
  const box = useRef<HTMLDivElement>(null);
  const starter = useRef(start);
  starter.current = start;
  const connected = useConnection(client) === "open";

  useEffect(() => {
    if (!connected) return;
    let gone = false;
    let logId: string | null = null;
    setRows([]);
    setOver(null);
    setError(null);
    void (async () => {
      try {
        ({ logId } = await starter.current());
        for (let from = 0; !gone; ) {
          const r = await client.request("servers.readLog", { logId, from });
          if (gone) break;
          const at = r.next - r.lines.length;
          from = r.next;
          if (r.lines.length > 0) setRows((old) => [...old, ...r.lines.map((text, i) => ({ n: at + i, text }))].slice(-KEEP));
          if (r.over !== null) {
            setOver(r.over);
            break;
          }
        }
      } catch (err) {
        if (!gone) setError(plainError(err));
      }
      if (gone && logId) client.request("servers.endLog", { logId }).catch(() => {});
    })();
    return () => {
      gone = true;
    };
  }, [client, about, round, connected]);

  const asked = find.trim().toLowerCase();
  const shown = useMemo(() => (asked === "" ? rows : rows.filter((r) => r.text.toLowerCase().includes(asked))), [rows, asked]);
  useEffect(() => {
    if (end && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown, end, wrap]);
  useEffect(() => {
    const watcher = new ResizeObserver(([e]) => setView((v) => ({ ...v, height: e!.contentRect.height })));
    watcher.observe(box.current!);
    return () => watcher.disconnect();
  }, []);
  const save = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`${shown.map((r) => r.text).join("\n")}\n`], { type: "text/plain" }));
    a.download = `${name.replace(/[^\w.-]+/g, "-")}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  // Wrapped lines have no height that is known before, so then only the last ones are drawn.
  const first = wrap ? Math.max(0, shown.length - 1_500) : Math.max(0, Math.floor(view.top / LINE) - 20);
  const seen = shown.slice(first, wrap ? undefined : first + Math.ceil(view.height / LINE) + 40);
  const mark = (line: string) => {
    const text = look?.(line) ?? line;
    const i = asked === "" ? -1 : text.toLowerCase().indexOf(asked);
    return i < 0 ? text : <>{text.slice(0, i)}<mark className="rounded-sm bg-ask/30 text-ink">{text.slice(i, i + asked.length)}</mark>{text.slice(i + asked.length)}</>;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        {children}
        <Find label="Only lines with" value={find} onChange={setFind} className="min-w-28 flex-1" />
        <Button look="quiet" className={SMALL} aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          {wrap ? "Long lines" : "Wrap lines"}
        </Button>
        <Button look="quiet" className={SMALL} disabled={shown.length === 0} onClick={save}>
          Download
        </Button>
      </Bar>
      <div className="relative min-h-0 flex-1">
        <div
          ref={box}
          tabIndex={0}
          aria-label={`Log of ${name}`}
          onScroll={(e) => {
            const el = e.currentTarget;
            setView((v) => ({ ...v, top: el.scrollTop }));
            setEnd(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
          }}
          className="absolute inset-0 overflow-auto px-3 py-2 font-mono text-xs outline-none"
        >
          {wrap ? (
            seen.map((r) => <div key={r.n} className="leading-[19px] whitespace-pre-wrap [overflow-wrap:anywhere]">{mark(r.text) || " "}</div>)
          ) : (
            <div style={{ height: shown.length * LINE }}>
              <div className="w-max min-w-full" style={{ transform: `translateY(${first * LINE}px)` }}>
                {seen.map((r) => (
                  <div key={r.n} className="leading-[19px] whitespace-pre" style={{ height: LINE }}>
                    {mark(r.text)}
                  </div>
                ))}
              </div>
            </div>
          )}
          {shown.length === 0 && !error && over === null && <p className="font-sans text-sm text-quiet">{rows.length > 0 ? "No line has this in it." : "Nothing is written yet. New lines come by themselves."}</p>}
        </div>
        {!end && (
          <Button className={`${SMALL} absolute right-4 bottom-3 shadow-float`} onClick={() => setEnd(true)}>
            To the newest
          </Button>
        )}
      </div>
      {(over !== null || error) && (
        <div className="flex items-center gap-3 border-t border-line px-3 py-1.5 text-sm">
          <div className="flex-1">{error ? <ErrorText>{error}</ErrorText> : <p className={over ? "text-ask" : "text-quiet"}>{over || "The end. Nothing more is written."}</p>}</div>
          <Button className={SMALL} onClick={() => setRound((n) => n + 1)}>
            Start again
          </Button>
        </div>
      )}
    </div>
  );
}
