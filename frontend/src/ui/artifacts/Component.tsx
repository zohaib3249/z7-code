import { useEffect, useRef, useState } from "react";
import type { ArtifactRow } from "../../../../shared/protocol.ts";
import { placeIn } from "../../logic/artifacts.ts";
import { plainError } from "../../logic/errors.ts";
import { Blank, Button, ErrorText } from "../bits.tsx";
import { ClosedFrame, type Wrong } from "./ClosedFrame.tsx";
import type { Shown } from "./Show.tsx";

/** So far back is looked for a version that works. */
const BACK = 20;

/**
 * A page made of a component. When this version can't be shown, its mistakes are told and the last version that works
 * stands there instead, so there is something to look at while it is put right.
 */
export function Component({ client, artifact, version, text, files, marking, onSpot, onUnmark, onWrong, onShown, onSay, frame }: Omit<Shown, "artifact"> & { artifact: Pick<ArtifactRow, "id" | "title"> }) {
  const [at, setAt] = useState(version);
  const [page, setPage] = useState<{ n: number; html: string } | null>(null);
  const [none, setNone] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [again, setAgain] = useState(0);
  const tell = useRef(onWrong);
  tell.current = onWrong;
  const back = (from: number) => {
    setPage(null);
    if (from > 1 && version - from < BACK) setAt(from - 1);
    else setNone(true);
  };
  useEffect(() => {
    let gone = false;
    setFailed(null);
    client.request("artifacts.page", { id: artifact.id, version: at }).then(
      ({ html, mistakes }) => {
        if (gone) return;
        if (html !== null) return setPage({ n: at, html });
        if (at === version) for (const m of mistakes) tell.current({ kind: "crash", ...m });
        back(at);
      },
      (err: unknown) => gone || setFailed(plainError(err)),
    );
    return () => {
      gone = true;
    };
  }, [client, artifact.id, at, again]);

  if (failed) {
    return (
      <Blank title="This page can't be shown">
        <ErrorText>{failed}</ErrorText>
        <Button onClick={() => setAgain(again + 1)}>Try again</Button>
      </Blank>
    );
  }
  if (none) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <p className="px-5 pt-5 text-sm text-quiet">There is no version yet that works. This is its text:</p>
        <pre className="min-h-0 flex-1 overflow-auto px-5 py-3 font-mono text-sm leading-relaxed whitespace-pre-wrap text-quiet [overflow-wrap:anywhere]">{text.slice(0, 60_000)}</pre>
      </div>
    );
  }
  if (!page) return <Blank title="Loading…" />;
  const older = page.n !== version;
  const wrong = (w: Wrong) => {
    if (!older) onWrong(w);
    if (w.kind === "crash") back(page.n);
  };
  return (
    <>
      {older && <p className="border-b border-line bg-raised px-3.5 py-2 text-sm text-quiet">You see version {page.n}, the last one that works.</p>}
      <ClosedFrame
        key={page.n}
        client={client}
        keepsFor={artifact.id}
        onSay={onSay}
        title={artifact.title}
        html={page.html}
        files={files}
        ownLines
        marking={marking}
        onSpot={(spot, line) => {
          // The lines of an older version say nothing about this one.
          const place = line === null || older ? null : placeIn(text, line);
          onSpot(place ? { what: `${spot.what} (${place.what})`.slice(0, 200), text: `${place.text}\n\nWhat is drawn there:\n${spot.text}`.slice(0, 4000) } : spot);
        }}
        onUnmark={onUnmark}
        onWrong={wrong}
        {...(onShown && { onShown })}
        {...(frame && { ref: frame })}
      />
    </>
  );
}
