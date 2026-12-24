import { useEffect, useRef, useState } from "react";
import type { Agent, AgentAsked, AgentDraft, AgentList, AgentRef, Job } from "../../../../shared/protocol.ts";
import { nameFrom } from "../../../../shared/agentName.ts";
import { USES } from "../../logic/agentForm.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, Exact } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { useAnswer } from "../hooks.ts";
import { AREA, Hint, type SkillsRepo } from "./frame.tsx";
import { Tree } from "./AgentEditor.tsx";
import { TryDialog } from "./TryDialog.tsx";

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** From a sentence to an agent the user has read. What Claude wrote stays until it is saved or thrown away. */
export function MakeAgent({ client, repo, list, onSaved }: { client: WsClient; repo: SkillsRepo; list: AgentList | null; onSaved: (to: AgentRef, notes: string[]) => void }) {
  const { projectId } = repo;
  const written = useAnswer(client, "agents.written", { projectId }, ["jobs"]);
  if (!written.data) {
    return (
      <Blank title={written.error ? "This can’t be shown" : "Loading…"}>
        <ErrorText>{written.error}</ErrorText>
        {written.error && <Button onClick={written.refresh}>Try again</Button>}
      </Blank>
    );
  }
  const { job } = written.data;
  return <Make key={job?.id ?? "none"} client={client} repo={repo} list={list} job={job} onSaved={onSaved} />;
}

function Make({ client, repo, list, job, onSaved }: { client: WsClient; repo: SkillsRepo; list: AgentList | null; job: Job<AgentAsked, AgentDraft> | null; onSaved: (to: AgentRef, notes: string[]) => void }) {
  const { projectId } = repo;
  const [text, setText] = useState(job?.asked.text ?? "");
  const [forRepo, setForRepo] = useState(job ? job.asked.place === "repo" : projectId !== null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A press that got no answer is repeated, not done twice. */
  const command = useRef(crypto.randomUUID());
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!job) box.current?.focus();
  }, [job]);
  const running = job?.status === "running";
  const draft = running ? null : (job?.result ?? job?.asked.before ?? null);
  const every = list?.homes[0];
  const home = forRepo ? list?.homes[1] : every;

  const run = async (what: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(null);
  };
  const write = (change?: string) =>
    run("write", () => client.request("agents.write", { commandId: command.current, projectId, asked: { text, place: forRepo ? "repo" : (every?.place ?? "computer"), ...(change !== undefined && job ? { before: job.id, change } : {}) } }));

  return (
    <div className="flex max-w-[852px] flex-col gap-5 px-4 py-6 md:px-9">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl font-medium">Make an agent</h2>
        <p className="text-base text-quiet">Say what it should be good at. {projectId === null ? "Claude writes the agent for you to check." : "Claude reads the repo and writes the agent for you to check."}</p>
      </div>
      <div className="flex flex-col gap-2.5 rounded-lg border border-edge bg-card p-3 focus-within:border-quiet/70">
        <textarea ref={box} aria-label="What the agent should be good at" rows={3} maxLength={5000} readOnly={running} value={text} placeholder="Someone who knows our reports code and never breaks the totals" onChange={(e) => setText(e.target.value)} className="field-sizing-content max-h-[40vh] min-h-[4.5em] resize-none bg-transparent text-base outline-none placeholder:text-quiet" />
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Where it can be used" disabled={running} value={forRepo ? "repo" : "every"} onPick={(v) => setForRepo(v === "repo")} options={[...(projectId === null ? [] : [{ value: "repo", label: `Only in ${repo.name}` }]), { value: "every", label: "In every repo" }]} className="max-w-full" />
          <span className="flex-1" />
          {running ? (
            <Button disabled={busy !== null} onClick={() => void run("stop", () => client.request("jobs.stop", { id: job.id }))}>
              Stop
            </Button>
          ) : (
            (!draft || text.trim() !== job?.asked.text) && (
              <Button look="main" disabled={busy !== null || text.trim() === "" || !list} onClick={() => void write()}>
                {busy === "write" ? "Starting…" : draft ? "Write a new one" : "Write it"}
              </Button>
            )
          )}
        </div>
      </div>
      {running && (
        <p role="status" className="text-quiet">
          {job.asked.change ? "Claude is changing it…" : projectId === null ? "Claude is writing it…" : `Claude is reading ${repo.name} and writing it…`} This can take a few minutes. You can leave this page, it goes on.
        </p>
      )}
      {job?.status === "failed" && <ErrorText>{job.error}{draft ? " Below is the agent as it was before." : ""}</ErrorText>}
      {job?.status === "stopped" && <Hint>Stopped.{draft ? " Below is the agent as it was before." : ""}</Hint>}
      <ErrorText>{error}</ErrorText>
      {draft && job && home && (
        <Made
          client={client}
          repo={repo}
          job={job}
          draft={draft}
          folder={home.folder}
          busy={busy !== null}
          onChange={(change) => void write(change)}
          onForget={() => void run("forget", () => client.request("jobs.forget", { id: job.id }))}
          onSave={(name) =>
            void run("save", async () => {
              const saved = await client.request("agents.save", { projectId, agent: { place: home.place, name }, fields: draft.fields, version: null });
              if (!saved.saved) return;
              await client.request("jobs.forget", { id: job.id }).catch(() => undefined); // only tidying up
              onSaved({ place: (saved.agent as Agent).place, name }, saved.notes);
            })
          }
        />
      )}
    </div>
  );
}

function Made({ client, repo, job, draft, folder, busy, onSave, onChange, onForget }: { client: WsClient; repo: SkillsRepo; job: Job<AgentAsked, AgentDraft>; draft: AgentDraft; folder: string; busy: boolean; onSave: (name: string) => void; onChange: (change: string) => void; onForget: () => void }) {
  const [title, setTitle] = useState(draft.title);
  const [open, setOpen] = useState<string | null>("agent.md");
  const [change, setChange] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const name = nameFrom(title);
  const f = draft.fields;
  const looked = [draft.filesRead > 0 && count(draft.filesRead, "file", "files"), draft.changesRead > 0 && (draft.changesRead === 1 ? "the last change" : `the last ${draft.changesRead} changes`)].filter(Boolean);
  const shown = f.context.find((c) => `context/${c.name}` === open);
  const uses = USES.filter((u) => f.uses.includes(u.id)).map((u) => u.text.toLowerCase());
  return (
    <div className="flex flex-col gap-4">
      <div className="text-base leading-relaxed [overflow-wrap:anywhere]">
        {looked.length > 0 && <p className="text-sm text-quiet">Claude read {looked.join(" and ")}.</p>}
        <p>{draft.said}</p>
      </div>
      <Tree folder={`${folder}/${name || "…"}`} self="new" files={f.context.map((c) => ({ name: `context/${c.name}`, note: `new, ${c.always ? "always read" : "read when needed"}`, on: open === `context/${c.name}`, onOpen: () => setOpen(open === `context/${c.name}` ? "agent.md" : `context/${c.name}`) }))} />
      <div className="flex flex-col gap-1.5 border-t border-line pt-4">
        <input aria-label="Name of the agent" value={title} maxLength={50} spellCheck={false} onChange={(e) => setTitle(e.target.value)} className="-mx-2 rounded-md border border-transparent bg-transparent px-2 py-0.5 font-medium hover:border-line focus:border-line" />
        <p>{f.description}</p>
        <Exact className="mt-1 max-h-[45vh] overflow-y-auto">{shown ? shown.text.trimEnd() : f.instructions}</Exact>
        <p className="text-sm text-quiet">
          Can {uses.join(", ") || "only talk"}.{f.helpers.length > 0 && ` Can call ${f.helpers.join(", ")}.`}
          {f.never.length > 0 && ` Never: ${f.never.join("; ")}.`}
          {f.ask.length > 0 && ` Asks you first: ${f.ask.join("; ")}.`}
          {f.stopForOk && ` Stops for your OK: ${f.stopForOk}.`}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button look="main" disabled={busy || name === ""} onClick={() => onSave(name)}>
          Save agent
        </Button>
        <Button disabled={busy || repo.projectId === null} title={repo.projectId === null ? "Open a repo first" : undefined} onClick={() => setTrying(true)}>
          Try it first
        </Button>
        <Button look="quiet" disabled={busy} aria-expanded={change !== null} onClick={() => setChange(change === null ? "" : null)}>
          Change something
        </Button>
        <Button look="quiet" disabled={busy} onClick={onForget}>
          Throw it away
        </Button>
      </div>
      {change !== null && (
        <div className="flex flex-col gap-2">
          <textarea autoFocus aria-label="What should be different" rows={2} maxLength={5000} value={change} placeholder="What should be different?" onChange={(e) => setChange(e.target.value)} className={AREA} />
          <Button className="self-start" disabled={busy || change.trim() === ""} onClick={() => onChange(change)}>
            Change it
          </Button>
        </div>
      )}
      {trying && repo.projectId !== null && <TryDialog client={client} projectId={repo.projectId} repo={repo.name} agent={`draft:${job.id}`} title={draft.title} note="The agent is not saved by this." onClose={() => setTrying(false)} />}
    </div>
  );
}
