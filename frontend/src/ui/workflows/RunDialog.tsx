import { useState } from "react";
import type { FlowInput, FlowPlace, Workflow } from "../../../../shared/workflows.ts";
import { eventWords } from "../../../../shared/flowWords.ts";
import { workflowsHref } from "../../logic/route.ts";
import { limitText, mayRun, placeText, startsText } from "../../logic/workflows.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Switch, TextField } from "../bits.tsx";
import { goTo, useOnce } from "../hooks.ts";
import { Select } from "../Select.tsx";

/** What to run, with which code. `ticked` = those that are picked when it opens. */
export function RunDialog({ client, projectId, workflows, places, ticked, fixed = false, started, connected, onClose }: { client: WsClient; projectId: string; workflows: readonly Workflow[]; places: readonly FlowPlace[]; ticked: readonly string[]; /** The branch is known already. */ fixed?: boolean; /** Instead of opening it. */ started?: (ids: readonly string[]) => void; connected: boolean; onClose: () => void }) {
  const [files, setFiles] = useState<ReadonlySet<string>>(() => new Set(ticked));
  const [branch, setBranch] = useState(places[0]?.branch ?? "");
  const [event, setEvent] = useState("");
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const start = useOnce();
  const picked = workflows.filter((w) => files.has(w.file));
  const events = [...new Set(picked.flatMap((w) => w.events))];
  const how = events.includes(event) ? event : "";
  // The first way each one can be started counts, as nothing else was picked.
  const asks = picked.filter((w) => (how === "" ? w.events[0] : how) === "workflow_dispatch" && w.inputs.length > 0);
  const inputs = [...new Map(asks.flatMap((w) => w.inputs).map((i) => [i.name, i])).values()];
  const valueOf = (i: FlowInput) => typed[i.name] ?? i.usual;
  const missing = picked.length === 0 ? "Pick at least one." : branch === "" ? "This repo has no commit yet, so there is nothing to run." : inputs.find((i) => i.needed && valueOf(i).trim() === "") ? `Fill in “${inputs.find((i) => i.needed && valueOf(i).trim() === "")!.name}”.` : null;
  const change = (work: () => void) => {
    start.fresh();
    work();
  };
  const run = () =>
    start.run(async (commandId) => {
      const { ids } = await client.request("workflows.start", { projectId, files: picked.map((w) => w.file), branch, event: how || null, inputs: Object.fromEntries(inputs.map((i) => [i.name, valueOf(i)])), commandId });
      onClose();
      if (started) started(ids);
      else if (ids.length === 1) goTo(workflowsHref(projectId, ids[0]));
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
          {!fixed && <div className="flex flex-col gap-1">
            <span className="text-sm font-medium">Branch</span>
            <Select aria-label="Branch" value={branch} onPick={(v) => change(() => setBranch(v))} options={places.map((p) => ({ value: p.branch, label: p.branch, note: placeText(p) }))} />
            {places.find((p) => p.branch === branch) && <span className="text-xs text-quiet">{placeText(places.find((p) => p.branch === branch)!)}</span>}
          </div>}
          {events.length > 1 && (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">As if it was started by</span>
              <Select aria-label="As if it was started by" value={how} onPick={(v) => change(() => setEvent(v))} options={[{ value: "", label: "What fits each one" }, ...events.map((e) => ({ value: e, label: eventWords(e) }))]} />
            </div>
          )}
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
