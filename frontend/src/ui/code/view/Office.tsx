import { useEffect, useRef, useState } from "react";
import { slidesOf, type Slide } from "../../../logic/slides.ts";
import { Blank } from "../../bits.tsx";
import { Problem, useBytes, type Source } from "./parts.tsx";

/** Nothing in it runs, and nothing is loaded from elsewhere: whoever sent the file would hear that it was opened. */
const CLOSED = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'"><style>body{margin:0;background:#e8e8ea}.docx-wrapper{padding:16px!important;background:none!important}.docx-wrapper>section.docx{margin-bottom:16px!important;max-width:100%;box-sizing:border-box}</style><body></body>`;

export function Word({ source }: { source: Source }) {
  const { bytes, error } = useBytes(source);
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState<"wait" | "shown" | "wrong">("wait");
  useEffect(() => {
    if (!bytes || !ready) return;
    let over = false;
    void (async () => {
      const { renderAsync } = await import("docx-preview");
      const page = frame.current!.contentDocument!;
      const made = document.createElement("div");
      await renderAsync(bytes, made, made, { useBase64URL: true, inWrapper: true, ignoreLastRenderedPageBreak: false, renderChanges: false });
      if (over) return;
      page.body.replaceChildren(page.adoptNode(made));
      setState("shown");
    })().catch((err: unknown) => (console.error("a document could not be shown", err), !over && setState("wrong")));
    return () => void (over = true);
  }, [bytes, ready]);
  if (error || state === "wrong") return <Problem href={source.href} name={source.name}>{error ?? "This document can't be read. It may be damaged or have a password."}</Problem>;
  return (
    <div className="relative flex min-h-0 flex-1">
      {state === "wait" && <div className="absolute inset-0 flex bg-page"><Blank title="Loading…" /></div>}
      <iframe ref={frame} title={source.name} sandbox="allow-same-origin" srcDoc={CLOSED} onLoad={() => setReady(true)} className="min-h-0 flex-1 border-0" />
    </div>
  );
}

export function Slides({ source }: { source: Source }) {
  const { bytes, error } = useBytes(source);
  const [slides, setSlides] = useState<Slide[] | "wrong" | null>(null);
  useEffect(() => {
    if (!bytes) return;
    let over = false;
    void slidesOf(bytes).then((s) => !over && setSlides(s), () => !over && setSlides("wrong"));
    return () => void (over = true);
  }, [bytes]);
  if (error || slides === "wrong") return <Problem href={source.href} name={source.name}>{error ?? "These slides can't be read. The file may be damaged or have a password."}</Problem>;
  if (!slides) return <Blank title="Loading…" />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4">
      <p className="mx-auto mb-3 max-w-3xl text-sm text-quiet">The words and pictures of each slide. How they are arranged shows in the program they were made with.</p>
      <ol className="mx-auto flex max-w-3xl flex-col gap-3">
        {slides.map((s, i) => (
          <li key={i} className="flex flex-col gap-2 rounded-lg border border-line bg-page p-4">
            <span className="text-xs text-quiet">{i + 1}</span>
            {s.lines.map((l, j) => <p key={j} className={j === 0 ? "text-lg font-medium" : ""}>{l}</p>)}
            {s.pictures.map((p, j) => <img key={j} src={p} alt="" className="max-h-96 max-w-full self-start rounded-md" />)}
            {s.lines.length + s.pictures.length === 0 && <p className="text-quiet">Nothing but shapes</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
