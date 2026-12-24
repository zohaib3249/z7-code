import { useRef, useState } from "react";
import type { DocsDraft } from "../../../../shared/protocol.ts";
import { plainError } from "../../logic/errors.ts";
import { HREF } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact, Link } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Hint, Says, type SkillsRepo } from "./frame.tsx";

export const FIRST_PAGES = "first-pages";

/** In the list, when the team's rules repo says nothing about this repo. */
export function NoPagesYet({ client, repo }: { client: WsClient; repo: SkillsRepo }) {
  const { projectId } = repo;
  return projectId === null ? null : <Box client={client} projectId={projectId} name={repo.name} />;
}
function Box({ client, projectId, name }: { client: WsClient; projectId: string; name: string }) {
  const view = useAnswer(client, "docs.view", { projectId }, ["settings", "jobs", "rules"]).data;
  if (!view?.missing) return null;
  const { job } = view;
  return (
    <div className="mx-3 flex flex-col gap-1.5 border-t border-line pt-3 text-sm">
      <p className="text-quiet">{job?.result?.pull ? `The first pages about ${name} are waiting in a pull request.` : `The skills repo has no pages about ${name} yet, so agents start from the code alone. Claude can read the repo and write the first ones. You read them, then they go to your team as a pull request.`}</p>
      <Link href={`${HREF.rules}/${encodeURIComponent(projectId)}/${FIRST_PAGES}`} className="font-medium underline underline-offset-2">
        {job?.status === "running" ? "Claude is writing them…" : job?.result ? "Look at them" : "Write the first pages"}
      </Link>
    </div>
  );
}

export function FirstPages({ client, repo }: { client: WsClient; repo: SkillsRepo & { projectId: string } }) {
  const { projectId, name } = repo;
  const { data: view, error: loading, refresh } = useAnswer(client, "docs.view", { projectId }, ["settings", "jobs", "rules"]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const commands = useRef({ write: crypto.randomUUID(), send: crypto.randomUUID() });
  const run = async (what: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await work();
      commands.current.write = crypto.randomUUID();
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
    refresh();
  };
  const job = view?.job ?? null;
  const running = job?.status === "running";
  const draft = job?.result;
  return (
    <div className="flex max-w-[852px] flex-col gap-5 px-4 py-6 md:px-9">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl font-medium">First pages about {name}</h2>
        <p className="text-base text-quiet">Claude reads the repo and writes what it is, how it works, its data, its commands and what it is connected to. You read it, then it goes to the skills repo as a pull request.</p>
      </div>
      <ErrorText>{loading}</ErrorText>
      {!view && !loading && <p className="text-quiet">Loading…</p>}
      {view && !view.missing && <p>The skills repo has pages about {name}. You find them in the list.</p>}
      {view?.missing && !draft && !running && (
        <div className="flex flex-wrap items-center gap-3">
          <Button look="main" disabled={busy !== null} onClick={() => void run("write", () => client.request("docs.write", { commandId: commands.current.write, projectId }))}>
            {busy === "write" ? "Starting…" : "Write them"}
          </Button>
          <Hint>It reads the whole repo, so it takes longer and costs more than a usual message.</Hint>
        </div>
      )}
      {running && (
        <div role="status" className="flex flex-wrap items-center gap-3 text-quiet">
          <p>Claude is reading {name} and writing. This can take 20 minutes. You can leave this page, it goes on.</p>
          <Button disabled={busy !== null} onClick={() => void run("stop", () => client.request("jobs.stop", { id: job.id }))}>
            Stop
          </Button>
        </div>
      )}
      {job?.status === "failed" && <ErrorText>{job.error}</ErrorText>}
      {job?.status === "stopped" && <Hint>Stopped.</Hint>}
      <ErrorText>{error}</ErrorText>
      {draft && job && (
        <Draft
          draft={draft}
          busy={busy}
          onSend={() => void run("send", () => client.request("docs.send", { commandId: commands.current.send, id: job.id }))}
          onForget={() => void run("forget", () => client.request("jobs.forget", { id: job.id }))}
        />
      )}
    </div>
  );
}

function Draft({ draft, busy, onSend, onForget }: { draft: DocsDraft; busy: string | null; onSend: () => void; onForget: () => void }) {
  const [open, setOpen] = useState("index.md");
  const page = draft.pages.find((p) => p.path === open) ?? draft.pages[0]!;
  return (
    <>
      <div className="text-base leading-relaxed [overflow-wrap:anywhere]">
        {draft.filesRead > 0 && <p className="text-sm text-quiet">Claude read {draft.filesRead === 1 ? "1 file" : `${draft.filesRead} files`}.</p>}
        <p>{draft.said}</p>
      </div>
      {draft.problems.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="font-medium">Check these</h3>
          <Says notes={draft.problems} />
        </section>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {draft.pull ? (
          <a href={draft.pull} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center rounded-md bg-main px-3 text-sm font-medium text-on-main hover:brightness-110">
            Open the pull request on GitHub
          </a>
        ) : (
          <>
            <Button look="main" disabled={busy !== null} onClick={onSend}>
              {busy === "send" ? "Sending…" : "Open a pull request"}
            </Button>
            <Button look="quiet" disabled={busy !== null} onClick={onForget}>
              Throw it away
            </Button>
          </>
        )}
      </div>
      {draft.pull && <Hint>After it is merged, get the latest of the skills repo on this computer. From then on agents know these pages.</Hint>}
      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Pages" className="tabs">
          {draft.pages.map((p) => (
            <button key={p.path} type="button" role="tab" aria-selected={p === page} onClick={() => setOpen(p.path)}>
              {p.path}
            </button>
          ))}
        </div>
        <Exact className="max-h-[70vh] overflow-y-auto">{page.text.trimEnd()}</Exact>
      </div>
    </>
  );
}
