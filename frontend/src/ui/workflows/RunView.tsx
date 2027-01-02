import { useState } from "react";
import type { FlowRun } from "../../../../shared/workflows.ts";
import { eventWords } from "../../../../shared/flowWords.ts";
import { sizeText } from "../../logic/artifacts.ts";
import { timeText } from "../../logic/automations.ts";
import { visible } from "../../logic/tools.ts";
import { byText, firstJob, fixText, isGoing, lasted, shortSha } from "../../logic/workflows.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, Link } from "../bits.tsx";
import { Reply } from "../chat/Rows.tsx";
import { goTo, useAction, useAnswer, useNow, useOnce } from "../hooks.ts";
import { Confirm } from "../Confirm.tsx";
import { Icon } from "../icons.tsx";
import { JobLog } from "./Log.tsx";
import { Report } from "./Report.tsx";
import { FlowPill, FlowSign } from "./Parts.tsx";

/** One run: its jobs, what they write while they do, and what it left. `hrefOf` null = the list it is in. */
export function RunView({ client, id, hrefOf, connected, fix }: { client: WsClient; id: string; hrefOf: (id: string | null) => string; connected: boolean; fix: { words: string; go: (text: string, run: FlowRun) => void } }) {
  const { data: run, error, refresh } = useAnswer(client, "workflows.run", { id }, ["workflows"]);
  const [picked, setPicked] = useState<string | null>(null);
  const back = (
    <Link href={hrefOf(null)} className="flex min-h-8 items-center gap-1.5 self-start px-1 text-sm text-quiet hover:text-ink">
      <Icon name="back" size={14} /> All workflows
    </Link>
  );
  if (!run)
    return (
      <>
        {back}
        <Blank title={error ? "This run can’t be shown" : "Loading…"}>
          <ErrorText>{error}</ErrorText>
          {error && <Button onClick={refresh}>Try again</Button>}
        </Blank>
      </>
    );
  const job = run.jobs.find((j) => j.key === picked) ?? firstJob(run.jobs);
  return (
    <div className="@container flex flex-col gap-6">
      {back}
      <Head client={client} run={run} hrefOf={hrefOf} connected={connected} fix={fix} />
      {run.note && <p role={run.state === "failed" ? "alert" : undefined} className={`rows px-4 py-3 [overflow-wrap:anywhere] ${run.state === "failed" ? "text-bad" : ""}`}>{run.note}</p>}
      {run.jobs.length > 0 && job && (
        <div className="flex flex-col items-stretch gap-5 @3xl:flex-row @3xl:items-start">
          <nav aria-label="Jobs" className="flex shrink-0 flex-col gap-0.5 @3xl:sticky @3xl:top-4 @3xl:w-56">
            <h2 className="px-2 pb-1 text-sm font-medium">Jobs</h2>
            {run.jobs.map((j) => (
              <JobButton key={j.key} job={j} on={j.key === job.key} onPick={() => setPicked(j.key)} />
            ))}
          </nav>
          <section aria-label={job.name} className="min-w-0 flex-1">
            <h2 className="flex min-h-7 items-center gap-2 px-1 pb-1.5 font-medium @3xl:hidden">{job.name}</h2>
            <div className="overflow-clip rounded-lg border border-line bg-card">
              <JobLog key={job.key} client={client} id={run.id} job={job} />
            </div>
          </section>
        </div>
      )}
      {run.files.length > 0 && <Kept client={client} run={run} />}
      {run.summary.trim() !== "" && (
        <section aria-label="Summary" className="flex flex-col gap-2">
          <h2 className="px-1 font-medium">Summary</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-card px-4 py-3">
            <Reply text={run.summary} />
          </div>
        </section>
      )}
    </div>
  );
}

function JobButton({ job, on, onPick }: { job: FlowRun["jobs"][number]; on: boolean; onPick: () => void }) {
  const now = useNow(isGoing(job) ? 1_000 : 60_000);
  return (
    <button type="button" aria-current={on ? "true" : undefined} onClick={onPick} className={`flex min-h-8 items-center gap-2.5 rounded-md px-2 text-left text-sm pointer-coarse:min-h-10 ${on ? "bg-hover font-medium" : "hover:bg-hover"}`}>
      <FlowSign state={job.state} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{job.name}</span>
      <span className="shrink-0 text-xs font-normal text-quiet tabular-nums">{lasted(job, now)}</span>
    </button>
  );
}

function Head({ client, run, hrefOf, connected, fix }: { client: WsClient; run: FlowRun; hrefOf: (id: string | null) => string; connected: boolean; fix: { words: string; go: (text: string, run: FlowRun) => void } }) {
  const going = isGoing(run);
  const now = useNow(going ? 1_000 : 30_000);
  const stop = useAction({ again: true });
  const again = useOnce();
  const [deleting, setDeleting] = useState(false);
  const about = [`Run ${run.number}`, `on ${run.branch}`, run.sha && `at ${shortSha(run.sha)}`, run.unsaved > 0 && `with ${run.unsaved} ${run.unsaved === 1 ? "file" : "files"} not committed`].filter(Boolean).join(" ");
  return (
    <header className="flex flex-wrap items-start gap-x-4 gap-y-3 px-1">
      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-3">
          <h1 className="text-xl font-medium [overflow-wrap:anywhere]">{visible(run.name)}</h1>
          <FlowPill state={run.state} />
        </div>
        <p className="[overflow-wrap:anywhere]">{visible(run.title)}</p>
        <p className="text-sm text-quiet [overflow-wrap:anywhere]">
          {about}. {byText(run)}{run.event === "workflow_dispatch" ? "" : `, as if by: ${eventWords(run.event).toLowerCase()}`}. {timeText(run.createdAt, new Date(now))}
          {run.startedAt && `, ${lasted(run, now)}`}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ErrorText>{stop.error ?? again.error}</ErrorText>
        {going ? (
          <Button disabled={stop.phase !== "ready" || !connected} onClick={() => void stop.run(() => client.request("workflows.stop", { id: run.id }))}>
            <Icon name="stop" size={13} />
            {stop.phase === "ready" ? "Stop" : "Stopping…"}
          </Button>
        ) : (
          <>
            {run.state === "failed" && <Button onClick={() => fix.go(fixText(run), run)}>{fix.words}</Button>}
            <Button look="main" disabled={again.busy || !connected} onClick={() => again.run(async (commandId) => goTo(hrefOf((await client.request("workflows.again", { id: run.id, commandId })).id)))}>
              <Icon name="refresh" size={13} />
              {again.busy ? "Starting…" : "Run again"}
            </Button>
            <Button aria-label="Delete this run" onClick={() => setDeleting(true)}>
              Delete
            </Button>
          </>
        )}
        {deleting && (
          <Confirm title="Delete this run?" yes="Delete run" work={() => client.request("workflows.remove", { id: run.id })} then={() => goTo(hrefOf(null))} onClose={() => setDeleting(false)}>
            Run {run.number} is removed from this computer, with its logs and the files it kept.
          </Confirm>
        )}
      </div>
    </header>
  );
}

/** What it kept with upload-artifact. One with a page, data, text or pictures in it opens here as a report. */
function Kept({ client, run }: { client: WsClient; run: FlowRun }) {
  const [open, setOpen] = useState<string | null>(() => run.files.find((f) => f.shows.length > 0)?.name ?? null);
  const [removing, setRemoving] = useState<string | null>(null);
  const shown = run.files.find((f) => f.name === open && f.shows.length > 0);
  return (
    <section aria-label="Files it kept" className="flex flex-col gap-2">
      <h2 className="px-1 font-medium">Files it kept</h2>
      <ul className="rows">
        {run.files.map((f) => (
          <li key={f.name} className="flex min-h-11 items-center gap-3 py-1.5">
            <Icon name="file" size={15} className="shrink-0 text-quiet" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{f.name}</span>
            <span className="text-sm text-quiet tabular-nums">{sizeText(f.bytes)}</span>
            {f.shows.length > 0 && (
              <button type="button" aria-pressed={open === f.name} onClick={() => setOpen(open === f.name ? null : f.name)} className="inline-flex min-h-8 items-center rounded-md px-2 text-sm text-quiet hover:bg-hover hover:text-ink aria-pressed:text-ink">
                {open === f.name ? "Hide" : "Show"}
              </button>
            )}
            <a download href={`/api/workflow-files?${new URLSearchParams({ run: run.id, name: f.name }).toString()}`} className="inline-flex min-h-8 items-center rounded-md px-2 text-sm text-quiet hover:bg-hover hover:text-ink">
              Download
            </a>
            <button type="button" aria-label={`Delete ${f.name}`} onClick={() => setRemoving(f.name)} className="inline-flex min-h-8 items-center rounded-md px-2 text-sm text-quiet hover:bg-hover hover:text-bad">
              Delete
            </button>
          </li>
        ))}
      </ul>
      {shown && <Report key={shown.name} run={run} file={shown} />}
      {removing !== null && (
        <Confirm title="Delete these files?" yes="Delete files" work={() => client.request("workflows.removeKept", { id: run.id, name: removing })} onClose={() => setRemoving(null)}>
          “{removing}” is removed from this computer. The run and its logs stay.
        </Confirm>
      )}
      <p className="px-1 text-xs text-quiet [overflow-wrap:anywhere]">On this computer they are in {run.folder}. A workflow keeps a report with the usual upload-artifact step: a folder with an index.html, JSON, Markdown, text or pictures shows here.</p>
    </section>
  );
}
