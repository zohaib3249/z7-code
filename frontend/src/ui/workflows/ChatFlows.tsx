import { useEffect, useState } from "react";
import type { Workflow } from "../../../../shared/workflows.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { type Place, placeText } from "../../logic/parts.ts";
import { limitText, mayFollow, mayRun, startsText, unsavedText, usual } from "../../logic/workflows.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Bones, Button, ErrorText, Link, Switch } from "../bits.tsx";
import { useAgain } from "../again.ts";
import { goTo, useAction, useAnswer } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { FlowPill, RunRow } from "./Parts.tsx";
import { Confirm } from "../Confirm.tsx";
import { RunDialog } from "./RunDialog.tsx";
import { RunView } from "./RunView.tsx";

interface Given {
  client: WsClient;
  projectId: string;
  branch: string | null;
  /** It works in the folder the user opened, so its branch is the one that is there now. */
  own: boolean;
  /** Null = the chat works in one repo only. When there are more, each stands here with its own workflows. */
  places: readonly Place[] | null;
  at: string;
  pick: (id: string) => void;
  run: string | null;
  hrefOf: (run: string | null) => string;
  connected: boolean;
  draft: ChatDraft;
  toChat: () => void;
}

/** The workflows of the repo beside a chat, run with the code of that chat as it is now. With more than one repo each has its own section here. */
export function ChatFlows({ client, projectId, branch, own, places, at, pick, run, hrefOf, connected, draft, toChat }: Given) {
  // One repo: keep the flat view, with the related ones (submodules, code-linked) under it.
  if (!places || places.length <= 1) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <OneRepoFlows client={client} projectId={projectId} branch={branch} own={own} run={run} hrefOf={hrefOf} connected={connected} draft={draft} toChat={toChat} />
        {run === null && <RelatedSection client={client} projectId={projectId} branch={branch} own={own} hrefOf={hrefOf} connected={connected} draft={draft} toChat={toChat} />}
      </div>
    );
  }
  // An open run belongs to the repo whose threadId is `at`. Render that one alone; a back link brings the stack back.
  const forOpen = run !== null ? places.find((p) => p.threadId === at) ?? null : null;
  if (forOpen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex min-h-11 items-center justify-between gap-3 border-b border-line px-5 py-1.5">
          <button type="button" onClick={() => pick(at)} className="flex min-h-8 items-center gap-2 text-sm text-quiet hover:text-ink">
            <Icon name="back" size={14} />
            All workflows
          </button>
          <span className="min-w-0 truncate text-sm text-quiet">{placeText(forOpen)}</span>
        </div>
        <OneRepoFlows client={client} projectId={forOpen.part?.projectId ?? projectId} branch={forOpen.branch} own={forOpen.part === null && own} run={run} hrefOf={hrefOf} connected={connected} draft={draft} toChat={toChat} />
      </div>
    );
  }
  // The stack: every repo one under the other, each one its own header. Picking a run opens the single view.
  const main = places.find((p) => p.part === null) ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {places.map((p) => (
        <section key={p.threadId} aria-label={`Workflows in ${placeText(p)}`} className="flex flex-col border-b border-line last:border-b-0">
          <div className="flex min-h-9 items-center gap-2 bg-quiet/30 px-5 py-1.5 text-sm font-medium text-ink">
            <Icon name="folder" size={13} />
            <span className="min-w-0 truncate">{placeText(p)}</span>
          </div>
          <OneRepoFlows client={client} projectId={p.part?.projectId ?? projectId} branch={p.branch} own={p.part === null && own} run={null} hrefOf={(flow) => (pick(p.threadId), hrefOf(flow))} connected={connected} draft={draft} toChat={toChat} onRunPick={() => pick(p.threadId)} />
        </section>
      ))}
      {main && <RelatedSection client={client} projectId={projectId} branch={main.branch} own={own} hrefOf={hrefOf} connected={connected} draft={draft} toChat={toChat} onRunPick={() => pick(main.threadId)} />}
    </div>
  );
}

/**
 * The repos next to this chat's own, each with all its workflows, runs and switches: submodules of the main repo and the repo
 * linked to it under Settings › Code links. A submodule is taken from the chat's copy, on the branch it is on there.
 */
function RelatedSection({ client, projectId, branch, own, hrefOf, connected, draft, toChat, onRunPick }: { client: WsClient; projectId: string; branch: string | null; own: boolean; hrefOf: (run: string | null) => string; connected: boolean; draft: ChatDraft; toChat: () => void; onRunPick?: () => void }) {
  const answer = useAnswer(client, "workflows.related", { projectId }, ["workflows", "files"]);
  const related = answer.data?.related ?? [];
  if (related.length === 0) return null;
  return (
    <div className="flex flex-col border-t border-line">
      {related.map((r) => (
        <section key={r.key} aria-label={`Workflows in ${r.label}`} className="flex flex-col border-b border-line last:border-b-0">
          <div className="flex min-h-9 items-center gap-2 bg-quiet/30 px-5 py-1.5 text-sm font-medium text-ink">
            <Icon name={r.relation === "submodule" ? "folder" : "open"} size={13} />
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="shrink-0 text-xs font-normal text-quiet">{r.relation === "submodule" ? "submodule" : "linked"}</span>
          </div>
          <OneRepoFlows client={client} projectId={r.key} branch={branch} own={own} run={null} hrefOf={hrefOf} connected={connected} draft={draft} toChat={toChat} {...(onRunPick ? { onRunPick } : {})} />
        </section>
      ))}
    </div>
  );
}

interface One {
  client: WsClient;
  projectId: string;
  branch: string | null;
  own: boolean;
  run: string | null;
  hrefOf: (run: string | null) => string;
  connected: boolean;
  draft: ChatDraft;
  toChat: () => void;
  /** When the same stack shows more than one repo, it tells which one was picked so the URL stays on it. */
  onRunPick?: () => void;
}

/** The workflows of one repo, with its runs below. The `<section>` that wraps it decides where it sits in the panel. */
function OneRepoFlows({ client, projectId, branch: named, own, run, hrefOf, connected, draft, toChat, onRunPick }: One) {
  const who = useWho();
  const all = useAnswer(client, "workflows.get", { projectId, ...(named === null || own ? {} : { branch: named }) }, ["workflows", "files"]);
  const place = own ? (all.data?.places.find((p) => p.folder === "own") ?? null) : (all.data?.places[0] ?? null);
  const branch = own || named !== null ? (place?.branch ?? null) : null;
  const runs = useAnswer(client, "workflows.runs", branch === null ? null : { projectId, branch }, ["workflows"]);
  const [clearing, setClearing] = useState(false);
  /** The workflows the dialog opens for: it shows what the run starts with (Python, Node, venvs, node_modules) before it starts. */
  const [asking, setAsking] = useState<readonly string[] | null>(null);
  const workflows = all.data?.workflows ?? [];
  const opened = (ids: readonly string[]) => {
    if (ids.length !== 1) return;
    onRunPick?.();
    goTo(hrefOf(ids[0]!));
  };
  // Always through the dialog: the user sees and picks what the run starts with before it starts.
  const begin = (files: string[]) => setAsking(files);
  const fix = (text: string) => {
    const now = draft.getState().text;
    if (!now.includes(text)) draft.change({ text: [now.trim(), text].filter(Boolean).join("\n\n") });
    toChat();
  };
  // Docker says nothing when it is up.
  const noDocker = workflows.some((w) => w.jobs.some((j) => j.docker !== null));
  useAgain(all, 5_000, noDocker && run === null);
  const checks = usual(workflows);
  const ready = connected && branch !== null;
  return (
    <div className="flex flex-col gap-5 px-5 py-4">
      {run !== null ? (
        <RunView key={run} client={client} id={run} hrefOf={hrefOf} connected={connected} fix={{ words: `Let ${who} fix it`, go: fix }} />
      ) : !all.data ? (
        all.error ? <ErrorText>{all.error}</ErrorText> : <Bones />
      ) : workflows.length === 0 ? (
        <p className="text-quiet">This repo has no workflows. As soon as there is one in .github/workflows, it stands here by itself. You can ask for one in the chat.</p>
      ) : (
        <>
          <section aria-label="Workflows" className="flex flex-col gap-2">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="min-w-0 flex-1 text-sm text-quiet [overflow-wrap:anywhere]">
                {place === null || branch === null ? "This chat has no copy of the repo yet. It gets one with the first message, then they can run here." : `They run on this computer with the code of ${branch}${unsavedText(place)}. Nothing is pushed or deployed.`}
              </p>
              {checks.length > 1 && (
                <Button look="main" disabled={!ready} onClick={() => begin(checks)}>
                  <Icon name="play" size={13} />
                  Run all {checks.length} checks
                </Button>
              )}
            </div>
            <ul className="rows">
              {workflows.map((w) => (
                <FlowRow key={w.file} client={client} projectId={projectId} connected={connected} w={w} hrefOf={(id) => (onRunPick?.(), hrefOf(id))} disabled={!ready} onRun={() => begin([w.file])} />
              ))}
            </ul>
          </section>
          <section aria-label="Runs" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex-1 font-medium">Runs on this branch</h2>
              {runs.data?.runs.some((r) => r.state !== "running" && r.state !== "waiting") && (
                <button type="button" onClick={() => setClearing(true)} className="inline-flex min-h-8 items-center rounded-md px-2 text-sm text-quiet hover:bg-hover hover:text-bad">
                  Delete finished runs
                </button>
              )}
            </div>
            {clearing && (
              <Confirm title="Delete the finished runs?" yes="Delete runs" work={() => client.request("workflows.clear", { projectId })} onClose={() => setClearing(false)}>
                Every run of this repo that is over is removed from this computer, with its logs and the files it kept. Runs that are still going stay.
              </Confirm>
            )}
            <ErrorText>{runs.error}</ErrorText>
            {!runs.data?.runs.length ? (
              <p className="text-sm text-quiet">{branch !== null && !runs.data ? "Loading…" : "Nothing ran yet."}</p>
            ) : (
              <ul className="rows">
                {runs.data.runs.map((r) => (
                  <RunRow key={r.id} client={client} r={r} connected={connected} href={hrefOf(r.id)} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {asking !== null && branch !== null && <RunDialog client={client} projectId={projectId} workflows={asking.length === 1 ? workflows.filter((w) => w.file === asking[0]) : workflows} branch={branch} ticked={asking} started={opened} connected={connected} onClose={() => setAsking(null)} />}
    </div>
  );
}

function FlowRow({ client, projectId, connected, w, hrefOf, disabled, onRun }: { client: WsClient; projectId: string; connected: boolean; w: Workflow; hrefOf: (run: string) => string; disabled: boolean; onRun: () => void }) {
  const auto = useAction({ again: true });
  const limit = limitText(w);
  const docker = useAction({ again: true });
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setStarting(false), 120_000);
    return () => clearTimeout(timer);
  }, [starting]);
  const off = mayRun(w) && w.jobs.some((j) => j.docker === "off");
  const never = w.jobs.length > 0 && w.jobs.every((j) => j.notHere !== null);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="flex min-w-0 flex-[1_1_180px] flex-col">
        <span className="[overflow-wrap:anywhere]">{w.name}</span>
        <span className={`text-xs [overflow-wrap:anywhere] ${w.problem ? "text-bad" : limit ? "text-ask" : "text-quiet"}`}>{w.problem ? `This file can’t be read. ${w.problem}` : (limit ?? startsText(w))}</span>
        <ErrorText>{auto.error ?? docker.error}</ErrorText>
      </span>
      {w.last && (
        <Link href={hrefOf(w.last.id)} className="shrink-0 rounded-md hover:underline" title="Open its last run">
          <FlowPill state={w.last.state} />
        </Link>
      )}
      {mayRun(w) && !never && (w.auto || mayFollow(w)) && (
        <span className="flex items-center gap-2 text-xs text-quiet">
          After each commit
          <Switch label={`Run ${w.name} after each commit on this computer`} on={w.auto} disabled={auto.phase !== "ready" || !connected} onChange={(on) => void auto.run(() => client.request("workflows.auto", { projectId, file: w.file, on }))} />
        </span>
      )}
      {off && (
        <Button disabled={starting || docker.phase !== "ready" || !connected} onClick={() => void docker.run(async () => (await client.request("docker.open", {}), setStarting(true)))}>
          {starting ? "Docker is starting…" : "Start Docker"}
        </Button>
      )}
      {mayRun(w) && !never && (
        <Button disabled={disabled} aria-label={`Run ${w.name}`} onClick={onRun}>
          <Icon name="play" size={12} />
          Run
        </Button>
      )}
    </li>
  );
}
