import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { TextQuery, TextSearch } from "../../../../shared/protocol.ts";
import { isAbout } from "../../logic/asking.ts";
import type { Desk } from "../../logic/desk.ts";
import { plainError } from "../../logic/errors.ts";
import { foundLines, toReplace, type FoundLine } from "../../logic/found.ts";
import { folderOf, nameOf, onScreen } from "../../logic/tree.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText } from "../bits.tsx";
import { useConnection } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { FileKind } from "./FileKind.tsx";

const ROW = matchMedia("(pointer: coarse)").matches ? 36 : 24;
const EMPTY: TextQuery = { words: "", matchCase: false, wholeWord: false, isPattern: false, only: "", not: "" };
/** This page, for the server: its next search ends the one before. */
const ME = crypto.randomUUID();
const FIELD = "field h-8 w-full text-sm";

/** Search in all files, and replace. `ask` = the words that were marked when the keys for it were pressed. */
export function Search({ client, threadId, desk, unsaved, locked, visible, ask, open, say }: { client: WsClient; threadId: string; desk: Desk; unsaved: ReadonlySet<string>; locked: boolean; visible: boolean; ask: { words: string } | null; open: (path: string, line: number, mark: { column: number; length: number }) => void; say: (words: string, bad?: boolean) => void }) {
  const [query, setQuery] = useState(EMPTY);
  const [instead, setInstead] = useState("");
  const [places, setPlaces] = useState(false);
  const [found, setFound] = useState<{ of: TextQuery; result: TextSearch } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [back, setBack] = useState<string | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [seen, setSeen] = useState({ top: 0, height: 800 });
  const connected = useConnection(client) === "open";
  const box = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const turn = useRef(0);

  useEffect(() => {
    if (!ask) return;
    if (ask.words !== "") setQuery((q) => ({ ...q, words: ask.words, isPattern: false }));
    requestAnimationFrame(() => box.current?.select());
  }, [ask]);

  const look = async (of: TextQuery): Promise<TextSearch | null> => {
    const mine = ++turn.current;
    if (of.words === "") {
      setFound(null);
      setError(null);
      setBusy(false);
      return null;
    }
    setBusy(true);
    try {
      const result = await client.request("code.search", { threadId, by: `${ME}:${threadId}`, query: of, unsaved: desk.unsavedTexts() });
      if (turn.current !== mine) return null;
      setFound({ of, result });
      setError(null);
      return result;
    } catch (err) {
      if (turn.current === mine) {
        setError(plainError(err));
        setFound(null);
      }
      return null;
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  };
  const looking = useRef(look);
  looking.current = look;
  useEffect(() => {
    if (!visible || !connected) return;
    setLeft(new Set());
    const timer = setTimeout(() => void looking.current(query), 250);
    return () => clearTimeout(timer);
  }, [query, connected, visible]);
  // The files changed: the results too. Not at every letter.
  const unsavedKey = [...unsaved].join("\n");
  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout>;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void looking.current(query), 600);
    };
    const off = client.onChanged((what, chats) => isAbout(what, chats, ["files"], threadId) && later());
    later();
    return () => (off(), clearTimeout(timer));
  }, [client, threadId, query, visible, unsavedKey]);

  const lines = useMemo(() => (found ? foundLines(found.result, folded, left) : []), [found, folded, left]);
  const files = lines.filter((l) => l.kind === "file");
  const count = files.reduce((n, l) => n + (l.kind === "file" ? l.count : 0), 0);

  /** `only` = one file or one match; null = everything in the list. */
  const replace = async (only: string | null) => {
    if (!found || replacing) return;
    setReplacing(true);
    try {
      let { result } = found;
      if (result.files.some((f) => f.version === null)) {
        await desk.saveAll();
        const again = await look(found.of);
        if (!again || again.files.some((f) => f.version === null)) return say("Some of these files could not be saved, so nothing was replaced. Save them first.", true);
        result = again;
      }
      const done = await client.request("code.replace", { threadId, by: `${ME}:${threadId}`, query: found.of, text: instead, files: toReplace(result, left, only) });
      setBack(done.back);
      const did = done.count === 0 ? "Nothing was replaced." : `Replaced ${done.count.toLocaleString("en")} ${done.count === 1 ? "place" : "places"} in ${done.files} ${done.files === 1 ? "file" : "files"}.`;
      const [first] = done.left;
      say(first ? `${did} Left as ${done.left.length === 1 ? "it is" : "they are"}: ${done.left.map((l) => nameOf(l.path)).slice(0, 5).join(", ")}${done.left.length > 5 ? " and more" : ""}. ${first.why}` : did, first !== undefined);
      await look(found.of);
    } catch (err) {
      say(plainError(err), true);
    } finally {
      setReplacing(false);
    }
  };
  const takeBack = async () => {
    if (back === null || replacing) return;
    setReplacing(true);
    try {
      const r = await client.request("code.replaceBack", { threadId, back });
      setBack(null);
      say(`${r.files} ${r.files === 1 ? "file is" : "files are"} as before.${r.left.length > 0 ? ` Left as ${r.left.length === 1 ? "it is" : "they are"}, because of later changes: ${r.left.map((l) => nameOf(l.path)).join(", ")}.` : ""}`, r.left.length > 0);
    } catch (err) {
      setBack(null);
      say(plainError(err), true);
    } finally {
      setReplacing(false);
    }
  };

  const flip = <T,>(set: ReadonlySet<T>, one: T) => {
    const next = new Set(set);
    if (!next.delete(one)) next.add(one);
    return next;
  };
  const use = (l: FoundLine) => {
    setPicked(l.key);
    if (l.kind === "file") setFolded(flip(folded, l.key));
    else open(l.file.path, l.match.line, { column: l.match.column, length: l.match.length });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const at = lines.findIndex((l) => l.key === picked);
    const go = (i: number) => {
      const next = Math.max(0, Math.min(lines.length - 1, i));
      const l = lines[next];
      if (!l) return;
      setPicked(l.key);
      const el = area.current!;
      if (next * ROW < el.scrollTop) el.scrollTop = next * ROW;
      else if ((next + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (next + 1) * ROW - el.clientHeight;
      if (l.kind === "match") use(l);
    };
    const now = lines[at];
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if ((e.key === "Enter" || e.key === " ") && now) use(now);
    else if (e.key === "Delete" && now) setLeft(flip(left, now.key));
    else return;
    e.preventDefault();
  };
  const [first, last] = onScreen(lines.length, ROW, seen.top, seen.height);
  const option = (key: "matchCase" | "wholeWord" | "isPattern", sign: string, label: string) => (
    <button type="button" aria-pressed={query[key]} aria-label={label} title={label} onClick={() => setQuery({ ...query, [key]: !query[key] })} className={`h-6 min-w-6 rounded-md px-1 font-mono text-xs ${query[key] ? "bg-picked text-ink" : "text-quiet hover:bg-hover hover:text-ink"}`}>
      {sign}
    </button>
  );
  const { result } = found ?? {};
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <h2 className="flex h-9 shrink-0 items-center pl-3 text-sm font-medium">Search</h2>
      <div className="flex flex-col gap-1.5 px-2.5 pb-2">
        <div className="relative">
          <input ref={box} aria-label="Search in all files" placeholder="Search in all files" value={query.words} spellCheck={false} onChange={(e) => setQuery({ ...query, words: e.target.value })} onKeyDown={(e) => e.key === "Enter" && void look(query)} className={`${FIELD} pr-[84px]!`} />
          <div className="absolute inset-y-0 right-1 flex items-center gap-px">
            {option("matchCase", "Aa", "Capital letters count")}
            {option("wholeWord", "ab", "Whole words only")}
            {option("isPattern", ".*", "Pattern (regular expression)")}
          </div>
        </div>
        {!locked && (
          <div className="flex gap-1.5">
            <input aria-label="Replace with" placeholder="Replace with" value={instead} spellCheck={false} onChange={(e) => setInstead(e.target.value)} className={FIELD} />
            <Button className="px-2.5! text-xs!" disabled={count === 0 || replacing || busy || !connected} onClick={() => void replace(null)}>
              {replacing ? "Replacing…" : "Replace all"}
            </Button>
          </div>
        )}
        <button type="button" aria-expanded={places} onClick={() => setPlaces(!places)} className="flex items-center gap-1 self-start py-0.5 text-xs text-quiet hover:text-ink">
          <Icon name={places ? "down" : "right"} size={12} />
          Only in some files{!places && (query.only || query.not) ? " (on)" : ""}
        </button>
        {places && (
          <>
            <input aria-label="Only in these files" placeholder="Only these: src, *.ts" value={query.only} spellCheck={false} autoCapitalize="off" onChange={(e) => setQuery({ ...query, only: e.target.value })} className={FIELD} />
            <input aria-label="Not in these files" placeholder="Not these: *.test.ts, docs" value={query.not} spellCheck={false} autoCapitalize="off" onChange={(e) => setQuery({ ...query, not: e.target.value })} className={FIELD} />
          </>
        )}
        <div aria-live="polite" className="flex flex-wrap items-center gap-x-2 text-xs text-quiet">
          {error ? (
            <ErrorText>{error}</ErrorText>
          ) : busy && !result ? (
            "Searching…"
          ) : result ? (
            <span>
              {count === 0 ? "Nothing found" : `${count.toLocaleString("en")}${result.more ? " and more" : ""} in ${files.length} ${files.length === 1 ? "file" : "files"}`}
              {result.more && ". Type more to see fewer."}
              {result.big > 0 && ` ${result.big} very big ${result.big === 1 ? "file was" : "files were"} not searched.`}
            </span>
          ) : (
            "Files that may hold passwords are not searched."
          )}
          {back !== null && (
            <button type="button" disabled={replacing} onClick={() => void takeBack()} className="text-accent underline-offset-2 hover:underline">
              Take the replacing back
            </button>
          )}
        </div>
      </div>
      <div ref={area} role="listbox" aria-label="What was found" aria-activedescendant={picked === null ? undefined : `found:${picked}`} tabIndex={0} onKeyDown={onKeyDown} onScroll={(e) => setSeen({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })} className="min-h-0 flex-1 overflow-y-auto border-t border-line px-1.5 py-1.5 outline-none">
        <div style={{ height: lines.length * ROW }}>
          <div style={{ transform: `translateY(${first * ROW}px)` }}>
            {lines.slice(first, last).map((l) => (
              <div key={l.key} id={`found:${l.key}`} role="option" aria-selected={picked === l.key} onClick={() => use(l)} title={l.kind === "file" ? l.file.path : `${l.file.path}, line ${l.match.line}`} style={{ height: ROW }} className={`group flex cursor-pointer items-center gap-1.5 rounded-sm pr-1 text-sm ${l.kind === "match" ? "pl-7" : "pl-1.5"} ${picked === l.key ? "bg-picked" : "hover:bg-hover"}`}>
                {l.kind === "file" ? (
                  <>
                    <Icon name={l.open ? "down" : "right"} size={12} className="shrink-0 text-quiet" />
                    <FileKind path={l.file.path} />
                    <span className="shrink-0 truncate">{nameOf(l.file.path)}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-quiet">{folderOf(l.file.path)}</span>
                  </>
                ) : (
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">
                    {l.match.before.length > 24 ? `…${l.match.before.slice(-22)}` : l.match.before}
                    {!locked && instead !== "" && !query.isPattern ? (
                      <>
                        <del className="bg-removed text-removed-ink">{l.match.match}</del>
                        <ins className="bg-added text-added-ink no-underline">{instead}</ins>
                      </>
                    ) : (
                      <mark className="rounded-sm bg-ask/30 text-ink">{l.match.match}</mark>
                    )}
                    {l.match.after}
                  </span>
                )}
                {l.kind === "file" && <span className="shrink-0 px-1 text-xs text-quiet tabular-nums group-hover:hidden">{l.count}</span>}
                <span className="hidden shrink-0 group-hover:flex pointer-coarse:flex">
                  {!locked && (
                    <button type="button" tabIndex={-1} aria-label={l.kind === "file" ? "Replace in this file" : "Replace this one"} title={l.kind === "file" ? "Replace in this file" : "Replace this one"} disabled={replacing} onClick={(e) => (e.stopPropagation(), void replace(l.key))} className="flex size-6 items-center justify-center rounded-md text-quiet hover:text-ink">
                      <Icon name="check" size={13} />
                    </button>
                  )}
                  <button type="button" tabIndex={-1} aria-label="Take out of this list" title="Take out of this list" onClick={(e) => (e.stopPropagation(), setLeft(flip(left, l.key)))} className="flex size-6 items-center justify-center rounded-md text-quiet hover:text-ink">
                    <Icon name="close" size={13} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
