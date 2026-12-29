import { useEffect, useRef, useState, type ReactNode } from "react";
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../../../../shared/work.ts";
import { pickTerminal, TerminalLine, type LineState, type Socket } from "../../logic/terminal.ts";
import { colour, onTheme } from "../../logic/theme.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, IconButton } from "../bits.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { useAnswer, useConnection } from "../hooks.ts";

const LOW = 120;
const USUAL = 280;
/** For the head of the chat and what is above the terminal. */
const ABOVE = 300;
const FONT = '"Geist Mono Variable", ui-monospace, monospace';

/** The user's own shells in the chat's folder, below everything else of the chat. `shown` = the number of one. */
export function Terminals({ client, threadId, shown, where, alone, asked, locked, show }: { client: WsClient; threadId: string; shown: number; /** Which repo, in a chat with more than one. */ where: ReactNode; /** Nothing else fits on the screen. */ alone: boolean; /** By a click or a key, not by a reload. */ asked: boolean; locked: boolean; show: (term: number | null) => void }) {
  const list = useAnswer(client, "terminal.list", { threadId }, ["terminals"]);
  const connected = useConnection(client) === "open";
  const terminals = list.data?.terminals ?? [];
  const current = pickTerminal(terminals, shown);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<TerminalInfo | null>(null);
  const [opening, setOpening] = useState(false);
  /** Opened once, a terminal stays as it is while another one is looked at. */
  const seen = useRef(new Set<string>());
  if (current) seen.current.add(current.id);
  const [height, setHeight] = useSize("terminal-height", USUAL, LOW, () => innerHeight - ABOVE);
  const panel = useRef<HTMLElement>(null);

  const busy = useRef(false);
  const open = async () => {
    if (busy.current) return;
    busy.current = true;
    setOpening(true);
    setError(null);
    try {
      const { id } = await client.request("terminal.open", { threadId, ...sizeFor(panel.current) });
      const { terminals: now } = await client.request("terminal.list", { threadId });
      list.refresh();
      show(now.find((t) => t.id === id)?.number ?? 1);
    } catch (err) {
      setError(plainError(err));
    } finally {
      busy.current = false;
      setOpening(false);
    }
  };
  // After a reload the page only says that none is left.
  const tried = useRef(false);
  const none = list.data !== null && terminals.length === 0;
  useEffect(() => {
    if (list.data === null || tried.current) return;
    tried.current = true;
    if (none && asked && !locked) void open();
  });

  // "exit" was typed in the last one.
  const ended = useRef(false);
  useEffect(() => {
    if (none && ended.current) show(null);
    if (!none) ended.current = false;
  }, [none, show]);

  const close = async (t: TerminalInfo, sure = false) => {
    setError(null);
    try {
      if (!sure) {
        const now = (await client.request("terminal.list", { threadId })).terminals.find((o) => o.id === t.id);
        if (now?.busy) return setAsking(now);
      }
      await client.request("terminal.close", { threadId, id: t.id });
      list.refresh();
      if (terminals.length === 1) show(null);
    } catch (err) {
      setError(plainError(err));
    }
  };

  return (
    <>
    {!alone && <Divider label="Height of the terminal" size={height} onSize={setHeight} onUsual={() => setHeight(USUAL)} grows="up" />}
    <section ref={panel} aria-label="Terminal" className={`flex min-h-0 flex-col ${alone ? "flex-1" : "shrink-0"}`} style={alone ? undefined : { height }}>
      <header className="flex min-h-9 items-center gap-0.5 border-b border-line px-2">
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 gap-0.5 overflow-x-auto">
          {terminals.map((t) => (
            <span key={t.id} className={`flex shrink-0 items-center rounded-md ${t === current ? "bg-picked" : "text-quiet hover:text-ink"}`}>
              <button type="button" role="tab" aria-selected={t === current} onClick={() => show(t.number)} className="flex min-h-7 items-center gap-1.5 pl-2.5 text-sm">
                {t.busy && <span title="Something runs in it" className="size-1.5 rounded-full bg-good" />}
                {t.over && <span title="It has ended" className="size-1.5 rounded-full bg-bad" />}
                {t.number} <span className="font-mono text-xs">{t.program}</span>
              </button>
              <IconButton icon="close" label={`Close terminal ${t.number}`} onClick={() => void close(t)} className="size-7! [&_svg]:size-3" />
            </span>
          ))}
        </div>
        <IconButton icon="plus" label="Open another terminal" disabled={locked || opening || !connected} onClick={() => void open()} className="size-7!" />
        <span className="min-w-0 flex-1 truncate px-2 text-right text-xs text-quiet">{where}</span>
        <Button look="quiet" className="min-h-7!" onClick={() => show(null)}>
          Hide
        </Button>
      </header>
      {error && (
        <div className="border-b border-line px-4 py-2">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {none && !opening && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
          <p className="text-quiet">{locked ? "This chat is in the archive. Bring it back to use its terminal." : "No terminal is open. They end when you close them or when Z7 Code stops."}</p>
          {!locked && (
            <Button look="main" disabled={!connected} onClick={() => void open()}>
              Open a terminal
            </Button>
          )}
        </div>
      )}
      {list.data === null && <p className="p-4 text-quiet">{list.error ? <ErrorText>{list.error}</ErrorText> : "Loading…"}</p>}
      {terminals
        .filter((t) => seen.current.has(t.id))
        .map((t) => (
          <Shell key={t.id} threadId={threadId} id={t.id} shown={t === current} gone={list.refresh} onEnd={() => (ended.current = true)} />
        ))}
      {asking && (
        <Dialog title={`${asking.program} is still running`} onClose={() => setAsking(null)}>
          <div className="flex flex-col gap-3 p-4">
            <p>Closing this terminal ends it at once.</p>
            <div className="flex justify-end gap-2">
              <Button look="quiet" onClick={() => setAsking(null)}>
                Keep it open
              </Button>
              <Button look="main" onClick={() => (setAsking(null), void close(asking, true))}>
                Close it
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
    </>
  );
}

export interface Hands {
  /** Gives back why it could not. */
  write(text: string, run: boolean): string | null;
  /** The last lines that are in it. */
  read(lines: number): string;
}

/** One of them. `threadId` can also be the key of a program that is set up. */
export function Shell({ threadId, id, shown, gone, onEnd, onSelect, hands, over = "This terminal has ended. You can still read it; close it when you are done." }: { threadId: string; id: string; shown: boolean; gone: () => void; onEnd: () => void; /** The text that is marked in it. */ onSelect?: (text: string) => void; /** Gets what writes into it and reads from it. */ hands?: (hands: Hands | null) => void; /** What it says when it has ended. */ over?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useRef<(() => void) | null>(null);
  const focus = useRef<(() => void) | null>(null);
  const [state, setState] = useState<{ line: LineState; code: number | null }>({ line: "connecting", code: null });
  const tell = useRef({ gone, onEnd, onSelect, hands });
  tell.current = { gone, onEnd, onSelect, hands };

  useEffect(() => {
    // Its own element: it takes over what is in it.
    const el = document.createElement("div");
    el.className = "h-full";
    box.current!.append(el);
    const term = new Terminal({ fontFamily: FONT, fontSize: 13, lineHeight: 1.25, scrollback: 10_000, minimumContrastRatio: 4.5, macOptionIsMeta: false, cursorBlink: true, theme: look() });
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.open(el);
    const line = new TerminalLine(
      {
        write: (data, drawn) => term.write(data, drawn),
        clear: () => term.reset(),
        size: (cols, rows) => term.resize(cols, rows),
      },
      (line, code) => {
        setState({ line, code });
        term.options.disableStdin = line !== "open";
        if (line === "closed") tell.current.gone();
        if (line === "ended") tell.current.onEnd();
      },
      () => new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/terminal?${new URLSearchParams({ chat: threadId, id })}`) as unknown as Socket,
    );
    term.onData((data) => line.type(data));
    term.onSelectionChange(() => tell.current.onSelect?.(term.getSelection()));
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && e.metaKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        term.clear();
        return false;
      }
      return true;
    });
    fit.current = () => {
      if (el.clientWidth === 0) return;
      const size = fitter.proposeDimensions();
      if (size && Number.isFinite(size.cols) && Number.isFinite(size.rows)) line.resize(size.cols, size.rows);
    };
    focus.current = () => term.focus();
    const write: Hands["write"] = (text, run) => {
      if (term.options.disableStdin) return "This terminal is not connected right now. Try again in a moment, or open another one.";
      const words = text.replace(/\s+$/, "");
      // A plain shell takes every line end as Enter.
      if (!run && words.includes("\n") && !term.modes.bracketedPasteMode) return "This terminal would run each line at once, so this can’t be pasted without running it. Press Run instead.";
      term.paste(words);
      if (run) line.type("\r");
      term.focus();
      return null;
    };
    const read: Hands["read"] = (lines) => {
      const { active } = term.buffer;
      const all = Array.from({ length: active.length }, (_, i) => active.getLine(i)?.translateToString(true) ?? "");
      return all.join("\n").trimEnd().split("\n").slice(-lines).join("\n").trim();
    };
    tell.current.hands?.({ write, read });
    const watcher = new ResizeObserver(() => fit.current?.());
    watcher.observe(el);
    // Open on two pages: the one that is used says how big it is.
    term.textarea?.addEventListener("focus", () => fit.current?.());
    void document.fonts.load(`13px ${FONT}`).then(() => {
      term.options.fontFamily = `${FONT}, monospace`;
      fit.current?.();
    });
    const off = onTheme(() => (term.options.theme = look()));
    return () => {
      off();
      tell.current.hands?.(null);
      watcher.disconnect();
      line.stop();
      term.dispose();
      el.remove();
      fit.current = focus.current = null;
    };
  }, [threadId, id]);
  useEffect(() => {
    if (!shown) return;
    fit.current?.();
    focus.current?.();
  }, [shown]);

  return (
    <div className={`${shown ? "flex" : "hidden"} min-h-0 flex-1 flex-col`}>
      {state.line === "lost" && (
        <p role="status" className="border-b border-line px-4 py-1.5 text-sm text-ask">
          The connection was lost. Trying again…
        </p>
      )}
      {state.line === "refused" && (
        <p role="alert" className="border-b border-line px-4 py-1.5 text-sm text-bad">
          This terminal can only be used from the Z7 Code page. Reload the page.
        </p>
      )}
      {state.line === "ended" && (
        <p role="status" className="border-b border-line px-4 py-1.5 text-sm text-quiet">
          {over}
        </p>
      )}
      <div ref={box} className="min-h-0 flex-1 py-2 pl-3" />
    </div>
  );
}

/** What is written before the first drawing should already fit. */
export function sizeFor(panel: Pick<HTMLElement, "clientWidth" | "clientHeight"> | null) {
  const pen = document.createElement("canvas").getContext("2d")!;
  pen.font = `13px ${FONT}`;
  const { clientWidth: width = 700, clientHeight: height = 280 } = panel ?? {};
  return { cols: Math.max(20, Math.floor((width - 26) / pen.measureText("m").width)), rows: Math.max(5, Math.floor((height - 54) / 21)) };
}

function look() {
  const c = colour;
  return {
    background: c("page"),
    foreground: c("ink"),
    cursor: c("accent"),
    cursorAccent: c("page"),
    selectionBackground: c("accent", 0.3),
    black: c("raised"),
    red: c("bad"),
    green: c("good"),
    yellow: c("ask"),
    blue: c("accent"),
    magenta: c("violet"),
    cyan: c("teal"),
    white: c("ink"),
    brightBlack: c("quiet"),
    brightRed: c("bad"),
    brightGreen: c("good"),
    brightYellow: c("ask"),
    brightBlue: c("accent"),
    brightMagenta: c("violet"),
    brightCyan: c("teal"),
    brightWhite: c("ink"),
    scrollbarSliderBackground: c("edge", 0.5),
    scrollbarSliderHoverBackground: c("edge", 0.8),
    scrollbarSliderActiveBackground: c("edge"),
  };
}
