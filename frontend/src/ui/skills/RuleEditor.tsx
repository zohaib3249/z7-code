import { useId, useState } from "react";
import type { RuleFields, RuleFile, RuleList, RuleRef, RuleWhen } from "../../../../shared/protocol.ts";
import { nameFrom } from "../../../../shared/agentName.ts";
import { changedMeanwhile } from "../../logic/agentForm.ts";
import { plainError } from "../../logic/errors.ts";
import { editsKey, ruleDifferences, ruleFieldsOf, sameRule, WHENS } from "../../logic/ruleForm.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Button, ErrorText, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { useAnswer } from "../hooks.ts";
import { Confirm } from "../Confirm.tsx";
import { Compare } from "./AgentEditor.tsx";
import { AREA, Hint, Says, useEdits, type SkillsRepo } from "./frame.tsx";

const MONO = `${AREA} field-sizing-content min-h-[220px] p-3! font-mono text-sm! leading-[1.75]!`;

/** Give it a `key` with the repo and the file. */
export function RuleEditor({ client, repo, at, list, firstNotes, onGone }: { client: WsClient; repo: SkillsRepo; at: RuleRef; list: RuleList | null; /** Said when the last save made this file. */ firstNotes: string[]; onGone: () => void }) {
  const { projectId } = repo;
  const opened = useAnswer(client, "rules.get", { projectId, rule: at }, ["rules", "settings"]);
  const [edits, setEdits] = useEdits<RuleFields>(editsKey(projectId, at));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState(firstNotes);
  const [removing, setRemoving] = useState(false);
  const file = opened.data;
  if (!file) {
    return (
      <Blank title={opened.error ? "This file can’t be shown" : "Loading…"}>
        <ErrorText>{opened.error}</ErrorText>
        {opened.error && <Button onClick={opened.refresh}>Try again</Button>}
      </Blank>
    );
  }
  if (at.place === "also") return <Also file={file} />;
  const saved = ruleFieldsOf(file);
  const f = edits?.fields ?? saved;
  const gone = opened.error !== null;
  const dirty = !sameRule(f, saved);
  const moved = dirty && changedMeanwhile(edits, file);
  const row = list?.rules.find((r) => r.place === at.place && r.path === at.path);
  const set = (patch: Partial<RuleFields>) => {
    const fields = { ...f, ...patch };
    setEdits(sameRule(fields, saved) ? null : { version: edits?.version ?? file.version, fields });
    setError(null);
    setNotes([]);
  };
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
      const answer = await client.request("rules.save", { projectId, rule: at, fields: f, version: gone ? null : (edits?.version ?? file.version) });
      if (!answer.saved) return opened.refresh(); // shows both
      setEdits(null);
      setNotes(answer.notes.length > 0 ? answer.notes : ["Saved."]);
      opened.refresh();
    });
  const remove = () =>
    run(async () => {
      const { removed } = await client.request("rules.remove", { projectId, rule: at, version: file.version });
      if (!removed) {
        opened.refresh();
        return setNotes(["The file changed since you opened it, so it was not removed. Look at it again first."]);
      }
      setEdits(null);
      onGone();
    });
  return (
    <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-[1_1_160px] flex-col gap-0.5 [overflow-wrap:anywhere]">
          <h2 className="text-lg font-medium">{(at.place === "computer" || at.place === "team" ? row?.title : null) ?? at.path}</h2>
          <p className="font-mono text-xs text-quiet">{at.place === "repo" ? `.code/${at.path}` : file.file}</p>
        </div>
        {dirty && (
          <Button look="quiet" disabled={busy} onClick={() => setEdits(null)}>
            Undo changes
          </Button>
        )}
        <Button disabled={busy || (!dirty && !gone) || moved} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
      <div className="flex flex-col gap-2 empty:hidden">
        <ErrorText>{error}</ErrorText>
        {gone && <ErrorText>{opened.error} {dirty ? "Your changes are still here: Save writes the file again." : "Save writes it again as you see it here."}</ErrorText>}
        <Says notes={notes} />
        <Says notes={file.problems} />
        {row?.tooLong && file.problems.length === 0 && <Says notes={["All files that are always read are too long together, so agents are told to open this one before they start. Shorter rules work better."]} />}
      </div>
      {moved && <Compare rows={ruleDifferences(f, saved)} onTheirs={() => setEdits(null)} onMine={() => setEdits({ version: file.version, fields: f })} />}
      <When f={f} set={set} />
      <textarea aria-label="Rules" spellCheck={false} value={f.text} onChange={(e) => set({ text: e.target.value })} className={MONO} />
      <Hint>Repo rules win over global rules. Guardrails win over everything.</Hint>
      {!gone && (
        <Button look="quiet" className="-ml-3 self-start text-bad!" disabled={busy} onClick={() => setRemoving(true)}>
          Delete this file
        </Button>
      )}
      {removing && (
        <Confirm title="Delete this file?" yes="Delete" work={remove} onClose={() => setRemoving(false)}>
          {file.file} is deleted from this computer, and agents get your next messages without these rules.
        </Confirm>
      )}
    </div>
  );
}

function When({ f, set }: { f: RuleFields; set: (patch: Partial<RuleFields>) => void }) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
      <label htmlFor={id} className="text-quiet">
        Agents read this
      </label>
      <Select id={id} value={f.when} onPick={(when) => set({ when })} options={WHENS.map((w) => ({ value: w.id, label: w.text }))} className="rounded-md! text-sm" />
      {f.when === "files" && <TextField aria-label="Which files" value={f.files.join(", ")} placeholder="migrations/**, *.sql" spellCheck={false} onChange={(e) => set({ files: e.target.value.split(/,\s?/) })} className="flex-[1_1_200px] font-mono text-sm" />}
      {f.when === "needed" && <TextField aria-label="What it is about" value={f.about ?? ""} maxLength={200} placeholder="reports" onChange={(e) => set({ about: e.target.value })} className="flex-[1_1_200px] text-sm" />}
    </div>
  );
}

function Also({ file }: { file: RuleFile }) {
  return (
    <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <h2 className="text-lg font-medium [overflow-wrap:anywhere]">{file.path}</h2>
      <p className="text-quiet">This file is written for Claude Code, and agents here follow it too. Change it in your editor.</p>
      <Says notes={file.problems} />
      <pre className={`${MONO} whitespace-pre-wrap [overflow-wrap:anywhere]`}>{file.text}</pre>
    </div>
  );
}

const FIRST: RuleFields = { when: "always", files: [], about: null, text: "" };

export function NewRule({ client, repo, list, onMade }: { client: WsClient; repo: SkillsRepo; list: RuleList; onMade: (rule: RuleRef, notes: string[]) => void }) {
  const { projectId } = repo;
  const [kept, keep] = useEdits<RuleFields & { name: string; home: string }>(`rule:new:${projectId}`);
  const f = kept?.fields ?? { ...FIRST, name: "", home: projectId === null ? "every" : "rules" };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const set = (patch: Partial<typeof f>) => {
    setError(null);
    keep({ version: null, fields: { ...f, ...patch } });
  };
  const name = nameFrom(f.name.trim().replace(/\.md$/i, ""));
  const every = f.home === "every" || projectId === null;
  const at: RuleRef = every ? { place: list.everyRepo, path: `${name}.md` } : { place: "repo", path: `${f.home}/${name}.md` };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await client.request("rules.save", { projectId, rule: at, fields: { when: f.when, files: f.files, about: f.about, text: f.text }, version: null });
      if (answer.saved) {
        keep(null);
        return onMade(at, answer.notes);
      }
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-4 px-4 py-5 md:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-[1_1_160px] text-base font-medium">New file</h2>
        <Button look="main" disabled={busy || name === "" || f.text.trim() === ""} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap items-center gap-2.5">
        <label htmlFor={`${id}n`} className="text-quiet">
          Name
        </label>
        <TextField id={`${id}n`} autoFocus value={f.name} maxLength={50} placeholder="ui" onChange={(e) => set({ name: e.target.value, ...(f.when === "always" && /^(ui|tests)$/i.test(e.target.value.trim()) ? { when: e.target.value.trim().toLowerCase() as RuleWhen } : {}) })} className="w-44 text-sm" />
        <Select
          aria-label="Where it holds"
          value={every ? "every" : f.home}
          onPick={(home) => set({ home, ...(home === "docs" ? { when: "needed" as const } : {}) })}
          options={[
            ...(projectId === null
              ? []
              : [
                  { value: "rules", label: `Rules, only in ${repo.name}` },
                  { value: "docs", label: `A page that explains ${repo.name}` },
                ]),
            { value: "every", label: `Rules, in every repo${list.everyRepo === "team" ? " of the team" : ""}` },
          ]}
          className="max-w-full text-sm"
        />
      </div>
      <When f={f} set={set} />
      <textarea aria-label="Rules" spellCheck={false} value={f.text} placeholder={"# UI\n- Every page works at phone width."} onChange={(e) => set({ text: e.target.value })} className={MONO} />
      <Hint>{every ? (list.everyRepo === "team" ? "It is saved in your folder of the skills repo." : "It is saved on this computer only.") : "It is saved in your folder of this repo."}</Hint>
    </div>
  );
}
