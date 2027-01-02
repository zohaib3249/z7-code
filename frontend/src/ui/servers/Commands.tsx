import { useEffect, useState } from "react";
import type { CommandRun, SavedCommand, Server } from "../../../../shared/servers.ts";
import { plainError } from "../../logic/errors.ts";
import { keyName } from "../../logic/os.ts";
import { fieldsOf, filled, offeredAt } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Menu, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { Line } from "../database/ConnectionForm.tsx";
import { useAnswer, useOnce } from "../hooks.ts";
import { doing, SMALL, State, type Say } from "./parts.tsx";

/** Type a command or take a saved one, choose servers, and see what each one says. `only` = on the page of one server. */
export function Commands({ client, servers, only, say }: { client: WsClient; servers: readonly Server[]; only: string | null; say: Say }) {
  const { data, error } = useAnswer(client, "servers.commands", {}, ["servers"]);
  const [command, setCommand] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set(only === null ? [] : [only]));
  const [run, setRun] = useState<CommandRun | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [keeping, setKeeping] = useState<Partial<SavedCommand> | null>(null);
  const [removing, setRemoving] = useState<SavedCommand | null>(null);
  const fields = fieldsOf(command);
  const running = run?.servers.some((s) => s.state === "running") ?? false;
  const saved = only === null ? (data?.commands ?? []) : offeredAt(data?.commands ?? [], only);

  useEffect(() => {
    if (runId === null) return;
    let gone = false;
    void (async () => {
      try {
        for (let more = true; more && !gone; ) {
          const now = await client.request("servers.watchRun", { runId });
          if (gone) return;
          setRun(now);
          more = now.servers.some((s) => s.state === "running");
          // Something new comes at once; no need to draw faster than one can read.
          if (more) await new Promise((r) => setTimeout(r, 250));
        }
      } catch (err) {
        if (!gone) setFailed(plainError(err));
      }
    })();
    return () => void (gone = true);
  }, [client, runId]);

  const go = () =>
    void doing(say, async () => {
      setFailed(null);
      const made = await client.request("servers.run", { ids: [...ids], command: filled(command, values) });
      setRun(null);
      setRunId(made.runId);
    });
  const take = (c: SavedCommand) => {
    setCommand(c.command);
    setValues({});
    if (only === null && c.servers) setIds(new Set(c.servers.filter((id) => servers.some((s) => s.id === id))));
  };
  const ready = command.trim() !== "" && ids.size > 0 && fields.every((f) => (values[f] ?? "").trim() !== "") && !running;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-5 p-4">
        <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), ready && go())}>
          <textarea aria-label="Command" className="field min-h-16 w-full resize-y font-mono text-sm!" value={command} onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), ready && go())} placeholder="df -h, or journalctl -u {{service}} -n 50" spellCheck={false} />
          {fields.length > 0 && (
            <div className="flex flex-wrap gap-3">
              {fields.map((f) => (
                <label key={f} className="flex min-w-40 flex-1 flex-col gap-1 text-sm text-quiet">
                  {f}
                  <TextField value={values[f] ?? ""} onChange={(e) => setValues({ ...values, [f]: e.target.value })} spellCheck={false} autoComplete="off" className="font-mono text-sm!" />
                </label>
              ))}
            </div>
          )}
          {only === null && (
            <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
              <legend className="mb-1.5 text-quiet">On which servers</legend>
              {servers.map((s) => (
                <label key={s.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={ids.has(s.id)} onChange={() => { const next = new Set(ids); if (!next.delete(s.id)) next.add(s.id); setIds(next); }} />
                  {s.fields.name}
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" look="main" disabled={!ready}>
              {running ? "Running…" : only === null && ids.size > 1 ? `Run on ${ids.size} servers` : "Run"}
            </Button>
            {running && runId && <Button onClick={() => void client.request("servers.stopRun", { runId })}>Stop</Button>}
            <Button look="quiet" disabled={command.trim() === ""} onClick={() => setKeeping({ command, servers: null })}>
              Save this command
            </Button>
            <span className="text-xs text-quiet max-sm:hidden">{keyName("⌘Return", "Ctrl+Enter")} runs it. It gets no keyboard: use the terminal for what asks something.</span>
          </div>
        </form>
        <ErrorText>{failed}</ErrorText>
        {run?.servers.map((s) => (
          <section key={s.id} aria-label={`Output of ${s.name}`} className="rounded-lg border border-line bg-card">
            <header className="flex min-h-9 items-center gap-3 border-b border-line px-3 text-sm">
              {(only === null || run.servers.length > 1) && <span className="min-w-0 truncate font-medium">{s.name}</span>}
              <State tone={s.state === "done" ? "good" : s.state === "failed" ? "bad" : "quiet"}>{s.state === "running" ? "Running" : s.state === "stopped" ? "Stopped" : s.state === "done" ? "Done" : s.code === null ? "Did not run" : `Failed, it ended with ${s.code}`}</State>
              <span className="ml-auto text-quiet tabular-nums">{s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`}</span>
              <Button look="quiet" className={SMALL} disabled={s.text === ""} onClick={() => void navigator.clipboard.writeText(s.text).then(() => say("Copied."))}>
                Copy
              </Button>
            </header>
            {s.problem && <p className="px-3 py-2 text-sm text-bad">{s.problem}</p>}
            {s.cut && <p className="px-3 pt-2 text-xs text-quiet">The beginning is left out.</p>}
            <pre className="max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{s.text || (s.state === "running" ? "…" : s.problem ? "" : "It wrote nothing.")}</pre>
          </section>
        ))}
        <section className="flex flex-col gap-2">
          <h2 className="px-1 text-sm font-medium">Saved commands</h2>
          <ErrorText>{error}</ErrorText>
          {saved.length === 0 ? (
            <p className="px-1 text-sm text-quiet">None yet. Save one above, or from the history. {"{{service}}"} in a command is asked for each time.</p>
          ) : (
            <div className="rows">
              {saved.map((c) => (
                <div key={c.id} className="flex items-center gap-2 pr-2!">
                  <button type="button" title="Put it in the field above" onClick={() => take(c)} className="flex min-w-0 flex-1 flex-col py-2 text-left hover:text-accent">
                    <span className="truncate text-sm">{c.name}</span>
                    <span className="truncate font-mono text-xs text-quiet">{c.command}</span>
                  </button>
                  {c.servers && <span className="shrink-0 text-xs text-quiet max-sm:hidden">{c.servers.map((id) => servers.find((s) => s.id === id)?.fields.name).filter(Boolean).join(", ")}</span>}
                  <Menu label={`What to do with ${c.name}`} items={[{ text: "Change", onPick: () => setKeeping(c) }, { text: "Delete", tone: "bad", onPick: () => setRemoving(c) }]} />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
      {keeping && <KeepDialog client={client} first={keeping} servers={servers} say={say} onClose={() => setKeeping(null)} />}
      {removing && (
        <Confirm title={`Delete “${removing.name}”?`} yes="Delete" work={() => client.request("servers.forgetCommand", { id: removing.id })} onClose={() => setRemoving(null)}>
          Only the saved command goes away. Nothing on a server changes.
        </Confirm>
      )}
    </div>
  );
}

export function KeepDialog({ client, first, servers, here = null, say, onClose }: { client: WsClient; first: Partial<SavedCommand>; servers: readonly Server[]; /** Docker or a cluster, when it is saved from there. */ here?: { id: string; name: string } | null; say?: Say; onClose: () => void }) {
  const [name, setName] = useState(first.name ?? "");
  const [command, setCommand] = useState(first.command ?? "");
  const [some, setSome] = useState<string[] | null>(first.servers ?? null);
  const once = useOnce();
  return (
    <Dialog title={first.id ? "Change the command" : "Save a command"} onClose={onClose}>
      <form
        className="flex min-h-0 flex-col gap-3.5 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault();
          once.run(async () => {
            await client.request("servers.keepCommand", { id: first.id ?? null, name: name.trim(), command, servers: some });
            say?.("Saved. It is under Commands, and beside every terminal.");
            onClose();
          });
        }}
      >
        <Line label="Name"><TextField aria-label="Name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Last lines of a service" /></Line>
        <Line label="Command" hint="What stands in {{ }} is asked for each time, like {{service}}."><textarea aria-label="Command" className="field min-h-20 w-full resize-y font-mono text-sm!" value={command} onChange={(e) => setCommand(e.target.value)} spellCheck={false} /></Line>
        <Line label="Offer it on">
          <label className="flex min-h-8 items-center gap-2 text-sm"><input type="checkbox" checked={some === null} onChange={(e) => setSome(e.target.checked ? null : [])} /> Everywhere: all servers, Docker and clusters</label>
          {some !== null && [...(here ? [here] : []), ...servers.map((s) => ({ id: s.id, name: s.fields.name }))].map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={some.includes(s.id)} onChange={(e) => setSome(e.target.checked ? [...some, s.id] : some.filter((i) => i !== s.id))} /> {s.name}
            </label>
          ))}
        </Line>
        <ErrorText>{once.error}</ErrorText>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={once.busy || name.trim() === "" || command.trim() === "" || some?.length === 0}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
