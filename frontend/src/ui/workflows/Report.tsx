import { useEffect, useState } from "react";
import { type FlowRun, reportHref, reportKind } from "../../../../shared/workflows.ts";
import { Reply } from "../chat/Rows.tsx";
import { Select } from "../Select.tsx";

const MOST_TEXT = 400_000;

/** A report a run kept with upload-artifact: its page in a sandbox of its own, or its data, text or picture. */
export function Report({ run, file }: { run: FlowRun; file: FlowRun["files"][number] }) {
  const [path, setPath] = useState(file.shows[0]!);
  const href = reportHref(run.id, file.name, path);
  const kind = reportKind(path);
  return (
    <div className="flex flex-col overflow-clip rounded-lg border border-line bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        {file.shows.length > 1 ? <Select aria-label="File of the report" className="text-sm" value={path} onPick={setPath} options={file.shows.map((p) => ({ value: p, label: p }))} /> : <span className="text-sm [overflow-wrap:anywhere]">{path}</span>}
        <a href={href} target="_blank" rel="noreferrer" className="ml-auto inline-flex min-h-8 items-center rounded-md px-2 text-sm text-quiet hover:bg-hover hover:text-ink">
          Open in its own window
        </a>
      </div>
      {kind === "page" ? (
        // Its own sandbox: its scripts run, but it can't reach the app or the internet.
        <iframe key={href} title={`${file.name}: ${path}`} src={href} sandbox="allow-scripts allow-popups allow-modals allow-downloads" className="h-[70vh] w-full bg-white" />
      ) : kind === "picture" ? (
        <img src={href} alt={path} className="max-h-[70vh] self-center object-contain p-3" />
      ) : (
        <Words key={href} href={href} kind={kind} />
      )}
    </div>
  );
}

function Words({ href, kind }: { href: string; kind: ReturnType<typeof reportKind> }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    fetch(href, { signal: stop.signal })
      .then(async (r) => (r.ok ? setText((await r.text()).slice(0, MOST_TEXT)) : setError("This file is not kept any more.")))
      .catch(() => stop.signal.aborted || setError("The file could not be read. Open the run again."));
    return () => stop.abort();
  }, [href]);
  if (error !== null) return <p className="px-4 py-3 text-sm text-quiet">{error}</p>;
  if (text === null) return <p className="px-4 py-3 text-sm text-quiet">Reading…</p>;
  if (kind === "text" && /\.(md|markdown)$/i.test(href)) return <div className="max-h-[70vh] overflow-auto px-4 py-3"><Reply text={text} /></div>;
  let shown = text;
  if (kind === "data") {
    try {
      shown = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // shown as it is
    }
  }
  return <pre className="max-h-[70vh] overflow-auto px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{shown}</pre>;
}
