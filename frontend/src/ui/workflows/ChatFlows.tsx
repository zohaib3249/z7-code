import { useEffect, useState } from "react";
import type { Workflow } from "../../../../shared/workflows.ts";
import type { ChatDraft } from "../../logic/newChat.ts";
import { type Place, placeText } from "../../logic/parts.ts";
import { asksFirst, limitText, mayFollow, mayRun, startsText, unsavedText, usual } from "../../logic/workflows.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link, Switch } from "../bits.tsx";
import { goTo, useAction, useAnswer, useOnce } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { FlowPill, RunRow } from "./Parts.tsx";
import { RunDialog } from "./RunDialog.tsx";
import { RunView } from "./RunView.tsx";

interface Given {
  client: WsClient;
  projectId: string;
  branch: string | null;
  /** It works in the folder the user opened, so its branch is the one that is there now. */
  own: boolean;
  /** Null = the chat works in one repo only. */
  places: readonly Place[] | null;
  at: string;
  pick: (id: string) => void;
  run: string | null;
  hrefOf: (run: string | null) => string;
  connected: boolean;
  draft: ChatDraft;
  toChat: () => void;
}

/** The workflows of the repo beside a chat, run with the code of that chat as it is now. */
export function ChatFlows({ client, projectId, branch: named, own, places, at, pick, run, hrefOf, connected, draft, toChat }: Given) {
  const who = useWho();
  const all = useAnswer(client, "workflows.get", { projectId, ...(named === null || own ? {} : { branch: named }) }, ["workflows", "files"]);
  const place = own ? (all.data?.places.find((p) => p.folder === "own") ?? null) : (all.data?.places[0] ?? null);
  const branch = own || named !== null ? (place?.branch ?? null) : null;
  const runs = useAnswer(client, "workflows.runs", branch === null ? null : { projectId, branch }, ["workflows"]);
  const [asking, setAsking] = useState<string | null>(null);
  const start = useOnce();
  const workflows = all.data?.workflows ?? [];
  const opened = (ids: readonly string[]) => ids.length === 1 && goTo(hrefOf(ids[0]!));
  const begin = (files: string[]) => {
    const one = workflows.find((w) => files.length === 1 && w.file === files[0]);
    if (one && asksFirst(one)) return setAsking(one.file);
    start.fresh();
    start.run(async (commandId) => opened((await client.request("workflows.start", { projectId, files, branch: branch!, event: null, inputs: {}, commandId })).ids));
  };
  const fix = (text: string) => {
    const now = draft.getState().text;
    if (!now.includes(text)) draft.change({ text: [now.trim(), text].filter(Boolean).join("\n\n") });
    toChat();
  };
  // Docker says nothing when it is up.
  const { refresh } = all;
  const noDocker = workflows.some((w) => w.jobs.some((j) => j.docker !== null));
  useEffect(() => {
    if (!noDocker || run !== null) return;
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [noDocker, run, refresh]);
  const checks = usual(workflows);
  const ready = connected && branch !== null && !start.busy;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
      {places && <Select aria-label="Which repo" value={at} onPick={pick} options={places.map((p) => ({ value: p.threadId, label: placeText(p) }))} className="max-w-full self-start" />}
      {run !== null ? (
        <RunView key={run} client={client} id={run} hrefOf={hrefOf} connected={connected} fix={{ words: `Let ${who} fix it`, go: fix }} />
      ) : !all.data ? (
        all.error ? <ErrorText>{all.error}</ErrorText> : <p className="text-quiet">Loading…</p>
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
            <ErrorText>{start.error}</ErrorText>
            <ul className="rows">
              {workflows.map((w) => (
                <FlowRow key={w.file} client={client} projectId={projectId} connected={connected} w={w} hrefOf={hrefOf} disabled={!ready} onRun={() => begin([w.file])} />
              ))}
            </ul>
          </section>
          <section aria-label="Runs" className="flex flex-col gap-2">
            <h2 className="font-medium">Runs on this branch</h2>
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
      {asking !== null && branch !== null && <RunDialog client={client} projectId={projectId} workflows={workflows.filter((w) => w.file === asking)} branch={branch} ticked={[asking]} started={opened} connected={connected} onClose={() => setAsking(null)} />}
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
