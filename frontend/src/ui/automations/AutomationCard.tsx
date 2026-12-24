import { useEffect, useState } from "react";
import type { AgentRow, Automation, AutomationFields, RepoName } from "../../../../shared/protocol.ts";
import { missing, nextText, repoText, STOPS, timeText, whenText, whoText } from "../../logic/automations.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Confirm } from "../Confirm.tsx";
import { Button, ErrorText, Switch } from "../bits.tsx";
import { useAction, useNow, useOnce } from "../hooks.ts";
import { useKept } from "../inbox/kept.ts";
import { Form } from "./Form.tsx";

export interface Lists {
  repos: readonly RepoName[];
  agents: readonly AgentRow[];
}

export function AutomationCard({ client, a, lists, connected }: { client: WsClient; a: Automation; lists: Lists; connected: boolean }) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [said, setSaid] = useState<{ said: string; started: boolean } | null>(null);
  const now = new Date(useNow());
  const turn = useAction({ again: true });
  const run = useOnce();
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), 8000);
    return () => clearTimeout(timer);
  }, [said]);
  return (
    <li className="flex flex-col gap-3 py-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_300px] flex-col">
          <h3 className="font-medium [overflow-wrap:anywhere]">{a.title}</h3>
          <p className="text-sm text-quiet [overflow-wrap:anywhere]">{a.what}</p>
          <p className="pt-1 text-xs text-quiet [overflow-wrap:anywhere]">
            {[a.agentTitle ?? whoText(null), a.own && whenText(a.trigger), repoText(a.repo), a.agent !== null && `Stops: ${STOPS[a.onlyDrafts ? "change" : a.stop].toLowerCase()}`, a.nextAt && nextText(a.nextAt, now), a.last ? `${timeText(a.last.at, now)}: ${a.last.said}` : a.on && "Not run yet"].filter(Boolean).join(" · ")}
          </p>
          {said && (
            <p role="status" className={`pt-1 text-sm ${said.started ? "text-good" : "text-ask"}`}>
              {said.said}
            </p>
          )}
          <ErrorText>{turn.error ?? run.error}</ErrorText>
        </div>
        <div className="flex items-center gap-1">
          <Button look="quiet" disabled={run.busy || !connected} onClick={() => run.run(async (commandId) => setSaid(await client.request("automations.run", { id: a.id, commandId })))}>
            {run.busy ? "Looking…" : "Run now"}
          </Button>
          <Button look="quiet" aria-expanded={open} className="mr-2" onClick={() => setOpen(!open)}>
            {open ? "Close" : "Edit"}
          </Button>
          <Switch on={a.on} label={a.title} disabled={turn.phase !== "ready" || !connected} onChange={(on) => void turn.run(() => client.request("automations.turn", { id: a.id, on }))} />
        </div>
      </div>
      {open && (
        <div>
          <Edit client={client} a={a} lists={lists} connected={connected} done={() => setOpen(false)} remove={a.own ? () => setRemoving(true) : null} />
        </div>
      )}
      {removing && <Remove client={client} a={a} connected={connected} close={() => setRemoving(false)} />}
    </li>
  );
}

/** What was typed stays when the page is left or loaded again, until Done or Close. */
export function Edit({ client, a, lists, connected, done, remove = null }: { client: WsClient; a: Automation; lists: Lists; connected: boolean; done: () => void; remove?: (() => void) | null }) {
  const { title, what, agent, repo, stop, trigger, opensPull } = a;
  const [f, setF, forget] = useKept<AutomationFields>(`automation:${a.id}`, { title, what, agent, repo, stop, trigger, opensPull });
  const save = useOnce();
  const wrong = missing(f);
  return (
    <form
      className="flex flex-col gap-3 pt-1 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (wrong !== null || !connected) return;
        save.run(async (commandId) => {
          await client.request("automations.save", { id: a.id, commandId, fields: f });
          forget();
          done();
        });
      }}
    >
      <Form f={f} change={setF} whole={a.own} onlyDrafts={a.onlyDrafts && !a.own} repos={lists.repos} agents={lists.agents} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {remove && (
          <Button look="quiet" className="mr-auto text-bad!" onClick={remove}>
            Delete
          </Button>
        )}
        <span className="text-sm text-ask">{wrong}</span>
        <Button
          look="quiet"
          onClick={() => {
            forget();
            done();
          }}
        >
          Leave it as it was
        </Button>
        <Button look="main" type="submit" disabled={save.busy || !connected || wrong !== null}>
          {save.busy ? "Saving…" : "Done"}
        </Button>
      </div>
      <ErrorText>{save.error}</ErrorText>
    </form>
  );
}

function Remove({ client, a, connected, close }: { client: WsClient; a: Automation; connected: boolean; close: () => void }) {
  return (
    <Confirm title="Delete this automation?" yes="Delete" disabled={!connected} work={() => client.request("automations.remove", { id: a.id })} onClose={close}>
      “{a.title}” never starts again. The chats it began stay, and one that works now goes on; stop it there if you don’t want that.
    </Confirm>
  );
}
