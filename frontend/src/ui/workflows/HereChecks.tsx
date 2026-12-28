import { useState } from "react";
import type { ChatDraft } from "../../logic/newChat.ts";
import { workflowsHref } from "../../logic/route.ts";
import { fixText, FLOW, mayRun, newest, usual } from "../../logic/workflows.ts";
import { flowWords } from "../../../../shared/flowWords.ts";
import { useWho } from "../../logic/who.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link, Pill } from "../bits.tsx";
import { useAction, useAnswer } from "../hooks.ts";
import { RunRow } from "./Parts.tsx";
import { RunDialog } from "./RunDialog.tsx";

/** The workflows of the repo, run on this computer with the code of this chat: known before anything is pushed. */
export function HereChecks({ client, projectId, branch, connected, draft, toChat }: { client: WsClient; projectId: string; branch: string; connected: boolean; draft: ChatDraft; toChat: () => void }) {
  const who = useWho();
  const all = useAnswer(client, "workflows.get", { projectId }, ["workflows", "files"]).data;
  const { data, error } = useAnswer(client, "workflows.runs", { projectId, branch }, ["workflows"]);
  const [running, setRunning] = useState(false);
  const fix = useAction({ again: true });
  const can = all?.workflows.filter((w) => mayRun(w) && w.jobs.some((j) => j.notHere === null)) ?? [];
  if (!all || (can.length === 0 && !data?.runs.length)) return null;
  const last = newest(data?.runs ?? []);
  const state = (["running", "failed", "partly", "passed"] as const).find((s) => last.some((r) => r.state === s));
  const failed = last.filter((r) => r.state === "failed");
  const ask = () =>
    void fix.run(async () => {
      const texts = await Promise.all(failed.map(async (r) => fixText(await client.request("workflows.run", { id: r.id }))));
      const { text } = draft.getState();
      draft.change({ text: [text.trim(), ...texts.filter((t) => !text.includes(t))].filter(Boolean).join("\n\n") });
      toChat();
    });
  return (
    <section aria-label="Workflows on this computer">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5">
          <h2 className="text-base font-medium">Workflows on this computer</h2>
          {state && <Pill tone={FLOW[state].tone}>{state === "failed" ? `${failed.length} failed` : flowWords(state)}</Pill>}
        </div>
        {can.length > 0 && (
          <Button look="quiet" disabled={!connected} onClick={() => setRunning(true)}>
            Run
          </Button>
        )}
      </div>
      <ErrorText>{error ?? fix.error}</ErrorText>
      {last.length === 0 ? (
        <p className="rows mt-1.5 px-4 py-3 text-sm text-quiet">Not run for this branch yet. Run them here to know before you push.</p>
      ) : (
        <ul className="rows mt-1.5">
          {last.map((r) => (
            <RunRow key={r.id} client={client} r={r} connected={connected} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-2">
        {failed.length > 0 && (
          <Button disabled={fix.phase !== "ready" || !connected} onClick={ask}>
            Let {who} fix it
          </Button>
        )}
        {last.length > 0 && (
          <Link href={workflowsHref(projectId)} className="px-1 text-sm text-quiet underline underline-offset-2 hover:text-ink">
            All runs
          </Link>
        )}
      </div>
      {running && <RunDialog client={client} projectId={projectId} workflows={all.workflows} places={all.places} ticked={usual(all.workflows)} branch={branch} connected={connected} onClose={() => setRunning(false)} stay />}
    </section>
  );
}
