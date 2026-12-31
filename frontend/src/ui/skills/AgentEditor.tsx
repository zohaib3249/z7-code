import { useId, useState, type ReactNode } from "react";
import { providerOf } from "../../../../shared/providers.ts";
import type { AgentFields, AgentList, AgentRef, ContextFile, SkillList } from "../../../../shared/protocol.ts";
import { changedMeanwhile, differences, fieldsOf, sameFields, USES } from "../../logic/agentForm.ts";
import { plainError } from "../../logic/errors.ts";
import { modelChoices } from "../../logic/models.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, Dialog, ErrorText, IconButton, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { useAnswer } from "../hooks.ts";
import { useSearched, useTickedFirst } from "../long.tsx";
import { useProviders } from "../ModelPicker.tsx";
import { Confirm } from "../Confirm.tsx";
import { AREA, Hint, Label, Says, useEdits, type SkillsRepo } from "./frame.tsx";
import { TryDialog } from "./TryDialog.tsx";

export interface AgentEditorProps {
  client: WsClient;
  repo: SkillsRepo;
  at: AgentRef;
  list: AgentList | null;
  /** It is saved somewhere else now, or gone (null). */
  onMoved: (to: AgentRef | null, notes: string[]) => void;
  /** Said when the last save made this file. */
  firstNotes: string[];
}

/** Give it a `key` with the repo and the agent. */
export function AgentEditor({ client, repo, at, list, onMoved, firstNotes }: AgentEditorProps) {
  const { projectId } = repo;
  const opened = useAnswer(client, "agents.get", { projectId, agent: at }, ["agents", "settings"]);
  const providers = useProviders(client);
  const skills = useAnswer(client, "skills.list", { projectId }, ["agents", "settings"]).data;
  const [edits, setEdits] = useEdits<AgentFields>(`agent:${projectId}/${at.place}/${at.name}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState(firstNotes);
  const [context, setContext] = useState<ContextFile | "new" | null>(null);
  const [trying, setTrying] = useState(false);
  const [removing, setRemoving] = useState(false);
  const id = useId();
  const agent = opened.data;

  if (!agent) {
    return (
      <Blank title={opened.error ? "This agent can’t be shown" : "Loading…"}>
        <ErrorText>{opened.error}</ErrorText>
        {opened.error && <Button onClick={opened.refresh}>Try again</Button>}
      </Blank>
    );
  }
  const saved = fieldsOf(agent);
  const f = edits?.fields ?? saved;
  const gone = opened.error !== null;
  const dirty = !sameFields(f, saved);
  const moved = dirty && changedMeanwhile(edits, agent);
  const own = at.place !== "builtin" && at.place !== "plugin";
  const set = (patch: Partial<AgentFields>) => {
    const fields = { ...f, ...patch };
    setEdits(sameFields(fields, saved) ? null : { version: edits?.version ?? agent.version, fields });
    setError(null);
    setNotes([]);
  };
  const flip = <T,>(all: readonly T[], one: T, on: boolean) => (on ? [...all, one] : all.filter((x) => x !== one));

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotes([]);
    try {
      await work();
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(false);
  };
  const save = () =>
    run(async () => {
      const answer = await client.request("agents.save", { projectId, agent: at, fields: f, version: gone ? null : (edits?.version ?? agent.version) });
      if (!answer.saved) return opened.refresh(); // shows both
      setEdits(null);
      const to = { place: answer.agent.place, name: answer.agent.name };
      if (to.place !== at.place) return onMoved(to, answer.notes);
      setNotes(answer.notes.length > 0 ? answer.notes : ["Saved."]);
      opened.refresh();
    });
  const remove = () =>
    run(async () => {
      const { removed } = await client.request("agents.remove", { projectId, agent: at, version: agent.version });
      if (!removed) {
        opened.refresh();
        return setNotes(["The file changed since you opened it, so it was not removed. Look at it again first."]);
      }
      setEdits(null);
      onMoved(null, []);
    });

  const canHelp = (list?.agents ?? []).filter((a) => a.used && a.name !== at.name && a.name !== "lead" && a.name !== "rule-writer").map((a) => ({ name: a.name, title: a.title }));
  const everyone = f.helpers.includes("all");
  const helpers = [...canHelp, ...f.helpers.filter((h) => h !== "all" && h !== "repo" && !canHelp.some((c) => c.name === h)).map((name) => ({ name, title: `${name} (not there)` }))];
  const row = list?.agents.find((a) => a.place === at.place && a.name === at.name);
  const instead = row && !row.used;
  const place = { builtin: null, plugin: agent.folder, computer: "For every repo, only on this computer", team: "For every repo, in the skills repo", teamRepo: `Only in ${repo.name}, in the skills repo`, repo: `Only in ${repo.name}` }[at.place];

  return (
    <div className="flex max-w-[820px] flex-col gap-6 px-4 py-6 md:px-9">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-[1_1_160px]">
          <h2 className="text-xl font-medium [overflow-wrap:anywhere]">{agent.title}</h2>
          {place && <Hint>{place}</Hint>}
        </div>
        {dirty && (
          <Button look="quiet" disabled={busy} onClick={() => setEdits(null)}>
            Undo changes
          </Button>
        )}
        {row?.pick !== false && (
          <Button disabled={projectId === null} title={projectId === null ? "Open a repo first" : undefined} onClick={() => setTrying(true)}>
            Try it in a chat
          </Button>
        )}
        <Button look="main" disabled={busy || (!dirty && !gone) || moved} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>

      <div className="flex flex-col gap-2 empty:hidden">
        <ErrorText>{error}</ErrorText>
        {gone && <ErrorText>{opened.error} {dirty ? "Your changes are still here: Save writes the file again." : "Save writes it again as you see it here."}</ErrorText>}
        <Says notes={notes} />
        {!own && dirty && <Hint>This agent comes with {at.place === "plugin" ? "a plugin" : "the app"}. Saving makes your own copy of it for every repo.</Hint>}
        {instead && <p className="text-sm text-ask">Not used in {repo.name}: another one with the same name, closer to the repo, takes its place.</p>}
        <Says notes={agent.problems} />
      </div>

      {moved && <Both mine={f} theirs={saved} onTheirs={() => setEdits(null)} onMine={() => setEdits({ version: agent.version, fields: f })} />}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}for`}>Use it for</Label>
        <TextField id={`${id}for`} value={f.description} maxLength={500} onChange={(e) => set({ description: e.target.value })} className="w-full" />
        <Hint>The team reads this line to decide when to call this agent.</Hint>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}how`}>How it works</Label>
        <textarea id={`${id}how`} rows={5} value={f.instructions} onChange={(e) => set({ instructions: e.target.value })} className={`${AREA} field-sizing-content max-h-[60vh] min-h-[138px] resize-y`} />
      </div>

      <div className="flex flex-wrap gap-x-9 gap-y-6">
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1.5">
          <Label>Its folder</Label>
          <Tree folder={own ? agent.folder : agent.name} files={f.context.map((c) => ({ name: `context/${c.name}`, note: c.always ? "always read" : "read when needed", onOpen: () => setContext(c) }))} self="this page" />
          <div>
            <Button look="quiet" onClick={() => setContext("new")}>
              Add context
            </Button>
          </div>
          <div className="flex flex-col gap-1.5 pt-2">
            <Label>Its own guardrails</Label>
            <Guards never={f.never} ask={f.ask} onChange={(g) => set(g)} />
          </div>
        </div>

        <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-4">
          <Checks legend="Can use">
            {USES.map((u) => (
              <Check key={u.id} on={f.uses.includes(u.id)} onChange={(on) => set({ uses: flip(f.uses, u.id, on) })}>
                {u.text}
              </Check>
            ))}
          </Checks>
          {!f.uses.includes("change") && f.uses.includes("commands") && <Hint>Commands that only look run by themselves, and commands that change files are refused. Where the app can’t tell, like a script or a test run, it asks you.</Hint>}
          {f.uses.length === 0 && <Hint>Without any of these it can only talk.</Hint>}
          <Checks legend="Can call for help">
            <Check on={everyone} onChange={(on) => set({ helpers: flip(f.helpers, "all", on) })}>
              Every agent
            </Check>
            {!everyone && (
              <Check on={f.helpers.includes("repo")} onChange={(on) => set({ helpers: flip(f.helpers, "repo", on) })}>
                The repo’s own agents
              </Check>
            )}
            {!everyone &&
              helpers.map((h) => (
                <Check key={h.name} on={f.helpers.includes(h.name)} onChange={(on) => set({ helpers: flip(f.helpers, h.name, on) })}>
                  {h.title}
                </Check>
              ))}
          </Checks>
          <Hint>{f.helpers.length === 0 ? "It works alone and starts no other agent." : everyone ? "It hands parts of its work to them, several at once. None of them may do more than this agent may." : "In a chat it can also start a helper that only looks things up."}</Hint>
          <SkillChecks skills={skills} picked={f.skills} onChange={(next) => set({ skills: next })} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}model`}>Model</Label>
            <Select id={`${id}model`} value={f.model ?? ""} onPick={(v) => set({ model: v || null })} options={[{ value: "", label: "The one picked in the chat" }, ...modelChoices(providers, f.model)]} className="text-sm" />
            {f.model !== null && providerOf(f.model) !== "claude" && <Hint>Chats with any program can start it. It works with this model, and its answer comes back to the chat.</Hint>}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}stop`}>When it stops for your OK</Label>
            <textarea id={`${id}stop`} rows={2} maxLength={500} value={f.stopForOk ?? ""} placeholder="before a commit" onChange={(e) => set({ stopForOk: e.target.value || null })} className={`${AREA} field-sizing-content min-h-8 `} />
            <Hint>It is told this in your words. For something it must never skip, add a guardrail.</Hint>
          </div>
        </div>
      </div>

      {own && !gone && (
        <div className="border-t border-line pt-4">
          <Button look="quiet" className="-ml-3 text-bad!" disabled={busy} onClick={() => setRemoving(true)}>
            Delete this agent
          </Button>
        </div>
      )}
      {removing && (
        <Confirm title={`Delete the agent ${agent.title}?`} yes="Delete" work={remove} onClose={() => setRemoving(false)}>
          Its files are deleted from {agent.folder}. Chats that use it keep their copy.
        </Confirm>
      )}

      {context && (
        <ContextDialog
          file={context === "new" ? null : context}
          taken={f.context.map((c) => c.name)}
          onClose={() => setContext(null)}
          onDone={(next) => {
            const old = context === "new" ? null : context;
            set({ context: old ? f.context.flatMap((c) => (c.name !== old.name ? [c] : next ? [next] : [])) : next ? [...f.context, next] : f.context });
            setContext(null);
          }}
        />
      )}
      {trying && projectId !== null && <TryDialog client={client} projectId={projectId} repo={repo.name} agent={at.name} title={agent.title} {...(dirty ? { note: "Your changes are not saved, so it tries the agent without them." } : instead ? { note: "The one that takes its place answers." } : {})} onClose={() => setTrying(false)} />}
    </div>
  );
}

/** The file changed while the user had changes of their own: both, side by side, and the user decides. */
export function Both({ mine, theirs, onMine, onTheirs }: { mine: AgentFields; theirs: AgentFields; onMine: () => void; onTheirs: () => void }) {
  return <Compare rows={differences(mine, theirs)} onMine={onMine} onTheirs={onTheirs} />;
}
export function Compare({ rows, onMine, onTheirs }: { rows: { what: string; mine: string; theirs: string }[]; onMine: () => void; onTheirs: () => void }) {
  const side = "min-w-0 flex-[1_1_220px] rounded-md bg-raised p-2.5 text-sm whitespace-pre-wrap [overflow-wrap:anywhere] max-h-60 overflow-y-auto";
  return (
    <section aria-label="Changed meanwhile" className="flex flex-col gap-3 rounded-lg border border-ask p-4">
      <p className="text-ask">The file changed since you started. Nothing was written over.</p>
      {rows.map((r) => (
        <div key={r.what} className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{r.what}</span>
          <div className="flex flex-wrap gap-2">
            <div className={side}>
              <p className="mb-1 text-xs text-quiet">Yours</p>
              {r.mine || <span className="text-quiet">Nothing</span>}
            </div>
            <div className={side}>
              <p className="mb-1 text-xs text-quiet">In the file now</p>
              {r.theirs || <span className="text-quiet">Nothing</span>}
            </div>
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button onClick={onMine}>Keep mine, then save</Button>
        <Button onClick={onTheirs}>Take what is in the file</Button>
      </div>
    </section>
  );
}

export function Tree({ folder, files, self }: { folder: string; files: { name: string; note: string; onOpen?: () => void; on?: boolean }[]; self: string }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line px-3 py-2 font-mono text-xs leading-[2] whitespace-pre">
      <div>{folder.replace(/\/$/, "")}/</div>
      <div className="text-quiet">{`  agent.md  ${self}`}</div>
      {files.map((x) =>
        x.onOpen ? (
          <button key={x.name} type="button" aria-expanded={x.on} onClick={x.onOpen} className={`block w-full text-left hover:text-ink ${x.on ? "text-ink" : "text-quiet"}`}>
            {`  ${x.name}  ${x.note}`}
          </button>
        ) : (
          <div key={x.name} className="text-quiet">{`  ${x.name}  ${x.note}`}</div>
        ),
      )}
    </div>
  );
}

export const Checks = ({ legend, children }: { legend: string; children: ReactNode }) => (
  <fieldset className="flex flex-wrap gap-x-5 gap-y-0.5">
    <legend className="pb-1 font-medium">{legend}</legend>
    {children}
  </fieldset>
);
export const Check = ({ on, onChange, children, title }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode; title?: string }) => (
  <label title={title} className="flex min-h-7 items-center gap-2 pointer-coarse:min-h-10">
    <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
    {children}
  </label>
);

function SkillChecks({ skills, picked, onChange }: { skills: SkillList | null; picked: string[]; onChange: (picked: string[]) => void }) {
  const there = (skills?.skills ?? []).filter((s) => s.used);
  const list = useSearched(useTickedFirst(there, (s) => s.name, picked), (s) => `${s.name} ${s.description}`, "Search skills");
  const missing = skills ? picked.filter((p) => !there.some((s) => s.name === p)) : [];
  if (there.length + picked.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <Checks legend="Skills it starts with">
        {list.find}
        {list.found.length === 0 && there.length > 0 && <Hint>Nothing has these words.</Hint>}
        {list.shown.map((s) => (
          <Check key={s.name} title={s.description} on={picked.includes(s.name)} onChange={(on) => onChange(on ? [...picked, s.name] : picked.filter((x) => x !== s.name))}>
            {s.name}
          </Check>
        ))}
        {missing.map((name) => (
          <Check key={name} on onChange={() => onChange(picked.filter((x) => x !== name))}>
            <span className="text-ask">{name} (not there)</span>
          </Check>
        ))}
        {list.more}
      </Checks>
      <Hint>It can open the others by itself when they fit.</Hint>
    </div>
  );
}

/** Lines like "change migrations/**" or "run terraform apply". */
function Guards({ never, ask, onChange }: { never: string[]; ask: string[]; onChange: (next: { never: string[]; ask: string[] }) => void }) {
  const [typed, setTyped] = useState("");
  const [level, setLevel] = useState<"never" | "ask">("never");
  const add = () => {
    const text = typed.trim();
    if (text === "") return;
    onChange(level === "never" ? { never: [...new Set([...never, text])], ask } : { never, ask: [...new Set([...ask, text])] });
    setTyped("");
  };
  const row = (text: string, of: "never" | "ask") => (
    <li key={`${of}${text}`} className="flex items-center gap-2 text-sm">
      <span className={`shrink-0 ${of === "never" ? "text-bad" : "text-ask"}`}>{of === "never" ? "Never" : "Ask me first"}</span>
      <span className="min-w-0 flex-1 font-mono [overflow-wrap:anywhere]">{text}</span>
      <IconButton icon="close" label={`Remove ${text}`} onClick={() => onChange(of === "never" ? { never: never.filter((x) => x !== text), ask } : { never, ask: ask.filter((x) => x !== text) })} />
    </li>
  );
  return (
    <>
      {never.length + ask.length > 0 && (
        <ul className="flex flex-col">
          {never.map((t) => row(t, "never"))}
          {ask.map((t) => row(t, "ask"))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="How strict" value={level} onPick={setLevel} options={[{ value: "never", label: "Never" }, { value: "ask", label: "Ask me first" }]} className="px-2.5! text-sm" />
        <TextField
          aria-label="New guardrail"
          value={typed}
          placeholder="change migrations/**"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
          className="flex-[1_1_140px] font-mono text-sm"
        />
        <Button disabled={typed.trim() === ""} onClick={add}>
          Add
        </Button>
      </div>
      <Hint>On top of the ones for every agent. Start with change, read, run or use.</Hint>
    </>
  );
}

function ContextDialog({ file, taken, onDone, onClose }: { file: ContextFile | null; taken: string[]; onDone: (file: ContextFile | null) => void; onClose: () => void }) {
  const [name, setName] = useState(file?.name ?? "");
  const [text, setText] = useState(file?.text ?? "");
  const [always, setAlways] = useState(file?.always ?? false);
  const [error, setError] = useState<string | null>(null);
  const done = () => {
    const full = /\.md$/i.test(name.trim()) ? name.trim() : `${name.trim().replace(/\s+/g, "-")}.md`;
    if (!/^[A-Za-z0-9][\w.-]{0,60}\.md$/.test(full)) return setError("Give it a name with letters, numbers and dashes, for example examples.md.");
    if (full.toLowerCase() !== file?.name.toLowerCase() && taken.some((t) => t.toLowerCase() === full.toLowerCase())) return setError("There is already a file with this name. Pick another one.");
    if (text.trim() === "") return setError("Write what the agent should know.");
    onDone({ name: full, text: text.endsWith("\n") ? text : `${text}\n`, always });
  };
  return (
    <Dialog title={file ? file.name : "Add context"} onClose={onClose} className="max-h-[90vh] w-[min(46rem,94vw)]!">
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <label className="flex flex-col gap-1.5 text-sm text-quiet">
          Name of the file
          <TextField autoFocus={!file} value={name} placeholder="examples.md" spellCheck={false} autoComplete="off" onChange={(e) => setName(e.target.value)} className="bg-page! font-mono text-sm" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-quiet">
          What the agent should know
          <textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} className={`${AREA} font-mono text-sm text-ink`} />
        </label>
        <Check on={always} onChange={setAlways}>
          Always read it. Otherwise the agent opens it when it needs it
        </Check>
        <ErrorText>{error}</ErrorText>
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-line p-4">
        {file && (
          <Button look="quiet" className="text-bad!" onClick={() => onDone(null)}>
            Take it out
          </Button>
        )}
        <span className="flex-1" />
        <Button onClick={onClose}>Cancel</Button>
        <Button look="main" onClick={done}>
          {file ? "Done" : "Add"}
        </Button>
      </footer>
    </Dialog>
  );
}
