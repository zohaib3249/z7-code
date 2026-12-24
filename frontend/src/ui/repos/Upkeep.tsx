import { useState } from "react";
import type { MappedRepo, RepoState, RepoUpdate } from "../../../../shared/protocol.ts";
import { ageLong } from "../../logic/repoAge.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Switch } from "../bits.tsx";
import { useAction, useAnswer, useOnce } from "../hooks.ts";
import { Changes } from "../inbox/DecisionView.tsx";
import { Row } from "../settings/bits.tsx";

/** The built-in automation that keeps the pages true. */
const MERGED = "merged";
const WHAT = "After one of your pull requests is merged, Claude checks if the pages about that repo still fit, and suggests what to change. You read it first. Each check costs a little.";

function useMerged(client: WsClient) {
  const found = useAnswer(client, "automations.list", {}, ["automations"]).data?.automations.find((a) => a.id === MERGED);
  const { run, phase, error } = useAction({ again: true });
  return { on: found?.on ?? null, busy: phase !== "ready", error, turn: (on: boolean) => void run(() => client.request("automations.turn", { id: MERGED, on })) };
}

/** In Settings. */
export function AfterMergeRow({ client }: { client: WsClient }) {
  const { on, busy, error, turn } = useMerged(client);
  return on === null ? null : (
    <Row title="Check the pages after a merge" about={WHAT} below={<ErrorText>{error}</ErrorText>}>
      <Switch on={on} label="Check the pages after a merge" disabled={busy} onChange={turn} />
    </Row>
  );
}

/** On the page about the repos, only while it is off. */
export function AfterMergeOffer({ client }: { client: WsClient }) {
  const { on, busy, error, turn } = useMerged(client);
  return on !== false ? null : (
    <div className="mx-1 flex flex-col items-start gap-2.5 rounded-lg border border-line bg-card p-3 text-sm">
      <p className="text-quiet">These pages get old when code is merged. {WHAT}</p>
      <Button disabled={busy} onClick={() => turn(true)}>
        Switch it on
      </Button>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

/** Are the pages of this repo still true, and bringing them up to date. Nothing when they are. */
export function RepoUpkeep({ client, repo, state }: { client: WsClient; repo: MappedRepo; state: RepoState | null }) {
  const start = useOnce();
  const stop = useAction({ again: true });
  const [reading, setReading] = useState(false);
  const age = state?.ages.find((a) => a.name === repo.name);
  const job = state?.updates.find((u) => u.name === repo.name)?.job;
  const update = job?.result ?? null;
  const running = job?.status === "running";
  const begin = () => start.run((commandId) => client.request("repos.update", { commandId, name: repo.name }));
  if (!age || (age.commits === 0 && !job)) return age?.unknown ? <p className="text-sm text-quiet">{age.unknown}</p> : null;
  return (
    <section aria-label="Are its pages still true?" className="flex flex-col items-start gap-2 rounded-lg border border-line bg-card p-3">
      {age.commits > 0 && <p>{ageLong(age)}</p>}
      {age.files.length > 0 && (
        <details className="w-full text-sm">
          <summary className="cursor-pointer text-quiet hover:text-ink">Which files</summary>
          <ul className="flex flex-col gap-1.5 pt-1.5">
            {age.files.map((f) => (
              <li key={f.path} className="[overflow-wrap:anywhere]">
                <code className="font-mono text-xs">{f.path}</code>
                {f.gone && <span className="text-ask"> is gone</span>}
                <span className="block text-xs text-quiet">Named for {f.proves.map((p) => p.slice(p.indexOf(":") + 1)).join(", ")}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {running ? (
        <div role="status" className="flex flex-wrap items-center gap-3 text-sm text-quiet">
          <p>Claude is reading the changes. This takes a few minutes. You can leave this page, it goes on.</p>
          <Button disabled={stop.phase !== "ready"} onClick={() => void stop.run(() => client.request("jobs.stop", { id: job.id }))}>
            Stop
          </Button>
        </div>
      ) : update?.pull ? (
        <>
          <p className="text-sm">
            A pull request with the new pages is open.{" "}
            <a href={update.pull} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
              Look at it on GitHub
            </a>
            . This goes away when it is merged and the skills repo here has it.
          </p>
          <Button look="quiet" className="-ml-3" disabled={start.busy} onClick={begin}>
            It was closed, start again
          </Button>
        </>
      ) : update ? (
        <Button look="main" onClick={() => setReading(true)}>
          Read what would change
        </Button>
      ) : (
        <>
          <Button disabled={start.busy} onClick={begin}>
            {start.busy ? "Starting…" : "Bring up to date"}
          </Button>
          <p className="text-sm text-quiet">Claude reads these changes and corrects the pages. You read the result before anything is sent. It costs at most $1.</p>
        </>
      )}
      {job?.status === "failed" && <ErrorText>{job.error}</ErrorText>}
      <ErrorText>{start.error ?? stop.error}</ErrorText>
      {reading && update && !update.pull && <ReadUpdate client={client} name={repo.name} id={job!.id} update={update} onClose={() => setReading(false)} />}
    </section>
  );
}

function ReadUpdate({ client, name, id, update, onClose }: { client: WsClient; name: string; id: string; update: RepoUpdate; onClose: () => void }) {
  const send = useOnce();
  const forget = useAction({ again: true });
  const busy = send.busy || forget.phase !== "ready";
  const list = (names: readonly string[]) => (names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", "));
  return (
    <Dialog title={`Pages about ${name}`} onClose={onClose} className="max-h-[92dvh] w-[min(52rem,94vw)]! text-left">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        <div className="flex flex-col gap-1.5">
          <p className="text-base">{update.said}</p>
          <p className="text-sm text-quiet">
            Claude read {update.commits === 1 ? "1 commit" : `${update.commits} commits`}
            {update.notes.length > 0 && ` and the notes of ${list(update.notes)}`}.
          </p>
          {update.left > 0 && <p className="text-sm text-ask">{update.left === 1 ? "1 newer commit" : `${update.left} newer commits`} did not fit. After this is merged, bring the pages up to date once more.</p>}
          {update.partly.length > 0 && <p className="text-sm text-ask">Too long to be read whole: {list(update.partly)}.</p>}
        </div>
        {update.pages.map((p) => (
          <section key={p.path} aria-label={p.path} className="flex flex-col gap-1.5">
            <h3 className="font-medium [overflow-wrap:anywhere]">
              {p.path}
              {p.before === null && ", a new page"}
            </h3>
            <Changes before={p.before} after={p.after} />
          </section>
        ))}
      </div>
      <footer className="flex flex-col gap-2 border-t border-line p-4">
        <ErrorText>{send.error ?? forget.error}</ErrorText>
        <div className="flex flex-wrap justify-end gap-2">
          <Button look="quiet" disabled={busy} onClick={() => void forget.run(async () => (await client.request("jobs.forget", { id }), onClose()))}>
            Throw it away
          </Button>
          <Button look="main" disabled={busy} onClick={() => send.run((commandId) => client.request("repos.sendUpdate", { commandId, id }))}>
            {send.busy ? "Sending…" : "Open a pull request"}
          </Button>
        </div>
      </footer>
    </Dialog>
  );
}
