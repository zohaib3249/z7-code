import { useRef, useState, type DragEvent } from "react";
import type { Attachment } from "../../../shared/protocol.ts";
import { IconButton } from "./bits.tsx";
import { ContextFile } from "./context/ContextFile.tsx";
import { Icon } from "./icons.tsx";
import { pictureOf, Pictures } from "./Pictures.tsx";

/** The files a message takes along, each with a way to take it out. Pictures are shown, and a press opens them large. */
export function Files({ files, adding, onRemove }: { files: readonly Attachment[]; adding: readonly string[]; /** Only before it is sent. */ onRemove?: (id: string) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  if (files.length + adding.length === 0) return null;
  const pictures = files.filter((f) => f.kind === "image" && !f.context);
  const rest = files.filter((f) => !pictures.includes(f));
  // Once sent, one alone is shown whole; several stand side by side.
  const shape = onRemove ? "size-16 object-cover" : pictures.length === 1 ? "h-44 max-w-full object-contain" : "size-28 object-cover";
  return (
    <div className={`flex max-w-full flex-col gap-2 ${onRemove ? "px-1" : "items-end"}`}>
      {pictures.length > 0 && (
        <ul aria-label={onRemove ? "Added pictures" : "Pictures"} className={`flex max-w-full flex-wrap gap-2 ${onRemove ? "" : "justify-end"}`}>
          {pictures.map((f, i) => (
            <li key={f.id} className="relative max-w-full">
              <button type="button" aria-label={`Show ${f.name}`} title={f.name} onClick={() => setOpen(i)} className="block max-w-full overflow-hidden rounded-lg border border-line bg-raised hover:border-quiet">
                <img src={pictureOf(f).src} alt="" className={shape} />
              </button>
              {onRemove && (
                <button type="button" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => onRemove(f.id)} className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-edge bg-float text-quiet hover:text-ink pointer-coarse:size-7">
                  <Icon name="close" size={11} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {rest.length + adding.length > 0 && (
        <ul aria-label="Added files" className="flex max-w-full flex-wrap gap-2">
          {rest.map((f) => (
            <li key={f.id} className={`flex min-h-8 items-center gap-2 rounded-md border border-line bg-raised py-1 pr-1 pl-2 text-sm ${f.context ? "max-w-[min(20rem,78vw)]" : "max-w-56"}`}>
              {f.context ? (
                <ContextFile file={f} about={f.context} />
              ) : (
                <>
                  <Icon name="clip" size={14} className="text-quiet" />
                  <a href={`/api/attachments/${f.id}`} target="_blank" rel="noopener noreferrer" className="truncate hover:underline" title={f.name}>
                    {f.name}
                  </a>
                </>
              )}
              {onRemove ? <IconButton icon="close" label={`Remove ${f.name}`} className="size-6!" onClick={() => onRemove(f.id)} /> : <span className="w-1" />}
            </li>
          ))}
          {adding.map((name, i) => (
            <li key={`${name}${i}`} className="flex max-w-56 items-center rounded-md border border-line px-2.5 py-1.5 text-sm text-quiet">
              <span className="truncate">Adding {name}…</span>
            </li>
          ))}
        </ul>
      )}
      {open !== null && pictures[open] && <Pictures list={pictures.map(pictureOf)} first={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** Paste and drop, for any box a message is written in. */
export function useFileDrop(add: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return {
    over,
    drop: {
      onDragOver: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false),
      onDrop: (e: DragEvent) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        add([...e.dataTransfer.files]);
      },
    },
    onPaste: (e: React.ClipboardEvent) => {
      const files = [...e.clipboardData.files];
      // Text copied from a document often has a picture of itself along; then the text is meant.
      if (files.length === 0 || e.clipboardData.types.includes("text/plain")) return;
      e.preventDefault();
      add(files);
    },
  };
}

export function ClipButton({ add, disabled }: { add: (files: File[]) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton icon="clip" label="Add image or file" disabled={disabled} onClick={() => input.current!.click()} />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add([...e.target.files!]);
          e.target.value = ""; // the same file can be picked again
        }}
      />
    </>
  );
}
