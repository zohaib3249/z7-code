import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { Blank, Button, IconButton } from "../../bits.tsx";
import { useWidth } from "../../hooks.ts";
import { Bar, Problem, useBytes, type Source } from "./parts.tsx";
import "./pdf.css";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** What some files need to be drawn: scanned pictures, letters that are not in the file, Asian text. Loaded only then. */
const PARTS = import.meta.glob<string>(["/node_modules/pdfjs-dist/wasm/*.wasm", "/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", "/node_modules/pdfjs-dist/cmaps/*.bcmap"], { query: "?url", import: "default" });
const byName = new Map(Object.entries(PARTS).map(([path, load]) => [path.split("/").at(-1)!, load]));
class Parts {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const load = byName.get(filename);
    if (!load) throw new Error(`no ${filename}`);
    return new Uint8Array(await (await fetch(await load())).arrayBuffer());
  }
}

const PAD = 16;

export default function Pdf({ source }: { source: Source }) {
  const { bytes, error } = useBytes(source);
  const [doc, setDoc] = useState<{ file: PDFDocumentProxy; sizes: { width: number; height: number }[] } | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [locked, setLocked] = useState<{ again: boolean; open: (password: string) => void } | null>(null);
  useEffect(() => {
    if (!bytes) return;
    let over = false;
    setWrong(null);
    // It takes the bytes away from the page, so it gets its own. Nothing in the file may run.
    const task = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), BinaryDataFactory: Parts, useWorkerFetch: false, enableXfa: false, cMapUrl: "/", standardFontDataUrl: "/", wasmUrl: "/" } as Parameters<typeof pdfjs.getDocument>[0]);
    task.onPassword = (open: (password: string) => void, why: number) => setLocked({ again: why === pdfjs.PasswordResponses.INCORRECT_PASSWORD, open });
    void task.promise
      .then(async (file) => {
        // Pages mostly have the size of the first one; each is measured when it comes in sight.
        const { width, height } = (await file.getPage(1)).getViewport({ scale: 1 });
        if (over) return;
        setLocked(null);
        setDoc({ file, sizes: Array.from({ length: file.numPages }, () => ({ width, height })) });
      })
      .catch((err: unknown) => (console.error("a PDF could not be read", err), !over) && setWrong("This PDF can't be read. It may be damaged or not complete."));
    return () => {
      over = true;
      void task.destroy();
    };
  }, [bytes]);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const width = useWidth(box);
  /** Null = as wide as there is room. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [at, setAt] = useState(1);
  if (error ?? wrong) return <Problem href={source.href} name={source.name}>{error ?? wrong}</Problem>;
  if (locked) return <Password {...locked} />;
  if (!doc) return <Blank title="Loading…" />;
  const fit = Math.min(2, Math.max(0.2, (width - 2 * PAD) / doc.sizes[0]!.width));
  const scale = zoom ?? fit;
  const to = (n: number) => box?.querySelector(`[data-page="${n}"]`)?.scrollIntoView({ block: "start", container: "nearest" } as ScrollIntoViewOptions);
  const look = () => {
    const top = box!.getBoundingClientRect().top + box!.clientHeight / 3;
    const pages = [...box!.querySelectorAll<HTMLElement>("[data-page]")];
    setAt(Number((pages.find((p) => p.getBoundingClientRect().bottom > top) ?? pages.at(-1))?.dataset.page ?? 1));
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        <IconButton icon="left" label="Page before" className="size-7!" disabled={at <= 1} onClick={() => to(at - 1)} />
        <label className="flex items-center gap-1 tabular-nums">
          <input key={at} aria-label="Page" inputMode="numeric" defaultValue={at} onKeyDown={(e) => e.key === "Enter" && to(Math.max(1, Math.min(doc.sizes.length, Number(e.currentTarget.value) || at)))} className="h-7 w-11 rounded-md bg-raised text-center text-ink outline-none" />
          of {doc.sizes.length}
        </label>
        <IconButton icon="right" label="Next page" className="size-7!" disabled={at >= doc.sizes.length} onClick={() => to(at + 1)} />
        <span className="flex-1" />
        <Button look="quiet" className="min-h-7! px-2!" aria-label="Smaller" onClick={() => setZoom(Math.max(0.2, scale / 1.2))}>−</Button>
        <Button look="quiet" className="min-h-7! px-2! tabular-nums" title="As wide as there is room" onClick={() => setZoom(null)}>{Math.round(scale * 100)} %</Button>
        <Button look="quiet" className="min-h-7! px-2!" aria-label="Larger" onClick={() => setZoom(Math.min(5, scale * 1.2))}>+</Button>
      </Bar>
      <div ref={setBox} tabIndex={0} aria-label="Pages" onScroll={look} className="min-h-0 flex-1 overflow-auto bg-canvas outline-none">
        <div className="mx-auto flex w-max min-w-full flex-col items-center gap-3 p-4">
          {doc.sizes.map((size, i) => (
            <Page key={i} file={doc.file} n={i + 1} size={size} scale={scale} root={box} />
          ))}
        </div>
      </div>
    </div>
  );
}

function Page({ file, n, size: guess, scale, root }: { file: PDFDocumentProxy; n: number; size: { width: number; height: number }; scale: number; root: HTMLElement | null }) {
  const place = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState(guess);
  useEffect(() => {
    const watcher = new IntersectionObserver(([e]) => setNear(e!.isIntersecting), { root, rootMargin: "800px 0px" });
    watcher.observe(place.current!);
    return () => watcher.disconnect();
  }, [root]);
  useEffect(() => {
    if (!near) return;
    let stop = () => {};
    let over = false;
    void (async () => {
      const page = await file.getPage(n);
      if (over) return;
      const plain = page.getViewport({ scale: 1 });
      setSize((s) => (s.width === plain.width && s.height === plain.height ? s : { width: plain.width, height: plain.height }));
      const viewport = page.getViewport({ scale });
      // More than this many dots some browsers draw nothing at all.
      const sharp = Math.min(devicePixelRatio || 1, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
      const el = canvas.current!;
      el.width = Math.floor(viewport.width * sharp);
      el.height = Math.floor(viewport.height * sharp);
      const drawing = page.render({ canvas: el, viewport, transform: [sharp, 0, 0, sharp, 0, 0] });
      words.current!.replaceChildren();
      const text = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: words.current!, viewport });
      stop = () => (drawing.cancel(), text.cancel());
      await Promise.all([drawing.promise, text.render()]);
    })().catch((err: unknown) => !over && (err as Error).name !== "RenderingCancelledException" && (err as Error).name !== "AbortException" && console.error(`page ${n} could not be drawn`, err));
    return () => {
      over = true;
      stop();
      // Far away it takes no room in memory.
      if (canvas.current) canvas.current.width = canvas.current.height = 0;
      words.current?.replaceChildren();
    };
  }, [near, file, n, scale]);
  return (
    <div ref={place} data-page={n} style={{ width: size.width * scale, height: size.height * scale, "--total-scale-factor": scale, "--scale-factor": scale } as React.CSSProperties} className="relative shrink-0 scroll-mt-3 bg-white shadow-sm">
      <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
      <div ref={words} className="pdf-words" />
    </div>
  );
}

function Password({ again, open }: { again: boolean; open: (password: string) => void }) {
  const [words, setWords] = useState("");
  return (
    <Blank title="This PDF has a password">
      <form className="flex flex-col items-center gap-2" onSubmit={(e) => (e.preventDefault(), open(words), setWords(""))}>
        <p className={again ? "text-bad" : "text-quiet"}>{again ? "That was not the right one. Try again." : "Type it to read the file. It is not kept."}</p>
        <div className="flex gap-2">
          <input type="password" aria-label="Password" autoFocus autoComplete="off" value={words} onChange={(e) => setWords(e.target.value)} className="h-8 rounded-md bg-raised px-2.5 outline-none" />
          <Button look="main" type="submit" disabled={words === ""}>Open</Button>
        </div>
      </form>
    </Blank>
  );
}
