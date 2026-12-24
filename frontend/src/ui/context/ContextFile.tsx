import { useEffect, useState } from "react";
import type { Attachment, ContextAbout } from "../../../../shared/protocol.ts";
import { peopleText, whenText } from "../../logic/context.ts";
import { Dialog, ErrorText } from "../bits.tsx";
import { Icon } from "../icons.tsx";
import { Said } from "./Said.tsx";

export const openWords = (kind: ContextAbout["kind"]) => `Open in ${kind === "slack" ? "Slack" : "Google Docs"}`;

/** The name of something from Slack or a meeting that goes along; a press shows what is in it. */
export function ContextFile({ file, about }: { file: Attachment; about: ContextAbout }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Icon name={about.kind} size={14} className="text-quiet" />
      <button type="button" onClick={() => setOpen(true)} className="flex min-w-0 items-baseline gap-1.5 text-left hover:underline" title={`${file.name}. Press to read it`}>
        <span className="truncate">{file.name}</span>
        {about.part && <span className="shrink-0 text-xs text-quiet">part</span>}
      </button>
      {open && <Reader file={file} about={about} onClose={() => setOpen(false)} />}
    </>
  );
}

export function Reader({ file, about, onClose }: { file: Attachment; about: ContextAbout; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    fetch(`/api/attachments/${file.id}`).then(
      async (r) => {
        const body = await r.text();
        if (!here) return;
        if (r.ok) setText(body);
        else setError("What was added is no longer on this computer.");
      },
      () => here && setError("Z7 Code can’t be reached. Close this and open it again when the connection is back."),
    );
    return () => {
      here = false;
    };
  }, [file.id]);
  return (
    <Dialog title={file.name} onClose={onClose} className="max-h-[88dvh] w-[min(46rem,94vw)]!">
      <p className="flex flex-wrap gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 text-sm text-quiet">
        <span>{about.place}</span>
        {about.at && <span>{whenText(about.at)}</span>}
        <span>{peopleText(about.people)}</span>
        {about.part && <span className="text-ask">Only a part: {about.part}</span>}
        {about.link && (
          <a href={about.link} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
            {openWords(about.kind)}
          </a>
        )}
      </p>
      <div tabIndex={0} aria-label="What was said" className="min-h-0 overflow-y-auto p-4">
        <ErrorText>{error}</ErrorText>
        {text === null && !error && <p className="text-quiet">Loading…</p>}
        {text !== null && <Said text={text} people={about.people} />}
      </div>
    </Dialog>
  );
}
