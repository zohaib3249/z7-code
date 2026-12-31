import type { RepoName } from "../../../../shared/protocol.ts";
import { onCount, repoValue } from "../../logic/automations.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { AddOwn } from "../automations/AddOwn.tsx";
import { AutomationCard } from "../automations/AutomationCard.tsx";
import { Runs } from "../automations/Runs.tsx";
import { Bones, Button, ErrorText } from "../bits.tsx";
import { useAnswer, useConnection } from "../hooks.ts";

/** What agents start by themselves, and what they did. */
export function AutomationsSection({ client }: { client: WsClient }) {
  const list = useAnswer(client, "automations.list", {}, ["automations", "decisions"]);
  const repoList = useAnswer(client, "repos.list", {}, ["repos"]).data;
  const agents = useAnswer(client, "agents.list", { projectId: null }, ["agents"]).data?.agents ?? [];
  const connected = useConnection(client) === "open";
  const known = new Map<string, RepoName>();
  for (const r of [...(repoList?.local.flatMap((l) => (l.github ? [l.github] : [])) ?? []), ...(repoList?.remote ?? [])]) if (!known.has(repoValue(r).toLowerCase())) known.set(repoValue(r).toLowerCase(), { host: r.host, owner: r.owner, name: r.name });
  const lists = { repos: [...known.values()], agents };
  if (!list.data) {
    return list.error ? (
      <div className="flex flex-col items-start gap-2">
        <ErrorText>{list.error}</ErrorText>
        <Button onClick={list.refresh}>Try again</Button>
      </div>
    ) : (
      <Bones lines={6} className="px-1" />
    );
  }
  const all = [list.data.mention, ...list.data.automations];
  return (
    <>
      <AddOwn client={client} lists={lists} connected={connected} />
      <section aria-label="Automations" className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline gap-x-3 px-1">
          <h2 className="font-medium">Start by themselves</h2>
          <p className="text-sm text-quiet">{onCount(all)}. They never merge.</p>
        </div>
        <ul className="rows">
          {all.map((a) => (
            <AutomationCard key={a.id} client={client} a={a} lists={lists} connected={connected} />
          ))}
        </ul>
      </section>
      <div className="flex flex-col gap-2.5">
        <h2 className="px-1 font-medium">What they did</h2>
        <Runs client={client} runs={list.data.runs} connected={connected} />
      </div>
    </>
  );
}
