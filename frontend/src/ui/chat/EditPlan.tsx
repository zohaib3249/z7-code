import { useRef, useState, type ReactNode } from "react";
import { PLAN_LIMITS, REPO_STATES, TEST_KINDS, type PlanVersion } from "../../../../shared/plan.ts";
import { choices } from "../../logic/pick.ts";
import { draftOf, planOfDraft, readDraft, type PlanDraft } from "../../logic/planDraft.ts";
import { Button, Dialog, ErrorText, IconButton } from "../bits.tsx";
import { useAction } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { Select } from "../Select.tsx";
import { FOOT, Part, type Props } from "./PlanPanel.tsx";

/** Kept on this computer until it is saved or thrown away. */
export function useDraft(threadId: string) {
  const key = `plan:${threadId}`;
  const [value, setValue] = useState<PlanDraft | null>(() => {
    try {
      return readDraft(localStorage.getItem(key));
    } catch {
      return null;
    }
  });
  const set = (next: PlanDraft | null) => {
    setValue(next);
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch {
      // full or not allowed: it lives until the page is left
    }
  };
  return { value, set };
}

const AREA = "field field-sizing-content w-full resize-none";

function Area({ name, value, onChange, placeholder, mono = false }: { name: string; placeholder?: string; value: string; onChange: (value: string) => void; mono?: boolean }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm text-quiet">{name}</span>
      <textarea rows={1} value={value} placeholder={placeholder} spellCheck={!mono} onChange={(e) => onChange(e.target.value)} className={`${AREA} ${mono ? "font-mono text-xs leading-5" : ""}`} />
    </label>
  );
}

/** Things of one kind below each other: change, move, remove, add. */
function Rows<T extends { id: string }>({ name, one, add, rows, most, empty, onChange, row }: { name?: string; /** What one of them is called. */ one: string; add: string; rows: readonly T[]; most: number; empty: Omit<T, "id">; onChange: (rows: T[]) => void; row: (row: T, set: (patch: Partial<T>) => void) => ReactNode }) {
  const move = (i: number, by: 1 | -1) => onChange(rows.toSpliced(i, 1).toSpliced(i + by, 0, rows[i]!));
  return (
    <div className="flex flex-col gap-3">
      {name && <span className="text-sm text-quiet">{name}</span>}
      {rows.map((r, i) => (
        <div key={r.id} role="group" aria-label={`${one} ${i + 1}`} className="flex flex-col gap-2 border-t border-line pt-3">
          <div className="-my-1 flex items-center gap-1">
            <span className="flex-1 text-sm text-quiet tabular-nums">{one} {i + 1}</span>
            <IconButton icon="down" label={`Move ${one.toLowerCase()} ${i + 1} up`} disabled={i === 0} className="rotate-180" onClick={() => move(i, -1)} />
            <IconButton icon="down" label={`Move ${one.toLowerCase()} ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)} />
            <IconButton icon="close" label={`Remove ${one.toLowerCase()} ${i + 1}`} onClick={() => onChange(rows.toSpliced(i, 1))} />
          </div>
          {row(r, (patch) => onChange(rows.map((x) => (x.id === r.id ? { ...x, ...patch } : x))))}
        </div>
      ))}
      <Button className="self-start" disabled={rows.length >= most} onClick={() => onChange([...rows, { ...empty, id: crypto.randomUUID() } as T])}>
        <Icon name="plus" size={14} />
        {add}
      </Button>
    </div>
  );
}

export function EditPlan({ client, data: { thread }, connected, newest, from, draft, setDraft, refresh, show }: Props & { newest: PlanVersion; /** The version it was made from. */ from: PlanVersion | undefined; draft: PlanDraft; setDraft: (draft: PlanDraft | null) => void; refresh: () => void }) {
  const save = useAction({ again: true });
  const sent = useRef({ words: "", commandId: "" });
  const change = (patch: Partial<PlanDraft>) => setDraft({ ...draft, ...patch });
  const isOld = draft.itemId !== newest.itemId;
  const started = newest.state === "started";
  const [leaving, setLeaving] = useState(false);
  const changed = from === undefined || JSON.stringify(planOfDraft(draft)) !== JSON.stringify(planOfDraft(draftOf(from)));
  const go = () =>
    void save.run(async () => {
      const plan = planOfDraft(draft);
      const words = JSON.stringify(plan);
      if (sent.current.words !== words) sent.current = { words, commandId: crypto.randomUUID() };
      const answer = await client.request("plans.save", { threadId: thread.id, commandId: sent.current.commandId, itemId: newest.itemId, plan, over: false });
      // Claude was faster by a moment: the note above the buttons says so.
      if (answer.state === "newer") return refresh();
      setDraft(null);
      show({ plan: null });
    });
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex max-w-[928px] flex-col gap-7 px-5 py-4">
          <input aria-label="Title" autoFocus value={draft.title} maxLength={PLAN_LIMITS.line} placeholder="What is there when it is done" onChange={(e) => change({ title: e.target.value })} className={`${AREA} text-lg font-medium`} />
          <Part title="Context">
            <Area name="What is wanted and why" value={draft.summary} onChange={(summary) => change({ summary })} />
            <Area name="Where it is now" value={draft.where} onChange={(where) => change({ where })} />
            <Area name="Decided, one on each line" value={draft.decided} onChange={(decided) => change({ decided })} />
            <Rows
              name="Other repos that use it"
              one="Repo"
              add="Add a repo"
              rows={draft.repos}
              most={PLAN_LIMITS.rows}
              onChange={(repos) => change({ repos })}
              empty={{ repo: "", uses: "", state: "unchecked", why: "" }}
              row={(r, set) => (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <input aria-label="Repo" value={r.repo} maxLength={PLAN_LIMITS.line} placeholder="Repo" onChange={(e) => set({ repo: e.target.value })} className={`${AREA} min-w-40 flex-1`} />
                    <Select aria-label="What happens to it" className="text-sm" value={r.state} onPick={(state) => set({ state })} options={choices(REPO_STATES)} />
                  </div>
                  <Area name="What it uses" value={r.uses} onChange={(uses) => set({ uses })} />
                  <Area name="Why" value={r.why} onChange={(why) => set({ why })} />
                </>
              )}
            />
          </Part>
          <Part title="Logic before">
            <Area name="How it works now, one step on each line. A place goes in brackets at the end, like (src/a.ts:12)" value={draft.before} onChange={(before) => change({ before })} />
          </Part>
          <Part title="Logic after">
            <Area name="How it works when this is done, one step on each line" value={draft.after} onChange={(after) => change({ after })} />
          </Part>
          <Part title="Code changes">
            <Rows
              one="Step"
              add="Add a step"
              rows={draft.steps}
              most={PLAN_LIMITS.steps}
              onChange={(steps) => change({ steps })}
              empty={{ title: "", repo: "", who: "", follows: "", context: "", details: "", done: "", files: [] }}
              row={(s, set) => (
                <>
                  <input aria-label="Step" value={s.title} maxLength={PLAN_LIMITS.line} placeholder="What this step does" onChange={(e) => set({ title: e.target.value })} className={`${AREA} font-medium`} />
                  <div className="flex flex-wrap gap-2">
                    <input aria-label="Who does it" value={s.who} maxLength={PLAN_LIMITS.line} placeholder="Agent that does it" onChange={(e) => set({ who: e.target.value })} className={`${AREA} min-w-40 flex-1`} />
                    <input aria-label="Other repo" value={s.repo} maxLength={PLAN_LIMITS.line} placeholder="Repo, if it is another one" onChange={(e) => set({ repo: e.target.value })} className={`${AREA} min-w-40 flex-1`} />
                    <input aria-label="Skill or rule it follows" value={s.follows} maxLength={PLAN_LIMITS.line} placeholder="Skill or rule it follows" onChange={(e) => set({ follows: e.target.value })} className={`${AREA} min-w-40 flex-1`} />
                  </div>
                  <Area name="What to know first" value={s.context ?? ""} onChange={(context) => set({ context })} />
                  <Area name="What else to do or watch out for" value={s.details} onChange={(details) => set({ details })} />
                  <div className="border-l border-line pl-4">
                    <Rows
                      one="File"
                      add="Add a file"
                      rows={s.files}
                      most={PLAN_LIMITS.files}
                      onChange={(files) => set({ files })}
                      empty={{ path: "", changes: "" }}
                      row={(f, setFile) => (
                        <>
                          <input aria-label="File" value={f.path} maxLength={PLAN_LIMITS.line} spellCheck={false} placeholder="src/a.ts, or for one that is made: src/a.ts, new" onChange={(e) => setFile({ path: e.target.value })} className={`${AREA} font-mono text-xs leading-5`} />
                          <Area name="What changes, one on each line" placeholder="rowsToCsv: puts quotes around a comma. Code goes on the lines below, moved in by four spaces" value={f.changes} onChange={(changes) => setFile({ changes })} mono />
                        </>
                      )}
                    />
                  </div>
                  <Area name="It is done when" value={s.done ?? ""} onChange={(done) => set({ done })} />
                </>
              )}
            />
          </Part>
          <Part title="Test cases">
            <Rows
              one="Test case"
              add="Add a test case"
              rows={draft.tests}
              most={PLAN_LIMITS.rows}
              onChange={(tests) => change({ tests })}
              empty={{ title: "", kind: "new", setup: "", action: "", expect: "", file: "" }}
              row={(t, set) => (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <input aria-label="Test case" value={t.title} maxLength={PLAN_LIMITS.line} placeholder="The case, in a few words" onChange={(e) => set({ title: e.target.value })} className={`${AREA} min-w-40 flex-1 font-medium`} />
                    <Select aria-label="Kind of test" className="text-sm" value={t.kind} onPick={(kind) => set({ kind })} options={choices(TEST_KINDS)} />
                  </div>
                  <Area name="Set up" value={t.setup} onChange={(setup) => set({ setup })} />
                  <Area name="Do" value={t.action} onChange={(action) => set({ action })} />
                  <Area name="Must come out" value={t.expect} onChange={(expect) => set({ expect })} />
                  <input aria-label="Test file" value={t.file} maxLength={PLAN_LIMITS.line} spellCheck={false} placeholder="Test file. Empty when it is looked at by hand" onChange={(e) => set({ file: e.target.value })} className={`${AREA} font-mono text-xs leading-5`} />
                </>
              )}
            />
            <Area name="Run them with" value={draft.command} onChange={(command) => change({ command })} mono />
          </Part>
          <Part title="Risks">
            <Area name="What could go wrong, one on each line. Leave it empty when there is nothing" value={draft.risks} onChange={(risks) => change({ risks })} />
          </Part>
          <Part title="Still open">
            <Area name="What nobody knows yet, one on each line" value={draft.open} onChange={(open) => change({ open })} />
          </Part>
        </div>
      </div>
      <footer className={FOOT}>
        {(isOld || started) && <p className="w-full text-sm text-ask">{started ? "Coding started from the plan while you were editing. Your text can't be saved any more; tell Claude in the chat what should be different." : newest.by === "claude" ? "Claude wrote a newer version while you were editing. If you save yours, it becomes the newest, and Claude's stays readable." : "There is a newer version, saved in another window. If you save this one, it becomes the newest."}</p>}
        <Button type="submit" look="main" disabled={save.phase !== "ready" || !connected || started}>
          {isOld ? "Save mine as the newest" : "Save"}
        </Button>
        {isOld && !started && (
          <Button onClick={() => show({ plan: newest.version })}>
            Read the newer one
          </Button>
        )}
        <Button look="quiet" onClick={() => (changed ? setLeaving(true) : setDraft(null))}>
          {isOld || started ? "Throw mine away" : "Cancel"}
        </Button>
        <ErrorText>{save.error}</ErrorText>
      </footer>
      {leaving && (
        <Dialog title="Throw away what you wrote?" onClose={() => setLeaving(false)}>
          <div className="flex flex-col gap-4 p-4">
            <p>Your changes to the plan are not saved. This can't be taken back.</p>
            <div className="flex gap-2">
              <Button look="main" onClick={() => setDraft(null)}>
                Throw away
              </Button>
              <Button onClick={() => setLeaving(false)}>Keep writing</Button>
            </div>
          </div>
        </Dialog>
      )}
    </form>
  );
}
