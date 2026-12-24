import { isValidElement, memo, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Markdown, { type Components } from "react-markdown";
import { withBreaks } from "../../logic/cells.ts";
import { firstPart, type Held, SMALLEST, turned } from "../../logic/artifacts.ts";
import { markdownOptions } from "../../logic/markdown.ts";
import { visible } from "../../logic/tools.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, Exact } from "../bits.tsx";
import { type Drawn, useDrawn } from "./draw.ts";
import { useDark } from "./look.ts";

/** Longer ones begin with their first part, so the page stays quick. */
const FIRST = 60_000;

/** `dark` = not as the app looks now, for printing. `growing` = Claude is still writing it. */
export const Document = memo(function Document({ client, text, files, dark: forced, whole = false, growing = false }: { client: WsClient; text: string; files: readonly Held[]; dark?: boolean; whole?: boolean; growing?: boolean }) {
  const now = useDark();
  const dark = forced ?? now;
  const [all, setAll] = useState(whole);
  const slow = useDeferredValue(text);
  const shown = useMemo(() => (all ? slow : firstPart(slow, FIRST)), [slow, all]);
  const components = useMemo<Components>(() => {
    const plain = markdownOptions.components!;
    const Img = plain.img as (p: { src?: string | undefined; alt?: string | undefined }) => ReactNode;
    return {
      ...plain,
      // Paths in a document are no links: the files of the chat may be gone.
      code: ({ children, className }) => <code className={className}>{className === undefined && typeof children === "string" && !children.includes("\n") ? withBreaks(children) : children}</code>,
      pre: ({ children }) => {
        const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : null;
        const kind = /language-(mermaid|chart)\b/.exec(code?.className ?? "")?.[1];
        return kind && typeof code!.children === "string" && !growing ? <Drawing client={client} kind={kind === "chart" ? "chart" : "diagram"} text={code!.children} dark={dark} /> : <pre>{children}</pre>;
      },
      img: ({ src, alt }) => {
        const name = typeof src === "string" ? /^(?:\.\/)?files\/(.+)$/.exec(src)?.[1] : undefined;
        const file = name === undefined ? undefined : files.find((f) => f.type.startsWith("image/") && (f.name === name || encodeURI(f.name) === name));
        return file ? <img src={`data:${file.type};base64,${file.data}`} alt={alt ?? ""} className="max-w-full rounded-lg" /> : <Img src={typeof src === "string" ? src : undefined} alt={alt ?? name} />;
      },
    };
  }, [client, files, dark, growing]);
  return (
    <div className="prose-chat artifact-document mx-auto w-full max-w-[760px] text-[15px]">
      {/* The addresses of pictures are looked at above; nothing but our own files is ever loaded. */}
      <Markdown {...markdownOptions} urlTransform={(url, key) => (key === "src" && /^(\.\/)?files\//.test(url) ? url : (markdownOptions.urlTransform!(url, key, null as never) ?? ""))} components={components}>
        {shown}
      </Markdown>
      {shown.length < slow.length && (
        <p className="flex flex-wrap items-center gap-3 border-t border-line pt-4 text-sm text-quiet">
          This is the first part of a long document.
          <Button onClick={() => setAll(true)}>Show all of it</Button>
        </p>
      )}
    </div>
  );
});

/**
 * A diagram or chart. A flow that would be too small to read in this place runs down instead of to the right; what is
 * still too wide scrolls. When it can't be drawn, its text is shown and what is wrong with it.
 */
export function Drawing({ client, kind, text, dark, big = false }: { client: WsClient; kind: "diagram" | "chart"; text: string; dark: boolean; big?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const [large, setLarge] = useState(false);
  useLayoutEffect(() => {
    const el = box.current!;
    // On paper it is measured where nobody sees it, without a width.
    const look = () => setRoom(el.clientWidth || 640);
    look();
    const watcher = new ResizeObserver(look);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  const narrow = kind === "chart" && room > 0 && room < 600;
  const asGiven = useDrawn(client, kind, text, dark, narrow);
  const other = kind === "diagram" ? turned(text) : null;
  const small = other !== null && asGiven.state === "drawn" && asGiven.width * SMALLEST > room;
  const down = useDrawn(client, kind, small ? other : text, dark, narrow);
  const drawn = small && (down.state === "drawing" || (down.state === "drawn" && down.width < asGiven.width)) ? down : asGiven;
  return (
    <div ref={box} className={`drawing ${big ? "min-h-full" : ""}`}>
      {drawn.state === "drawn" ? (
        <div className={`overflow-x-auto ${big ? "p-5" : ""}`}>
          <Picture drawn={drawn} name={kind === "chart" ? "Chart" : "Diagram"} {...(!big && { onOpen: () => setLarge(true) })} />
        </div>
      ) : (
        <NotDrawn drawn={drawn} kind={kind} text={text} big={big} />
      )}
      {large &&
        asGiven.state === "drawn" &&
        // Outside of the text, whose style is not for a window.
        createPortal(
          <Dialog title={kind === "chart" ? "Chart" : "Diagram"} onClose={() => setLarge(false)} className="max-h-[94vh] w-[96vw]!">
            <div className="min-h-0 overflow-auto p-5">
              <img src={asGiven.address} alt={kind === "chart" ? "Chart" : "Diagram"} className="mx-auto h-auto max-w-none" style={{ width: `clamp(${Math.ceil(asGiven.width * 0.8)}px, 100%, ${Math.ceil(asGiven.width * 1.5)}px)` }} />
            </div>
          </Dialog>,
          document.body,
        )}
    </div>
  );
}

function Picture({ drawn, name, onOpen }: { drawn: Extract<Drawn, { state: "drawn" }>; name: string; onOpen?: () => void }) {
  const img = <img src={drawn.address} alt={name} width={drawn.width} height={drawn.height} className="mx-auto h-auto max-w-full" style={{ minWidth: Math.ceil(drawn.width * SMALLEST) }} />;
  return onOpen ? (
    <button type="button" title="Open it large" onClick={onOpen} className="block min-w-full cursor-zoom-in!">
      {img}
    </button>
  ) : (
    img
  );
}

function NotDrawn({ drawn, kind, text, big }: { drawn: Exclude<Drawn, { state: "drawn" }>; kind: string; text: string; big: boolean }) {
  if (drawn.state === "drawing") return <p data-drawing className="py-6 text-center text-sm text-quiet">Drawing…</p>;
  return (
    <div className={big ? "p-5" : ""}>
      <p role="alert" className="mb-2 text-sm text-bad">
        This {kind} has a mistake in it, so it can't be drawn: {visible(drawn.why)}
      </p>
      <Exact className="max-h-96 overflow-y-auto">{text}</Exact>
    </div>
  );
}
