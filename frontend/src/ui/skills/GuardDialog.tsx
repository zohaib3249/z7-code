import { useId, useState } from "react";
import type { Guardrail, GuardLevel } from "../../../../shared/protocol.ts";
import { GUARD_KINDS, readGuard, writeGuard } from "../../../../shared/guardWords.ts";
import { plainError } from "../../logic/errors.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { Confirm } from "../Confirm.tsx";
import { Hint, type SkillsRepo } from "./frame.tsx";

/** Add one, or change or remove the given one. */
export function GuardDialog({ client, repo, guardrail, onClose }: { client: WsClient; repo: SkillsRepo; guardrail: Guardrail | null; onClose: () => void }) {
  const was = guardrail?.rule ? readGuard(guardrail.rule) : null;
  const [level, setLevel] = useState<GuardLevel>(guardrail?.level ?? "never");
  const [kind, setKind] = useState(was?.kind ?? GUARD_KINDS[0]!);
  const [rest, setRest] = useState(was?.rest ?? "");
  const [everywhere, setEverywhere] = useState(guardrail ? guardrail.scope !== "repo" : repo.projectId === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [broad, setBroad] = useState(false);
  const [removing, setRemoving] = useState(false);
  const id = useId();
  const change = (set: () => void) => {
    set();
    setError(null);
    setBroad(false);
  };
  const run = async (work: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (await work()) return onClose();
    } catch (err) {
      setError(plainError(err));
    }
    setBusy(false);
  };
  const save = () =>
    run(async () => {
      const { saved } = await client.request("guardrails.save", { projectId: everywhere ? null : repo.projectId, id: guardrail?.id ?? null, level, rule: writeGuard(kind, rest), sure: broad });
      if (!saved) setBroad(true);
      return saved;
    });
  const remove = () => client.request("guardrails.remove", { projectId: everywhere ? null : repo.projectId, id: guardrail!.id });
  const ready = kind.hint === null || kind.optional === true || rest.trim() !== "";
  return (
    <Dialog title={guardrail ? "Change guardrail" : "Add guardrail"} onClose={onClose}>
      <form
        className="flex flex-col gap-4 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void save();
        }}
      >
        <div className="flex flex-wrap gap-2.5">
          <label className="flex flex-[1_1_140px] flex-col gap-1.5 text-sm text-quiet">
            How strict
            <Select autoFocus value={level} onPick={(v) => change(() => setLevel(v))} options={[{ value: "never", label: "Never" }, { value: "ask", label: "Ask me first" }]} />
          </label>
          <label className="flex flex-[1.4_1_180px] flex-col gap-1.5 text-sm text-quiet">
            What
            <Select value={kind.start} onPick={(v) => change(() => setKind(GUARD_KINDS.find((k) => k.start === v)!))} options={GUARD_KINDS.map((k) => ({ value: k.start as string, label: k.label }))} />
          </label>
        </div>
        {kind.hint !== null && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}rest`} className="text-sm text-quiet">
              {{ run: "Which command", change: "Which files", open: "Which files", use: "Which tool" }[kind.start] ?? "Websites that are fine"}
            </label>
            <TextField id={`${id}rest`} value={rest} maxLength={280} spellCheck={false} autoComplete="off" placeholder={kind.hint} onChange={(e) => change(() => setRest(e.target.value))} className="font-mono text-sm" />
            {kind.start === "run" && <Hint>It also stops the command inside another one, like in a longer line. A * stands for anything.</Hint>}
            {kind.start === "change" && <Hint>From the main folder of the repo. A folder means everything in it.</Hint>}
          </div>
        )}
        {guardrail ? (
          <Hint>{everywhere ? "It holds in every repo." : `It holds in ${repo.name} and is kept in the repo, so your team gets it too.`}</Hint>
        ) : (
          <label className="flex flex-col gap-1.5 text-sm text-quiet">
            Where
            <Select value={everywhere ? "every" : "repo"} onPick={(v) => change(() => setEverywhere(v === "every"))} options={[...(repo.projectId === null ? [] : [{ value: "repo", label: `Only in ${repo.name}` }]), { value: "every", label: "In every repo" }]} />
            {!everywhere && <span>It is saved in the repo (.code/guardrails.json). Commit it so your team gets it too.</span>}
          </label>
        )}
        {broad && <p className="text-ask">{level === "never" ? "This stops nearly everything an agent does." : "Agents will ask you before nearly everything they do."} Save it all the same?</p>}
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          {guardrail && (
            <Button look="quiet" className="-ml-3 text-bad!" disabled={busy} onClick={() => setRemoving(true)}>
              Remove
            </Button>
          )}
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={busy || !ready}>
            {busy ? "Saving…" : broad ? "Save all the same" : guardrail ? "Save" : "Add"}
          </Button>
        </div>
      </form>
      {removing && (
        <Confirm title="Remove this guardrail?" yes="Remove" work={remove} then={onClose} onClose={() => setRemoving(false)}>
          Agents may then do this without asking you{everywhere ? ", in every repo" : `, in ${repo.name}, and so may those of your team once the change is committed`}.
        </Confirm>
      )}
    </Dialog>
  );
}
