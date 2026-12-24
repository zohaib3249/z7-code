import { useEffect, useRef, useState } from "react";
import type { Job, RuleAdd, RuleAsked, RuleIdea, RuleQuote, RuleRef } from "../../../../shared/protocol.ts";
import { editsOf } from "../../logic/agentForm.ts";
import { plainError } from "../../logic/errors.ts";
import { editsKey, lookedText, nameOfAdd, ruleHref, triedText, whenText } from "../../logic/ruleForm.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Link, TextField } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { Hint, type SkillsRepo } from "./frame.tsx";

type RuleJob = Job<RuleAsked, RuleIdea>;
const SHORTER = "Shorter";
const GLOBAL = "Make it global";
const LEARN = "Learn from my last pull requests";
const DISAGREE = "Find rules that disagree";
const saidBy = ({ kind, text, change }: RuleAsked) => change ?? (kind === "learn" ? LEARN : kind === "disagree" ? DISAGREE : text);

/** The talk beside the files. It proposes lines, the user adds them. */
export function RuleWriter({ client, repo, base, onAdded }: { client: WsClient; repo: SkillsRepo; base: string; onAdded: (rule: RuleRef, notes: string[]) => void }) {
  const { projectId } = repo;
  const talk = useAnswer(client, "rules.talk", { projectId }, ["jobs"]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A press that got no answer is repeated, not done twice. */
  const command = useRef({ about: "", id: "" });
  const end = useRef<HTMLDivElement>(null);
  const jobs = talk.data?.jobs ?? [];
  const last = jobs.at(-1);
  const running = last?.status === "running" ? last : null;
  const seen = `${last?.id} ${last?.status}`;
  useEffect(() => {
    const box = end.current?.parentElement;
    if (box && last) box.scrollTop = box.scrollHeight;
  }, [seen]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(plainError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const ask = (asked: { kind: RuleAsked["kind"]; text: string; everyRepo?: boolean; before?: string; change?: string }) =>
    run(async () => {
      const about = JSON.stringify(asked);
      if (command.current.about !== about) command.current = { about, id: crypto.randomUUID() };
      await client.request("rules.ask", { commandId: command.current.id, projectId, asked });
      command.current = { about: "", id: "" };
      talk.refresh();
    });
  const send = async () => {
    if (text.trim() !== "" && (await ask({ kind: "say", text }))) setText("");
  };
  const add = async (job: RuleJob, n: number) => {
    // Kept by the editor beside this, which doesn't tell.
    if (editsOf(sessionStorage, editsKey(projectId, job.result!.adds[n]!)).get()) return setError("You have changes in this file that are not saved. Save or undo them first.");
    await run(async () => {
      const { rule, notes } = await client.request("rules.add", { id: job.id, n });
      talk.refresh();
      onAdded(rule, notes);
    });
  };
  return (
    <aside aria-label="Rule writer" className="flex min-h-0 flex-col border-line max-xl:border-t xl:h-full">
      <div className="flex items-center gap-2 px-5 pt-5">
        <h2 className="flex-1 text-base font-medium">Rule writer</h2>
        {jobs.length > 0 && !running && (
          <Button look="quiet" className="-my-2 -ml-3 text-quiet" disabled={busy} onClick={() => void run(() => Promise.all(jobs.map((j) => client.request("jobs.forget", { id: j.id }))))}>
            Clear
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-base leading-relaxed">
        <ErrorText>{talk.error}</ErrorText>
        {talk.data && jobs.length === 0 && <p className="text-quiet">Say what agents keep doing wrong. Claude looks at {projectId === null ? "your rules" : repo.name} and proposes a short rule. Nothing changes until you add it.</p>}
        {jobs.map((job) => (
          <div key={job.id} className="flex flex-col gap-4">
            <p className="max-w-[85%] self-end rounded-lg bg-raised px-4 py-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{saidBy(job.asked)}</p>
            {job.status === "running" && (
              <div role="status" className="flex flex-wrap items-center gap-3 text-quiet">
                <span>{job.asked.kind === "learn" ? "Claude is reading the comments on your pull requests…" : job.asked.kind === "disagree" ? "Claude is reading all rules…" : "Claude is looking and writing…"}</span>
                <Button disabled={busy} onClick={() => void run(() => client.request("jobs.stop", { id: job.id }))}>
                  Stop
                </Button>
              </div>
            )}
            {job.status === "failed" && <ErrorText>{job.error}</ErrorText>}
            {job.status === "stopped" && <Hint>Stopped.</Hint>}
            {job.result && <Answer job={job} idea={job.result} base={base} projectId={projectId} latest={job === last} busy={busy} onAdd={(n) => void add(job, n)} onAsk={(more) => void ask({ kind: job.asked.kind === "learn" ? "say" : job.asked.kind, text: job.asked.text || saidBy(job.asked), ...(job.asked.everyRepo ? { everyRepo: true } : {}), before: job.id, ...more })} />}
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="flex flex-col gap-2 px-5 pt-2 pb-4">
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap gap-1.5">
          <Button disabled={busy || running !== null || projectId === null} title={projectId === null ? "Open a repo first" : undefined} onClick={() => void ask({ kind: "learn", text: "" })}>
            {LEARN}
          </Button>
          <Button disabled={busy || running !== null} onClick={() => void ask({ kind: "disagree", text: "" })}>
            {DISAGREE}
          </Button>
        </div>
        <TextField
          aria-label="Tell the rule writer"
          placeholder="What should agents do differently?"
          value={text}
          maxLength={5000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (running) return setError("Wait until Claude is done, or press Stop.");
            void send();
          }}
          className="w-full"
        />
      </div>
    </aside>
  );
}

function Answer({ job, idea, base, projectId, latest, busy, onAdd, onAsk }: { job: RuleJob; idea: RuleIdea; base: string; projectId: string | null; latest: boolean; busy: boolean; onAdd: (n: number) => void; onAsk: (more: { change: string; everyRepo?: boolean }) => void }) {
  const [change, setChange] = useState<string | null>(null);
  const looked = lookedText(idea);
  const open = idea.adds.some((a) => !a.added);
  const global = projectId === null || job.asked.everyRepo === true || idea.adds.every((a) => a.place === "computer" || a.place === "team");
  return (
    <>
      <div className="[overflow-wrap:anywhere]">
        {looked && <p className="text-sm text-quiet">{looked}</p>}
        <p className="whitespace-pre-wrap">{idea.said}</p>
      </div>
      {idea.disagree?.map((d, n) => (
        <div key={n} className="flex flex-col gap-2 rounded-lg border border-line p-3.5 text-sm">
          <Quote of={d.weaker} base={base} />
          <Quote of={d.stronger} base={base} />
          <p>{d.why}</p>
          <p className="text-quiet">{d.sameFile ? "Both are in the same file, so agents may follow either." : `Agents follow the one in ${d.stronger.title}, it is closer to the repo.`}</p>
        </div>
      ))}
      {idea.adds.map((a, n) => (
        <Add key={n} add={a} many={idea.adds.length > 1} base={base} busy={busy} onAdd={() => onAdd(n)} />
      ))}
      {idea.tried && (
        <div>
          <p>{triedText(idea.tried)}</p>
          {idea.tried.broken.length > 0 && (
            <ul className="mt-1.5 flex flex-col gap-1.5 text-sm">
              {idea.tried.broken.map((b, n) => (
                <li key={n} className="min-w-0">
                  <p className="truncate text-quiet">{b.change}</p>
                  <p className="truncate font-mono text-sm">{b.line}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {latest && open && (
        <div className="flex flex-wrap gap-1.5">
          {idea.adds.length === 1 && (
            <Button look="main" disabled={busy} onClick={() => onAdd(0)}>
              Add rule
            </Button>
          )}
          <Button disabled={busy} onClick={() => onAsk({ change: SHORTER })}>
            {SHORTER}
          </Button>
          {!global && (
            <Button disabled={busy} onClick={() => onAsk({ change: GLOBAL, everyRepo: true })}>
              {GLOBAL}
            </Button>
          )}
          <Button look="quiet" disabled={busy} aria-expanded={change !== null} onClick={() => setChange(change === null ? "" : null)}>
            Change something
          </Button>
        </div>
      )}
      {latest && change !== null && (
        <TextField
          autoFocus
          aria-label="What should be different"
          placeholder="What should be different?"
          value={change}
          maxLength={5000}
          onChange={(e) => setChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || change.trim() === "" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            onAsk({ change: change.trim() });
          }}
          className="w-full"
        />
      )}
    </>
  );
}

function Add({ add, many, base, busy, onAdd }: { add: RuleAdd; many: boolean; base: string; busy: boolean; onAdd: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-quiet [overflow-wrap:anywhere]">
        {add.isNew ? "New file " : "For "}
        <span className="font-mono text-sm">{add.place === "repo" ? `.code/${add.path}` : add.file}</span>. {whenText(add)}
      </p>
      <div className="overflow-hidden rounded-lg border border-line py-2 font-mono text-sm leading-[1.7]">
        {add.lines.split("\n").map((l, i) => (
          <div key={i} className="bg-added px-3 py-px whitespace-pre-wrap text-added-ink [overflow-wrap:anywhere]">
            + {l.replace(/^- /, "")}
          </div>
        ))}
      </div>
      {add.added ? (
        <p role="status" className="text-good">
          Added to <Link href={ruleHref(base, add)} className="underline underline-offset-2">{nameOfAdd(add)}</Link>
        </p>
      ) : (
        many && (
          <Button className="self-start" disabled={busy} onClick={onAdd}>
            Add rule
          </Button>
        )
      )}
    </div>
  );
}

const Quote = ({ of, base }: { of: RuleQuote; base: string }) => (
  <div className="min-w-0">
    <Link href={ruleHref(base, of)} className="text-quiet underline-offset-2 hover:underline">
      {of.title}
    </Link>
    <p className="font-mono text-sm [overflow-wrap:anywhere]">{of.line}</p>
  </div>
);
