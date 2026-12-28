import { useState, type ReactNode } from "react";
import type { FlowRunRow, Workflow } from "../../../../shared/workflows.ts";
import { isOver } from "../../../../shared/flowWords.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { newChatHref, workflowsHref } from "../../logic/route.ts";
import { fixFrom, limitText, mayFollow, mayRun, startsText, usual } from "../../logic/workflows.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, Link, PageHead, Pill, Switch } from "../bits.tsx";
import { goTo, useAction, useAnswer, useConnection, useShell } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { FlowPill, RunRow } from "./Parts.tsx";
import { RunDialog } from "./RunDialog.tsx";
import { RunView } from "./RunView.tsx";

const LAST = "z7:workflows";

/** What a repo has in `.github/workflows`, run on this computer. */
export function Workflows({ client, rest, draftOf }: { client: WsClient; /** The repo, and a run of it. */ rest: readonly string[]; draftOf: (about: string) => ChatDraft }) {
  const shell = useShell(client);
  const local = useAnswer(client, "repos.list", {}, ["repos"]).data?.local;
  const connected = useConnection(client) === "open";
  const projects = (shell.data?.projects ?? []).filter((p) => !local?.some((l) => l.projectId === p.id && (l.missing || l.coming || l.plain)));
  const [asked, run] = rest;
  const last = localStorage.getItem(LAST);
  const projectId = asked ?? projects.find((p) => p.id === last)?.id ?? projects[0]?.id ?? null;
  const all = useAnswer(client, "workflows.get", projectId === null ? null : { projectId }, ["workflows", "files", "repos"]);
  const nameOf = (id: string) => local?.find((l) => l.projectId === id)?.github?.name ?? projects.find((p) => p.id === id)?.title ?? "";
  if (!shell.data || !local) return <Blank title="Loading…" />;
  if (projectId === null)
    return (
      <Blank title="No repo on this computer yet">
        <p className="text-quiet">Open a folder or start a chat in a repo from GitHub. Its workflows are found by themselves.</p>
      </Blank>
    );
  const pick = (id: string) => {
    localStorage.setItem(LAST, id);
    goTo(workflowsHref(id));
  };
  return (
    <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-6 px-4 pt-5 pb-10 md:px-8 md:pt-7">
      {run !== undefined ? (
        <RunView key={run} client={client} id={run} hrefOf={(id) => workflowsHref(projectId, id ?? undefined)}
          connected={connected}
          fix={{
            words: "Fix in a chat",
            go: (text, r) => {
              const draft = draftOf(r.projectId);
              if (!draft.getState().text.includes(text)) draft.putBack({ text, files: [], mode: "debug", agent: null, from: fixFrom(r.branch, all.data?.places ?? []) });
              goTo(newChatHref(r.projectId));
            },
          }}
        />
      ) : (
        <Overview
          key={projectId}
          client={client}
          projectId={projectId}
          all={all}
          connected={connected}
          repo={<Select aria-label="Which repo" value={projectId} onPick={pick} options={projects.map((p) => ({ value: p.id, label: nameOf(p.id) }))} className="max-w-60" />}
        />
      )}
    </div>
  );
}

function Overview({ client, projectId, all, repo, connected }: { client: WsClient; projectId: string; all: ReturnType<typeof useAnswer<"workflows.get">>; repo: ReactNode; connected: boolean }) {
  const [file, setFile] = useState("");
  const runs = useAnswer(client, "workflows.runs", { projectId, ...(file === "" ? {} : { file }) }, ["workflows"]);
  const [running, setRunning] = useState<string[] | null>(null);
  const { data } = all;
  const workflows = data?.workflows ?? [];
  const can = workflows.filter(mayRun);
  return (
    <>
      <PageHead title="Workflows" about="The GitHub workflows of a repo, run on this computer. Nothing is pushed or deployed.">
        {repo}
        {can.length > 1 && (
          <Button look="main" disabled={!connected} onClick={() => setRunning(usual(workflows))}>
            <Icon name="play" size={13} />
            Run
          </Button>
        )}
      </PageHead>
      {!data ? (
        <div className="flex flex-col items-start gap-2 px-1">
          {all.error ? <ErrorText>{all.error}</ErrorText> : <p className="text-quiet">Loading…</p>}
          {all.error && <Button onClick={all.refresh}>Try again</Button>}
        </div>
      ) : workflows.length === 0 ? (
        <p className="rows px-4 py-3 text-quiet">This repo has no workflows. As soon as there is one in .github/workflows, it stands here by itself. You can ask for one in a chat.</p>
      ) : (
        <>
          <section aria-label="Found in this repo" className="flex flex-col gap-2">
            <h2 className="px-1 font-medium">Found in this repo</h2>
            <ul className="rows">
              {workflows.map((w) => (
                <Row key={w.file} client={client} projectId={projectId} w={w} connected={connected} onRun={() => setRunning([w.file])} />
              ))}
            </ul>
          </section>
          <History client={client} runs={runs} connected={connected} filter={workflows.length > 1 ? <Select aria-label="Which workflow" value={file} onPick={setFile} options={[{ value: "", label: "All workflows" }, ...workflows.map((w) => ({ value: w.file, label: w.name }))]} className="max-w-52" /> : null} />
        </>
      )}
      {running !== null && data && <RunDialog client={client} projectId={projectId} workflows={workflows} places={data.places} ticked={running} connected={connected} onClose={() => setRunning(null)} />}
    </>
  );
}

function Row({ client, projectId, w, connected, onRun }: { client: WsClient; projectId: string; w: Workflow; connected: boolean; onRun: () => void }) {
  const auto = useAction({ again: true });
  const limit = limitText(w);
  const never = w.jobs.length > 0 && w.jobs.every((j) => j.notHere !== null);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-x-3">
          <span className="font-medium [overflow-wrap:anywhere]">{w.name}</span>
          <span className="font-mono text-xs text-quiet">{w.file}</span>
        </span>
        {w.problem ? <span className="text-sm text-bad [overflow-wrap:anywhere]">This file can’t be read. {w.problem}</span> : <span className="text-sm text-quiet">{startsText(w)}</span>}
        {limit && <span className="text-sm text-ask [overflow-wrap:anywhere]">{limit}</span>}
        {w.keys.length > 0 && !never && <span className="text-sm text-quiet [overflow-wrap:anywhere]">Uses keys that are never given here: {w.keys.join(", ")}</span>}
        <ErrorText>{auto.error}</ErrorText>
      </div>
      {w.last && (
        <Link href={workflowsHref(projectId, w.last.id)} className="rounded-md hover:underline" title="Open its last run">
          <FlowPill state={w.last.state} />
        </Link>
      )}
      {mayRun(w) && !never && (
        <>
          {(w.auto || mayFollow(w)) && (
            <span className="flex items-center gap-2 text-sm text-quiet">
              After each commit
              <Switch label={`Run ${w.name} after each commit on this computer`} on={w.auto} disabled={auto.phase !== "ready" || !connected} onChange={(on) => void auto.run(() => client.request("workflows.auto", { projectId, file: w.file, on }))} />
            </span>
          )}
          <Button disabled={!connected} aria-label={`Run ${w.name}`} onClick={onRun}>
            <Icon name="play" size={12} />
            Run
          </Button>
        </>
      )}
    </li>
  );
}

function History({ client, runs, filter, connected }: { client: WsClient; runs: ReturnType<typeof useAnswer<"workflows.runs">>; filter: ReactNode; connected: boolean }) {
  const all: readonly FlowRunRow[] = runs.data?.runs ?? [];
  const going = all.filter((r) => !isOver(r.state)).length;
  return (
    <section aria-label="Runs" className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center gap-3 px-1">
        <h2 className="font-medium">Runs</h2>
        {going > 0 && <Pill tone="busy">{going} running</Pill>}
        <span className="ml-auto">{filter}</span>
      </div>
      <ErrorText>{runs.error}</ErrorText>
      {all.length === 0 ? (
        <p className="rows px-4 py-3 text-sm text-quiet">{runs.data ? "Nothing ran yet. Press Run, or let one start after each commit." : "Loading…"}</p>
      ) : (
        <ul className="rows">
          {all.map((r) => (
            <RunRow key={r.id} client={client} r={r} connected={connected} />
          ))}
        </ul>
      )}
      {runs.data !== null && runs.data.more > 0 && <p className="px-1 text-xs text-quiet">{runs.data.more} older ones are not shown. The newest 50 are kept.</p>}
    </section>
  );
}
