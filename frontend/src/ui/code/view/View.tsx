import { Component, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { viewerOf } from "../../../logic/viewer.ts";
import type { WsClient } from "../../../rpc/socket.ts";
import { Blank, Exact } from "../../bits.tsx";
import { Highlighted } from "../../../logic/highlight.ts";
import { Coloured } from "../../chat/Coloured.tsx";
import { Problem, useBytes, type Source } from "./parts.tsx";
import { Notebook, Page } from "./Pages.tsx";

// Each comes when the first file of its kind is opened.
const Sheet = lazy(() => import("./Sheet.tsx"));
const Pdf = lazy(() => import("./Pdf.tsx"));
const Word = lazy(() => import("./Office.tsx").then((m) => ({ default: m.Word })));
const Slides = lazy(() => import("./Office.tsx").then((m) => ({ default: m.Slides })));

export interface ViewProps {
  client: WsClient;
  threadId: string;
  path: string;
  source: Source;
  /** It is in an archive. */
  inside?: boolean;
  /** Opens another file of the repo. */
  open?: (path: string) => void;
}

/** A file as it is meant to be seen. */
export function ViewFile(props: ViewProps) {
  return (
    <Safe {...props.source}>
      <Suspense fallback={<Blank title="Loading…" />}>
        <Kind {...props} />
      </Suspense>
    </Safe>
  );
}

function Kind({ client, threadId, path, source, inside = false, open }: ViewProps) {
  const kind = viewerOf(path);
  switch (kind) {
    case "sheet":
      return <Sheet source={source} />;
    case "pdf":
      return <Pdf source={source} />;
    case "word":
      return <Word source={source} />;
    case "slides":
      return <Slides source={source} />;
    case "video":
    case "audio":
      return <Plays source={source} kind={kind} />;
    case "picture":
      return <Picture source={source} />;
    case "markdown":
    case "html":
    case "svg":
    case "notebook":
      return <WithText source={source}>{(text) => (kind === "notebook" ? <Notebook client={client} text={text} source={source} /> : <Page client={client} threadId={threadId} path={path} kind={kind} text={text} inside={inside} open={open} />)}</WithText>;
    default:
      return inside && kind === null ? <WithText source={source}>{(text) => <Text text={text} path={path} />}</WithText> : <Problem href={source.href} name={source.name}>{inside && kind === "archive" ? "It is an archive inside of this one. Unpack this one first, then open it." : "It is made for another program."}</Problem>;
  }
}

function WithText({ source, children }: { source: Source; children: (text: string) => ReactNode }) {
  const { bytes, error } = useBytes(source, source.text === undefined);
  const text = useMemo(() => {
    if (source.text !== undefined || !bytes) return source.text ?? null;
    return new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 8000)).includes(0) ? undefined : new TextDecoder().decode(bytes);
  }, [bytes, source.text]);
  if (error || text === undefined) return <Problem href={source.href} name={source.name}>{error ?? "This file has no text. It is made for a program, not for reading."}</Problem>;
  return text === null ? <Blank title="Loading…" /> : children(text);
}

const LONG = 300_000;
function Text({ text, path }: { text: string; path: string }) {
  const code = useMemo(() => (text.length > LONG ? null : new Highlighted(text, path)), [text, path]);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {code ? (
        <pre className="font-mono text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          {text.split("\n").map((_, i) => (
            <div key={i} className="min-h-[1lh]"><Coloured pieces={code.tokens(i)} /></div>
          ))}
        </pre>
      ) : (
        <Exact>{text.slice(0, 2_000_000)}</Exact>
      )}
    </div>
  );
}

function Plays({ source, kind }: { source: Source; kind: "video" | "audio" }) {
  const [wrong, setWrong] = useState(false);
  if (wrong) return <Problem href={source.href} name={source.name}>This browser can't play it. Save a copy and open it in a player.</Problem>;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      {kind === "video" ? <video src={source.href} controls onError={() => setWrong(true)} className="max-h-full max-w-full rounded-md" /> : <audio src={source.href} controls onError={() => setWrong(true)} className="w-full max-w-lg" />}
    </div>
  );
}

const TYPES: Record<string, string> = { svg: "image/svg+xml", ico: "image/x-icon", jpg: "image/jpeg" };
function Picture({ source }: { source: Source }) {
  const { bytes, error } = useBytes(source);
  const [src, setSrc] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  useEffect(() => {
    if (!bytes) return;
    const end = source.name.split(".").at(-1)!.toLowerCase();
    const url = URL.createObjectURL(new Blob([bytes], { type: TYPES[end] ?? `image/${end}` }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, source.name]);
  if (error || wrong) return <Problem href={source.href} name={source.name}>{error ?? "This picture can't be shown in a browser."}</Problem>;
  return <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">{src && <img src={src} alt={source.name} onError={() => setWrong(true)} className="max-h-full max-w-full rounded-md" />}</div>;
}

/** A broken file never takes the page with it. */
class Safe extends Component<Source & { children: ReactNode }, { failed: boolean; href: string }> {
  override state = { failed: false, href: this.props.href };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  /** Another version of the file may be fine. */
  static getDerivedStateFromProps({ href }: Source, was: { href: string }) {
    return href === was.href ? null : { failed: false, href };
  }
  override render() {
    return this.state.failed ? <Problem href={this.props.href} name={this.props.name}>Something in this file could not be shown. Save a copy and open it in its own program.</Problem> : this.props.children;
  }
}
