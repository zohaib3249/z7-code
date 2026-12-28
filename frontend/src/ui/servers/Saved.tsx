import { useState, type RefObject } from "react";
import { DOCKER_HERE, type SavedCommand } from "../../../../shared/servers.ts";
import { fieldsOf, filled, offeredAt } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Menu, TextField } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAnswer } from "../hooks.ts";
import { KeepDialog } from "./Commands.tsx";
import { SMALL } from "./parts.tsx";

/** Writes into the terminal that is looked at. Gives back why it could not. */
export type Write = (text: string, run: boolean) => string | null;

/** The saved commands beside a terminal: each is written into it with one press. `place` = the id of a server, or the place of Docker or a cluster. */
export function Saved({ client, place, write, off, keep, onKeep }: { client: WsClient; place: string; write: RefObject<Write | null>; /** No terminal is open, or it has ended. */ off: boolean; /** What is being saved or changed. */ keep: Partial<SavedCommand> | null; onKeep: (c: Partial<SavedCommand> | null) => void }) {
  const { data, error } = useAnswer(client, "servers.commands", {}, ["servers"]);
  const servers = useAnswer(client, "servers.list", {}, ["servers"]).data?.servers ?? [];
  const [asking, setAsking] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SavedCommand | null>(null);
  const saved = offeredAt(data?.commands ?? [], place);
  const send = (c: SavedCommand, run: boolean) => {
    const missing = fieldsOf(c.command).some((f) => (values[f] ?? "").trim() === "");
    if (missing) return setAsking(c.id);
    setFailed(write.current ? write.current(filled(c.command, values), run) : "Open a terminal first.");
    setAsking(null);
    setValues({});
  };
  return (
    <aside aria-label="Saved commands" className="flex max-h-[45%] w-full shrink-0 flex-col border-line border-b @2xl:order-last @2xl:max-h-none @2xl:w-72 @2xl:border-b-0 @2xl:border-l">
      <div className="flex min-h-9 shrink-0 items-center gap-2 pr-2 pl-3 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">Saved commands</span>
        <Button look="quiet" className={SMALL} onClick={() => onKeep({ servers: null })}>New</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
        <ErrorText>{failed ?? error}</ErrorText>
        {data && saved.length === 0 && <p className="text-xs text-quiet">None yet. What you save here stands beside every terminal, ready to paste or run.</p>}
        <ul className="rows">
          {saved.map((c) => {
            const open = asking === c.id;
            return (
              <li key={c.id} className="flex flex-col gap-1.5 py-1.5">
                <div className="flex items-center gap-1">
                  <span className="flex min-w-0 flex-1 flex-col" title={c.command}>
                    <span className="truncate text-sm">{c.name}</span>
                    <span className="truncate font-mono text-xs text-quiet">{c.command}</span>
                  </span>
                  {!open && <Send c={c} off={off} send={send} />}
                  <Menu label={`More about ${c.name}`} items={[{ text: "Change", onPick: () => onKeep(c) }, { text: "Delete", tone: "bad", onPick: () => setRemoving(c) }]} />
                </div>
                {open && (
                  <form className="flex flex-col gap-1.5" onSubmit={(e) => (e.preventDefault(), send(c, true))}>
                    {fieldsOf(c.command).map((f, i) => (
                      <label key={f} className="flex items-center gap-2 text-xs text-quiet">
                        <span className="w-20 shrink-0 truncate">{f}</span>
                        <TextField autoFocus={i === 0} type={/pass|secret|token/i.test(f) ? "password" : "text"} value={values[f] ?? ""} onChange={(e) => setValues({ ...values, [f]: e.target.value })} spellCheck={false} autoComplete="off" className="min-w-0 flex-1 font-mono text-sm!" />
                      </label>
                    ))}
                    <div className="flex justify-end gap-1">
                      <Button look="quiet" className={SMALL} onClick={() => (setAsking(null), setValues({}))}>Cancel</Button>
                      <Send c={c} off={off || fieldsOf(c.command).some((f) => (values[f] ?? "").trim() === "")} send={send} />
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {keep && <KeepDialog client={client} first={keep} servers={servers} here={servers.some((s) => s.id === place) ? null : { id: place, name: place === DOCKER_HERE ? "Docker on this computer" : "This cluster" }} onClose={() => onKeep(null)} />}
      {removing && (
        <Confirm title={`Delete “${removing.name}”?`} yes="Delete" work={() => client.request("servers.forgetCommand", { id: removing.id })} onClose={() => setRemoving(null)}>
          Only the saved command goes away. Nothing on a server changes.
        </Confirm>
      )}
    </aside>
  );
}

function Send({ c, off, send }: { c: SavedCommand; off: boolean; send: (c: SavedCommand, run: boolean) => void }) {
  return (
    <span className="flex shrink-0 gap-1">
      <Button look="quiet" className={SMALL} disabled={off} title="Write it into the terminal without running it" aria-label={`Paste ${c.name}`} onClick={() => send(c, false)}>Paste</Button>
      <Button className={SMALL} disabled={off} title="Run it in the terminal now" aria-label={`Run ${c.name}`} onClick={() => send(c, true)}>Run</Button>
    </span>
  );
}
