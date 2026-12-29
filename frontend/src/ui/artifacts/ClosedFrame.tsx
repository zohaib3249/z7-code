import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { ArtifactSpot } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { type FromInside, type Held, type WrongKind, lineIn, readInside, withFiles } from "../../logic/artifacts.ts";
import { onDevice } from "../../logic/devices.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, IconButton } from "../bits.tsx";
import { Icon } from "../icons.tsx";
import { useDark } from "./look.ts";
import { frameHost } from "./port.ts";

export interface Wrong {
  kind: WrongKind;
  text: string;
  line: number | null;
}
export interface FrameHandle {
  /** A PNG as an address, or why there is none. Null for `height` = all of it. */
  picture(size: { width: number | null; height: number | null; scale: number }): Promise<string>;
}

const PING_MS = 2000;
/** So long without an answer means that a script in it never ends. */
const STUCK_MS = 6000;

/** A page that was made by Claude, closed off from everything: see backend/src/artifacts/frame.ts. What it says is shown as text and never believed. */
export function ClosedFrame({ client, title, html, files, ownLines = false, marking = false, onSpot, onUnmark, onWrong, onShown, keepsFor = null, onSay, ref }: { client: WsClient; title: string; html: string; /** The artifact it remembers things for. */ keepsFor?: string | null; /** It wants to put words into the user's message. */ onSay?: ((text: string) => void) | undefined; files: readonly Held[]; /** It says lines of its own text. */ ownLines?: boolean; marking?: boolean; onSpot?: (spot: ArtifactSpot, line: number | null) => void; onUnmark?: () => void; onWrong?: (wrong: Wrong) => void; onShown?: () => void; ref?: Ref<FrameHandle> }) {
  const [host, setHost] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Counts up for a new frame. */
  const [round, setRound] = useState(0);
  const [state, setState] = useState<"loading" | "fine" | "stuck" | "left" | "stopped">("loading");
  const [link, setLink] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const dark = useDark();
  const now = useRef({ html, marking, files, dark, keepsFor, onSay, onSpot, onUnmark, onWrong, onShown });
  now.current = { html, marking, files, dark, keepsFor, onSay, onSpot, onUnmark, onWrong, onShown };
  const pictures = useRef(new Map<number, { ok: (data: string) => void; no: (err: Error) => void }>());
  const send = (what: object) => frame.current?.contentWindow?.postMessage(what, "*");

  useEffect(() => {
    let gone = false;
    setError(null);
    setHost(null);
    frameHost(client).then(
      (h) => gone || setHost(h),
      (err: unknown) => gone || setError(plainError(err)),
    );
    return () => {
      gone = true;
    };
  }, [client, round]);

  useEffect(() => {
    if (host === null || state === "stopped") return;
    let heard = performance.now();
    let filled = false;
    let mayKeep = false;
    let slow = performance.now();
    const onMessage = (e: MessageEvent) => {
      if (e.source === null || e.source !== frame.current?.contentWindow) return;
      heard = performance.now();
      if (e.data?.from === "frame") {
        if (e.data.what === "ready") {
          filled = true;
          slow = heard;
          const show = (kept: Record<string, string>) => send({ do: "show", html: withFiles(now.current.html, now.current.files), dark: now.current.dark, files: now.current.files, kept });
          const id = now.current.keepsFor;
          if (id === null) show({});
          // Without it the page is still worth looking at. But then nothing is written, or what was there would be lost.
          else client.request("artifacts.kept", { id }).then(({ kept }) => ((mayKeep = true), show(kept)), () => show({}));
        } else if (e.data.what === "left") setState("left");
        return;
      }
      const m: FromInside | null = readInside(e.data?.data);
      if (!m) return;
      setState((s) => (s === "stopped" ? s : "fine"));
      if (m.what === "shown") {
        // A drawing gets its frame only for this, so it was not there yet when marking began.
        if (now.current.marking) send({ do: "mark", on: true });
        now.current.onShown?.();
      }
      else if (m.what === "link") setLink(m.url);
      // Only after a click or a key in it, so a page can't write there by itself.
      else if (m.what === "say") document.activeElement === frame.current && now.current.onSay?.(visible(m.text));
      else if (m.what === "keep") {
        const id = now.current.keepsFor;
        if (id !== null && mayKeep) client.request("artifacts.keep", { id, kept: m.kept }).catch((err: unknown) => now.current.onWrong?.({ kind: "script", text: plainError(err), line: null }));
      }
      else if (m.what === "spot") now.current.onSpot?.({ what: m.name, text: m.text }, m.line);
      else if (m.what === "unmarked") now.current.onUnmark?.();
      else if (m.what === "error") {
        // What comes from outside is told as blocked as well.
        if (m.kind !== "load" || !/: https?:/.test(m.text)) now.current.onWrong?.({ kind: m.kind, text: visible(m.text), line: ownLines ? m.line : lineIn(now.current.html, m.line) });
      }
      else if (m.what === "picture") {
        const asked = pictures.current.get(m.id);
        pictures.current.delete(m.id);
        if (m.data !== null) asked?.ok(m.data);
        else asked?.no(new Error(m.why));
      }
    };
    window.addEventListener("message", onMessage);
    let last = performance.now();
    const timer = setInterval(() => {
      const t = performance.now();
      // The computer slept, or this tab was in the background: start counting again.
      if (document.hidden || t - last > PING_MS * 2) heard = slow = t;
      last = t;
      if (!filled) return void (t - slow > 10_000 && setError("The page could not be shown. Start the app again if it stays like this."));
      send({ do: "ping", n: 0 });
      if (t - heard > STUCK_MS) setState((s) => (s === "fine" || s === "loading" ? "stuck" : s));
    }, PING_MS);
    const waiting = pictures.current;
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
      for (const { no } of waiting.values()) no(new Error("closed"));
      waiting.clear();
    };
  }, [host, state === "stopped"]);

  useEffect(() => send({ do: "theme", dark }), [dark]);
  useEffect(() => send({ do: "mark", on: marking }), [marking]);
  const nextId = useRef(0);
  useImperativeHandle(ref, () => ({
    picture: ({ width, height, scale }) =>
      new Promise((ok, no) => {
        const id = ++nextId.current;
        pictures.current.set(id, { ok, no });
        setTimeout(() => pictures.current.delete(id) && no(new Error("no answer")), 12_000);
        send({ do: "picture", id, width, height, scale, whole: height === null });
      }),
  }));

  const again = () => {
    setState("loading");
    setLink(null);
    setRound((r) => r + 1);
  };
  if (error) {
    return (
      <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center">
        <ErrorText>{error}</ErrorText>
        {!onDevice() && <Button onClick={again}>Try again</Button>}
      </div>
    );
  }
  const covered = state === "left" || state === "stopped";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {state === "stuck" && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-ask/10 px-3.5 py-2 text-sm">
          <p className="min-w-40 flex-1">This page does not answer. A script in it may never end.</p>
          <Button look="main" onClick={() => {
              setState("stopped");
              onWrong?.({ kind: "script", text: "It never came to an end. A loop in it may not stop.", line: null });
            }}>
            Stop it
          </Button>
        </div>
      )}
      {covered ? (
        <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center">
          <p>{state === "left" ? "This page tried to go to another address, or to open a page inside itself. It is closed off, so that ended it. Nothing was sent." : "You stopped this page."}</p>
          <Button onClick={again}>Show it again</Button>
        </div>
      ) : (
        host !== null && <iframe key={host} ref={frame} title={title} src={`${host}/shell`} className="min-h-0 w-full flex-1 border-0" />
      )}
      {link !== null && (
        <div role="alert" className="absolute inset-x-2 bottom-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-float px-3.5 py-2.5 text-sm shadow-float">
          <p className="min-w-40 flex-1">
            Open this address in your browser?
            <span className="block max-h-24 overflow-y-auto font-mono text-xs text-quiet [overflow-wrap:anywhere]">{visible(link)}</span>
          </p>
          <a href={link} target="_blank" rel="noopener noreferrer" onClick={() => setLink(null)} className="inline-flex min-h-8 pointer-coarse:min-h-10 items-center gap-2 rounded-md bg-main px-3.5 font-medium text-on-main">
            <Icon name="open" size={14} />
            Open
          </a>
          <IconButton icon="close" label="Don't open it" onClick={() => setLink(null)} />
        </div>
      )}
    </div>
  );
}
