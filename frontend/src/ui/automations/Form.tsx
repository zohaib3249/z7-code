import { useId } from "react";
import type { AgentRow, AutomationFields, RepoName, Trigger } from "../../../../shared/protocol.ts";
import { DAYS, newTrigger, repoLabel, repoValue, STARTS, STOPS, WEEK } from "../../logic/automations.ts";
import { TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { choices } from "../../logic/pick.ts";

const LABEL = "flex min-w-0 flex-col gap-1.5";
const SAYS = "text-sm text-quiet";

/** What one does, where, and when it stops. `whole` = also its name and when it starts, for the user's own. */
export function Form({ f, change, whole, onlyDrafts, repos, agents }: { f: AutomationFields; change: (f: AutomationFields) => void; whole: boolean; onlyDrafts: boolean; repos: readonly RepoName[]; agents: readonly AgentRow[] }) {
  const set = (patch: Partial<AutomationFields>) => change({ ...f, ...patch });
  const all = f.repo && !repos.some((r) => repoValue(r) === repoValue(f.repo)) ? [f.repo, ...repos] : repos;
  const pick = agents.filter((a) => a.used);
  const stops = useId();
  const drafts = f.agent === null || onlyDrafts || f.trigger.kind === "review" || f.trigger.kind === "mention";
  const canOpen = f.agent !== null && f.stop !== "change" && !["comment", "check", "conflict", "commits", "review", "mention"].includes(f.trigger.kind);
  return (
    <>
      {whole && (
        <>
          <label className={LABEL}>
            <span className={SAYS}>Name</span>
            <TextField value={f.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <Starts t={f.trigger} set={(trigger) => set({ trigger })} />
        </>
      )}
      <label className={LABEL}>
        <span className={SAYS}>{f.agent === null ? "What you are told" : "What it does"}</span>
        <textarea rows={2} value={f.what} maxLength={5000} onChange={(e) => set({ what: e.target.value })} className="field field-sizing-content max-h-72 resize-none leading-relaxed" />
      </label>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
        {whole && (
          <label className={LABEL}>
            <span className={SAYS}>Who</span>
            <Select value={f.agent ?? ""} onPick={(v) => set({ agent: v || null })} options={[{ value: "", label: "Nobody, just remind me" }, ...(f.agent !== null && !pick.some((a) => a.name === f.agent) ? [{ value: f.agent, label: f.agent }] : []), ...pick.map((a) => ({ value: a.name, label: a.title, note: a.description }))]} />
          </label>
        )}
        <label className={LABEL}>
          <span className={SAYS}>Where</span>
          <Select value={repoValue(f.repo)} onPick={(v) => set({ repo: all.find((r) => repoValue(r) === v) ?? null })} options={[{ value: "", label: f.trigger.kind === "time" && f.agent !== null ? "Pick a repo" : "All repos" }, ...all.map((r) => ({ value: repoValue(r), label: repoLabel(r, all) }))]} />
        </label>
        {f.agent !== null && (
          <label className={LABEL}>
            <span className={SAYS}>Stop for me</span>
            <Select value={drafts ? "change" : f.stop} disabled={drafts} aria-describedby={drafts ? stops : undefined} onPick={(stop) => set({ stop })} options={choices(STOPS)} />
            {drafts && (
              <span id={stops} className="text-xs text-quiet">
                It only prepares something. You read it and send it.
              </span>
            )}
          </label>
        )}
      </div>
      {whole && canOpen && (
        <label className="flex items-center gap-2.5">
          <input type="checkbox" checked={f.opensPull} onChange={(e) => set({ opensPull: e.target.checked })} />
          Open a pull request with what it changed
        </label>
      )}
    </>
  );
}

function Starts({ t, set }: { t: Trigger; set: (t: Trigger) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className={`${LABEL} flex-[1_1_220px]`}>
        <span className={SAYS}>When</span>
        <Select value={t.kind} onPick={(kind) => set(newTrigger(kind))} options={(Object.keys(STARTS) as Trigger["kind"][]).map((kind) => ({ value: kind, label: STARTS[kind] }))} />
      </label>
      {t.kind === "label" && (
        <label className={`${LABEL} flex-[1_1_140px]`}>
          <span className={SAYS}>Label</span>
          <TextField value={t.label} maxLength={100} onChange={(e) => set({ ...t, label: e.target.value })} />
        </label>
      )}
      {t.kind === "waiting" && (
        <label className={LABEL}>
          <span className={SAYS}>Days</span>
          <TextField type="number" min={1} max={60} value={Number.isNaN(t.days) ? "" : t.days} onChange={(e) => set({ ...t, days: e.target.valueAsNumber })} className="w-24" />
        </label>
      )}
      {t.kind === "time" && (
        <>
          <label className={LABEL}>
            <span className={SAYS}>Time</span>
            <TextField type="time" value={t.at} onChange={(e) => set({ ...t, at: e.target.value })} />
          </label>
          <div role="group" aria-label="Days" className="flex w-full flex-wrap gap-1.5">
            {WEEK.map((d) => {
              const on = t.days.includes(d);
              return (
                <button key={d} type="button" aria-pressed={on} aria-label={DAYS[d]} onClick={() => set({ ...t, days: on ? t.days.filter((x) => x !== d) : [...t.days, d].sort() })} className={`min-h-8 min-w-11 rounded-md border px-2.5 text-sm ${on ? "border-accent bg-picked" : "border-edge text-quiet hover:border-quiet hover:text-ink"}`}>
                  {DAYS[d].slice(0, 3)}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
