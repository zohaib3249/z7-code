import { isValidElement, useMemo, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import { Highlighted } from "../../../logic/highlight.ts";
import { markdownOptions, safeLink } from "../../../logic/markdown.ts";
import { besidePath, notebookCells, rawHref } from "../../../logic/viewer.ts";
import type { WsClient } from "../../../rpc/socket.ts";
import { Drawing } from "../../artifacts/Document.tsx";
import { useDark } from "../../artifacts/look.ts";
import { Exact } from "../../bits.tsx";
import { Coloured } from "../../chat/Coloured.tsx";
import { TextPicture } from "../../Pictures.tsx";
import { Problem, useBytes, type Source } from "./parts.tsx";

/** Nothing runs in it and nothing is loaded from elsewhere. */
const RULES = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">`;

export function Page({ client, threadId, path, kind, text, inside, open }: { client: WsClient; threadId: string; path: string; kind: "markdown" | "html" | "svg"; text: string; inside: boolean; open: ((path: string) => void) | undefined }) {
  if (kind === "svg")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">
        <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} alt={path} className="max-h-full min-h-16 max-w-full min-w-16 rounded-md bg-[repeating-conic-gradient(var(--color-raised)_0_25%,var(--color-card)_0_50%)] bg-size-[16px_16px] object-contain" />
      </div>
    );
  if (kind === "html")
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <p className="border-b border-line px-3 py-1.5 text-xs text-quiet">Only the page itself: its scripts, and styles and pictures from other files, are left out. Preview shows it whole.</p>
        <iframe title={path} sandbox="" srcDoc={`<!doctype html>${RULES}${text}`} className="min-h-0 flex-1 border-0 bg-white" />
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <Written client={client} text={text} threadId={threadId} path={inside ? null : path} open={open} />
    </div>
  );
}

/** The server gives an SVG only as bytes, since one opened as a page could run things. In a picture it can't. */
function Svg({ href, name, path }: { href: string; name: string; path: string }) {
  const { bytes, error } = useBytes({ href, name, sizeBytes: null });
  const src = useMemo(() => bytes && `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new TextDecoder().decode(bytes))}`, [bytes]);
  return error ? <span className="text-quiet">{name}</span> : src ? <TextPicture src={src} name={name} path={path} /> : null;
}

/** Markdown. `path` = where it is, so its links and pictures lead to the files beside it. */
function Written({ client, text, threadId = "", path = null, open }: { client: WsClient; text: string; threadId?: string; path?: string | null; open?: ((path: string) => void) | undefined }) {
  const dark = useDark();
  const components = useMemo<Components>(() => {
    const plain = markdownOptions.components!;
    const Link = plain.a as (p: { href?: string | undefined; children?: ReactNode }) => ReactNode;
    const Img = plain.img as (p: { src?: string | undefined; alt?: string | undefined }) => ReactNode;
    return {
      ...plain,
      a: ({ href, children }) => {
        const to = path === null || !open || !href || safeLink(href) ? null : besidePath(path, href);
        return to === null ? <Link href={href}>{children}</Link> : <button type="button" title={`Open ${to}`} onClick={() => open!(to)} className="text-left text-accent underline-offset-2 hover:underline">{children}</button>;
      },
      img: ({ src, alt }) => {
        const to = path === null || typeof src !== "string" ? null : besidePath(path, src);
        const name = alt || (to ?? "").split("/").at(-1)!;
        if (to === null) return <Img src={typeof src === "string" ? src : undefined} alt={alt} />;
        return /\.svg$/i.test(to) ? <Svg href={rawHref(threadId, to)} name={name} path={to} /> : <TextPicture src={`/api/chat-file?${new URLSearchParams({ chat: threadId, path: to }).toString()}`} name={name} path={to} />;
      },
      pre: ({ children }) => {
        const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : null;
        return /language-mermaid\b/.test(code?.className ?? "") && typeof code!.children === "string" ? <Drawing client={client} kind="diagram" text={code!.children} dark={dark} /> : <pre>{children}</pre>;
      },
    };
  }, [client, threadId, path, open, dark]);
  // What stands above the text for a program is no text.
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  return (
    <div className="prose-chat artifact-document mx-auto w-full max-w-[760px] text-[15px]">
      <Markdown {...markdownOptions} urlTransform={(url) => url} components={components}>
        {body}
      </Markdown>
    </div>
  );
}

export function Notebook({ client, text, source }: { client: WsClient; text: string; source: Source }) {
  const book = useMemo(() => notebookCells(text), [text]);
  if (!book) return <Problem href={source.href} name={source.name}>This notebook can't be read. Look at it as text to see what is wrong.</Problem>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto flex max-w-[860px] flex-col gap-4">
        {book.cells.map((c, i) =>
          c.kind === "markdown" ? (
            <Written key={i} client={client} text={c.text} />
          ) : (
            <div key={i} className="flex min-w-0 flex-col gap-1.5">
              {c.text !== "" && <Lines text={c.text} name={c.kind === "code" && book.language === "python" ? "a.py" : `a.${book.language}`} />}
              {c.outputs.map((o, j) => (o.kind === "picture" ? <img key={j} src={o.src} alt="" className="max-w-full self-start rounded-md bg-white" /> : <Exact key={j} className={`max-h-96 overflow-y-auto bg-transparent! ${o.bad ? "text-bad" : ""}`}>{o.text}</Exact>))}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function Lines({ text, name }: { text: string; name: string }) {
  const code = useMemo(() => new Highlighted(text, name), [text, name]);
  return (
    <pre className="overflow-x-auto rounded-md bg-raised p-3 font-mono text-sm leading-relaxed">
      {text.split("\n").map((_, i) => <div key={i} className="min-h-[1lh]"><Coloured pieces={code.tokens(i)} /></div>)}
    </pre>
  );
}
