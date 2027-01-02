import { useState } from "react";
import type { FlowEnv, FlowInput, Workflow } from "../../../../shared/workflows.ts";
import { eventWords } from "../../../../shared/flowWords.ts";
import { limitText, mayRun, startsText } from "../../logic/workflows.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Switch, TextField } from "../bits.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** What to run, with which code. `ticked` = those that are picked when it opens. */
export function RunDialog({ client, projectId, workflows, branch, ticked, started, connected, onClose }: { client: WsClient; projectId: string; workflows: readonly Workflow[]; branch: string; ticked: readonly string[]; started: (ids: readonly string[]) => void; connected: boolean; onClose: () => void }) {
  const [files, setFiles] = useState<ReadonlySet<string>>(() => new Set(ticked));
  const [event, setEvent] = useState("");
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  /** Null = what the branch's folder has installed. */
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  /** A Python or Node of this computer; "" = what the workflow asks for. */
  const [programs, setPrograms] = useState<{ python: string; node: string }>({ python: "", node: "" });
  const found = useAnswer(client, "workflows.envs", { projectId, branch }, []).data;
  const start = useOnce();
  const picked = workflows.filter((w) => files.has(w.file));
  const events = [...new Set(picked.flatMap((w) => w.events))];
  const how = events.includes(event) ? event : "";
  // The first way each one can be started counts, as nothing else was picked.
  const asks = picked.filter((w) => (how === "" ? w.events[0] : how) === "workflow_dispatch" && w.inputs.length > 0);
  const inputs = [...new Map(asks.flatMap((w) => w.inputs).map((i) => [i.name, i])).values()];
  const valueOf = (i: FlowInput) => typed[i.name] ?? i.usual;
  const missing = picked.length === 0 ? "Pick at least one." : inputs.find((i) => i.needed && valueOf(i).trim() === "") ? `Fill in “${inputs.find((i) => i.needed && valueOf(i).trim() === "")!.name}”.` : null;
  const change = (work: () => void) => {
    start.fresh();
    work();
  };
  const run = () =>
    start.run(async (commandId) => {
      const { ids } = await client.request("workflows.start", { projectId, files: picked.map((w) => w.file), branch, event: how || null, inputs: Object.fromEntries(inputs.map((i) => [i.name, valueOf(i)])), envs: chosen === null && programs.python === "" && programs.node === "" ? null : [...(chosen ?? found?.usual ?? []), ...[programs.python, programs.node].filter(Boolean)], commandId });
      onClose();
      started(ids);
    });
  return (
    <Dialog title="Run workflows" onClose={onClose}>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (missing === null && connected) run();
        }}
      >
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="sr-only">Which ones</legend>
            <ul className="rows">
              {workflows.map((w) => (
                <li key={w.file}>
                  <label className={`flex min-h-10 items-center gap-3 py-2 ${mayRun(w) ? "cursor-pointer" : "opacity-60"}`}>
                    <input
                      type="checkbox"
                      disabled={!mayRun(w)}
                      checked={files.has(w.file)}
                      onChange={() =>
                        change(() => {
                          const next = new Set(files);
                          if (!next.delete(w.file)) next.add(w.file);
                          setFiles(next);
                        })
                      }
                    />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {w.name}
                      <span className="block text-xs text-quiet">{w.problem ?? limitText(w) ?? startsText(w)}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          {events.length > 1 && (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">As if it was started by</span>
              <Select aria-label="As if it was started by" value={how} onPick={(v) => change(() => setEvent(v))} options={[{ value: "", label: "What fits each one" }, ...events.map((e) => ({ value: e, label: eventWords(e) }))]} />
            </div>
          )}
          {found && <Programs envs={found.envs.filter((e) => e.installed)} picked={programs} onChange={(next) => change(() => setPrograms(next))} />}
          {found && <Envs envs={found.envs.filter((e) => !e.installed)} ticked={chosen ?? new Set(found.usual)} onChange={(next) => change(() => setChosen(next))} />}
          {inputs.map((i) => (
            <Field key={i.name} input={i} value={valueOf(i)} onChange={(v) => change(() => setTyped({ ...typed, [i.name]: v }))} />
          ))}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3">
          <span className="mr-auto text-sm text-quiet">{missing ?? "It runs on this computer. Nothing is pushed or deployed from here."}</span>
          <ErrorText>{start.error}</ErrorText>
          <Button look="main" type="submit" disabled={missing !== null || start.busy || !connected}>
            {start.busy ? "Starting…" : picked.length > 1 ? `Run ${picked.length}` : "Run"}
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

/** The Python and Node of this computer, to run with in place of what the workflow asks for. */
function Programs({ envs, picked, onChange }: { envs: readonly FlowEnv[]; picked: { python: string; node: string }; onChange: (next: { python: string; node: string }) => void }) {
  const kinds = (["python", "node"] as const).filter((k) => envs.some((e) => e.kind === k));
  if (kinds.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {kinds.map((k) => (
        <label key={k} className="flex flex-col gap-1">
          <span className="text-sm font-medium">{k === "python" ? "Python" : "Node"}</span>
          <Select aria-label={k === "python" ? "Python" : "Node"} value={picked[k]} onPick={(v) => onChange({ ...picked, [k]: v })} options={[{ value: "", label: "What the workflow asks for" }, ...envs.filter((e) => e.kind === k).map((e) => ({ value: e.path, label: `${e.label} · ${e.name}` }))]} />
        </label>
      ))}
      <p className="text-xs text-quiet">One picked here is used by the workflow’s setup step and by a plain python or node in any step.</p>
    </div>
  );
}

/** What is installed already, to start the run with: an install then only adds what is missing. */
function Envs({ envs, ticked, onChange }: { envs: readonly FlowEnv[]; ticked: ReadonlySet<string>; onChange: (next: ReadonlySet<string>) => void }) {
  if (envs.length === 0) return <p className="text-sm text-quiet">No venv or Node packages are in this repo’s folders yet, so the run installs what it needs itself.</p>;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium">Start with what is installed in the folders</legend>
      <p className="text-xs text-quiet">Each one ticked is copied into the run, so installs only add what is missing, and its programs like python, pip or pytest run by their name. Your folders stay as they are.</p>
      <ul className="rows">
        {envs.map((e) => (
          <li key={e.path}>
            <label className="flex min-h-10 cursor-pointer items-center gap-3 py-2">
              <input
                type="checkbox"
                checked={ticked.has(e.path)}
                onChange={() => {
                  const next = new Set(ticked);
                  if (!next.delete(e.path)) next.add(e.path);
                  onChange(next);
                }}
              />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {`${e.label} · ${e.name}`}
                <span className="block text-xs text-quiet">{`In ${e.where}`}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

function Field({ input: i, value, onChange }: { input: FlowInput; value: string; onChange: (value: string) => void }) {
  const name = `${i.name}${i.needed || i.usual !== "" || i.kind === "pick" ? "" : " (can stay empty)"}`;
  if (i.kind === "yes_no")
    return (
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-sm font-medium">
          {i.name}
          {i.about && <span className="block text-xs font-normal text-quiet">{i.about}</span>}
        </span>
        <Switch label={i.name} on={value === "true"} onChange={(on) => onChange(String(on))} />
      </div>
    );
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium">{name}</span>
      {i.kind === "pick" ? <Select aria-label={i.name} value={value} onPick={onChange} options={i.options.map((o) => ({ value: o, label: o }))} /> : <TextField inputMode={i.kind === "number" ? "decimal" : undefined} value={value} onChange={(e) => onChange(e.target.value)} />}
      {i.about && <span className="text-xs text-quiet">{i.about}</span>}
    </label>
  );
}
