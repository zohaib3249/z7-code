import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./bits.tsx";

export interface Picture {
  src: string;
  name: string;
}

export const pictureOf = (file: { id: string; name: string }): Picture => ({ src: `/api/attachments/${file.id}`, name: file.name });

/** Pictures over the whole window, one at a time. A press beside the picture or Escape closes it, a press on it makes it larger. */
export function Pictures({ list, first, onClose }: { list: readonly Picture[]; /** Which one is shown first. */ first: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(Math.max(0, first));
  /** How wide it is when larger, and the point that was pressed. */
  const [large, setLarge] = useState<{ width: number; x: number; y: number } | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const { src, name } = list[at]!;
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    dialog.current?.querySelector<HTMLElement>("[aria-label=Close]")?.focus();
  }, []);
  useLayoutEffect(() => {
    const el = area.current;
    if (large && el) el.scrollTo(large.x * el.scrollWidth - el.clientWidth / 2, large.y * el.scrollHeight - el.clientHeight / 2);
  }, [large]);
  const go = (by: number) => {
    setLarge(null);
    setAt((now) => (now + by + list.length) % list.length);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] ?? [0, 0];
    if (x === 0 && y === 0) return;
    // Nothing behind it should hear these.
    e.stopPropagation();
    e.preventDefault();
    if (large) area.current?.scrollBy({ left: x! * 120, top: y! * 120 });
    else if (x !== 0 && list.length > 1) go(x!);
  };
  const zoom = (e: MouseEvent<HTMLImageElement>) => {
    if (large) return setLarge(null);
    const img = e.currentTarget;
    const box = img.getBoundingClientRect();
    // From the keyboard there is no point: the middle.
    const [x, y] = e.detail === 0 ? [0.5, 0.5] : [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    setLarge({ width: Math.max(img.naturalWidth, box.width * 2), x, y });
  };
  // Outside of what opened it: that can be a line of text.
  return createPortal(
    <dialog ref={dialog} aria-label="Picture" onClose={(e) => e.target === e.currentTarget && onClose()} onKeyDown={onKeyDown} className="m-0 mt-(--window-bar) h-[calc(100dvh-var(--window-bar))] max-h-none w-screen max-w-none bg-transparent text-ink [color-scheme:dark] backdrop:bg-black/85 open:flex open:flex-col">
      <header className="flex min-h-12 shrink-0 items-center gap-1 pr-2 pl-4 text-sm">
        <p aria-live="polite" className="min-w-0 flex-1 truncate">
          {name}{" "}
          {list.length > 1 && <span className="ml-1 text-quiet tabular-nums">{`${at + 1} of ${list.length}`}</span>}
        </p>
        <a href={src} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center rounded-md px-2.5 text-quiet hover:bg-hover hover:text-ink pointer-coarse:min-h-10">
          Open in a new tab
        </a>
        <a href={src} download={name} className="inline-flex min-h-8 items-center rounded-md px-2.5 text-quiet hover:bg-hover hover:text-ink pointer-coarse:min-h-10">
          Save
        </a>
        <IconButton icon="close" label="Close" onClick={() => dialog.current?.close()} />
      </header>
      <div className="relative flex min-h-0 flex-1">
        <div ref={area} onClick={(e) => e.target === e.currentTarget && dialog.current?.close()} className={`flex min-w-0 flex-1 overflow-auto ${large ? "" : "p-4 pt-0 md:px-16"}`}>
          {gone === src ? (
            <p role="alert" className="m-auto max-w-sm text-center text-quiet">
              This picture can't be shown. It may have been moved or deleted.
            </p>
          ) : (
            <img key={src} src={src} alt={name} title={large ? "Show all of it" : "Make it larger"} onClick={zoom} onError={() => setGone(src)} style={large ? { width: large.width } : undefined} className={`m-auto rounded-md ${large ? "max-w-none shrink-0 cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}`} />
          )}
        </div>
        {list.length > 1 && (
          <>
            <IconButton icon="left" label="Previous picture" onClick={() => go(-1)} className="absolute! top-1/2 left-3 size-10! -translate-y-1/2 rounded-full! bg-float text-ink!" />
            <IconButton icon="right" label="Next picture" onClick={() => go(1)} className="absolute! top-1/2 right-3 size-10! -translate-y-1/2 rounded-full! bg-float text-ink!" />
          </>
        )}
      </div>
    </dialog>,
    document.body,
  );
}

/** One in Claude's text, from the chat's folder. */
export function TextPicture({ src, name, path }: Picture & { path: string }) {
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  if (gone) return <span className="text-quiet">Picture that is not there: {path}</span>;
  return (
    <>
      <button type="button" aria-label={`Show the picture ${name}`} onClick={() => setOpen(true)} className="my-1 block max-w-full">
        <img src={src} alt={name} loading="lazy" onError={() => setGone(true)} className="max-h-80 max-w-full rounded-lg border border-line object-contain" />
      </button>
      {open && <Pictures list={[{ src, name }]} first={0} onClose={() => setOpen(false)} />}
    </>
  );
}
