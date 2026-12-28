import { useState } from "react";
import { type AgentAccess, type AgentsMay, looksLive } from "../../../../shared/servers.ts";
import { agentsText, MAY } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Link, TextField } from "../bits.tsx";
import { FreeNote, useFree } from "../Free.tsx";
import { Line, Segments } from "../database/ConnectionForm.tsx";
import { useAnswer, useNow, useOnce, useShell } from "../hooks.ts";
import { TickList, Select } from "../Select.tsx";
import { doing, SMALL, type Say } from "./parts.tsx";

const WHAT: Record<AgentsMay, string> = {
  no: "Agents can’t see or do anything here.",
  look: "They see how it is, what runs, logs and files. Files with passwords, keys and secret values stay closed to them, and nothing can be changed.",
  ask: "They look by themselves. Each change comes to you as a question in the chat first.",
  all: "They change things without asking. What destroys, like deleting everything or a namespace, still asks you each time.",
};
const LONG = { open: "Until I switch it off", hour: "For 1 hour", chat: "For one chat" } as const;

/** The button on the page of a server or cluster, and what it opens. */
export function AgentsButton({ client, place, name, agents, cluster, say }: { client: WsClient; place: string; name: string; agents: AgentAccess; /** Its name for kubectl, when it is one. */ cluster?: string; say: Say }) {
  const [open, setOpen] = useState(false);
  const now = useNow();
  const free = useFree(client) === "all";
  const on = agents.may !== "no";
  const stop = () => doing(say, async () => {
    const { stopped } = await client.request("servers.stopAgents", { place });
    say(stopped > 0 ? "Agents are out. What they ran here was ended." : "Agents are out.");
  });
  return (
    <>
      <Button className={`${SMALL} ${free || agents.may === "all" ? "text-ask" : ""}`} onClick={() => setOpen(true)}>
        {free ? "Agents: everything" : agentsText(agents, now)}
      </Button>
      {on && !free && (
        <Button look="quiet" className={SMALL} onClick={() => void stop()}>
          Stop agents here
        </Button>
      )}
      {open && <AgentsDialog client={client} place={place} name={name} agents={agents} {...(cluster !== undefined && { cluster })} say={say} onClose={() => setOpen(false)} />}
    </>
  );
}

function AgentsDialog({ client, place, name, agents, cluster, say, onClose }: { client: WsClient; place: string; name: string; agents: AgentAccess; cluster?: string; say: Say; onClose: () => void }) {
  const live = looksLive(`${name} ${place}`);
  const [may, setMay] = useState<AgentsMay>(agents.may === "no" ? (live ? "look" : "ask") : agents.may);
  const [how, setHow] = useState<keyof typeof LONG>(agents.threadId !== null ? "chat" : agents.until !== null ? "hour" : "open");
  const [chat, setChat] = useState(agents.threadId ?? "");
  const [only, setOnly] = useState<string[]>(agents.namespaces ?? []);
  const [ticking, setTicking] = useState<HTMLElement | null>(null);
  const [typed, setTyped] = useState("");
  const save = useOnce();
  const chats = (useShell(client).data?.threads ?? []).slice(0, 200).map((t) => ({ value: t.id, label: t.title }));
  const namespaces = useAnswer(client, "kube.namespaces", cluster === undefined ? null : { context: cluster }, []);
  const sure = !(may === "all" && live) || typed.trim() === name;
  return (
    <Dialog title={`Agents on ${name}`} onClose={onClose} className="max-h-[92dvh] w-[min(38rem,94vw)]!">
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          save.run(async () => {
            await client.request("servers.letAgents", { place, may, namespaces: only.length > 0 ? only : null, for: may === "no" ? "open" : how, threadId: how === "chat" && may !== "no" ? chat : null, typed: typed || null });
            say(may === "no" ? "Agents may do nothing here now." : "Saved. Agents know it from their next step on.");
            onClose();
          });
        }}
      >
        <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto p-4">
          <FreeNote client={client}>What you pick here counts again once you turn that off.</FreeNote>
          <fieldset className="flex flex-col gap-2.5">
            <legend className="sr-only">What agents may do</legend>
            {(Object.keys(MAY) as AgentsMay[]).map((m) => (
              <label key={m} className="flex cursor-pointer items-start gap-2.5">
                <input type="radio" name="may" checked={may === m} onChange={() => setMay(m)} className="mt-0.5" />
                <span className="min-w-0">
                  {MAY[m]}
                  {live && m === "look" && <span className="text-quiet">, best for this one: real people seem to use it</span>}
                  <span className="block text-sm text-quiet">{WHAT[m]}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {may !== "no" && (
            <>
              <div className="border-t border-line" />
              <Line label="How long">
                <Segments label="How long" value={how} all={LONG} onPick={setHow} />
                {how === "chat" && <Select aria-label="Chat" value={chat} options={chats} onPick={setChat} className="mt-1 max-w-sm" />}
              </Line>
              {cluster !== undefined && (
                <Line label="Namespaces" hint={namespaces.error && "The namespaces can’t be listed now, so this can’t be changed."}>
                  <Button className="max-w-full self-start" disabled={!namespaces.data} onClick={(e) => setTicking(e.currentTarget)}>
                    <span className="truncate">{only.length === 0 ? "All of them" : only.join(", ")}</span>
                  </Button>
                  {ticking && namespaces.data && <TickList label="Namespaces" names={namespaces.data.namespaces} ticked={only} at={ticking} say={(n) => (n === 0 ? "None picked = all" : `${n} picked`)} onClose={(t) => (t && setOnly(t), setTicking(null))} />}
                </Line>
              )}
              {may === "all" && live && (
                <Line label="Type its name" hint={`Real people seem to use this one. Type ${name} to let agents change it without asking.`}>
                  <TextField aria-label="Name of it, to confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
                </Line>
              )}
            </>
          )}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line p-4">
          <ErrorText>{save.error}</ErrorText>
          <Link href="/servers/history" className="mr-auto text-sm text-accent">
            What they did so far
          </Link>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={save.busy || !sure || (may !== "no" && how === "chat" && chat === "")}>
            Save
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}
