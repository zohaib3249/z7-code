import { useState } from "react";
import type { Cluster, PastCommand, SavedCommand, Server } from "../../../../shared/servers.ts";
import { clusterPlace, DOCKER_HERE, serverPlace } from "../../../../shared/servers.ts";
import { dayText } from "../../logic/day.ts";
import { chatHref } from "../../logic/route.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact, Link } from "../bits.tsx";
import { Confirm } from "../Confirm.tsx";
import { useAnswer } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { KeepDialog } from "./Commands.tsx";
import { Bar, Find, Side, SMALL, State, Table, type Column, type Say } from "./parts.tsx";

const key = (p: PastCommand) => String(p.id);
const time = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** What was run through the app, by the user and by agents. */
export function Past({ client, servers, clusters, wide, say }: { client: WsClient; servers: readonly Server[]; clusters: readonly Cluster[]; wide: boolean; say: Say }) {
  const [where, setWhere] = useState(() => new URLSearchParams(location.search).get("of") ?? "");
  const [by, setBy] = useState("");
  const [text, setText] = useState("");
  const { data, error, refresh } = useAnswer(client, "servers.past", { where: where || null, text }, ["servers"]);
  const [open, setOpen] = useState<string | null>(null);
  const [keeping, setKeeping] = useState<Partial<SavedCommand> | null>(null);
  const [clearing, setClearing] = useState(false);
  const rows = (data?.past ?? []).filter((p) => by === "" || p.by === by);
  const now = rows.find((p) => key(p) === open);
  const columns: Column<PastCommand>[] = [
    { id: "at", head: "When", width: "128px", cell: (p) => <span className="text-quiet tabular-nums">{dayText(p.at)} {time(p.at)}</span> },
    { id: "by", head: "By", width: "72px", from: 420, cell: (p) => (p.by === "you" ? "You" : (p.agent ?? "Agent")) },
    { id: "where", head: "Where", width: "minmax(0,140px)", from: 560, cell: (p) => <span className="text-quiet">{p.where}</span> },
    { id: "command", head: "What", width: "minmax(0,1fr)", cell: (p) => <span className="font-mono text-xs">{p.command.split("\n")[0]}</span> },
    { id: "how", head: "How it ended", width: "minmax(80px,140px)", cell: (p) => <Ended p={p} /> },
  ];
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <Bar>
          <Select aria-label="Where" className="min-h-7! max-w-56" value={where} options={[{ value: "", label: "Everywhere" }, ...servers.map((s) => ({ value: serverPlace(s.id), label: s.fields.name })), ...clusters.map((c) => ({ value: clusterPlace(c.context), label: c.name, note: c.account })), { value: DOCKER_HERE, label: "Docker on this computer" }]} onPick={setWhere} />
          <Select aria-label="By whom" className="min-h-7!" value={by} options={[{ value: "", label: "You and agents" }, { value: "you", label: "You" }, { value: "agent", label: "Agents" }]} onPick={setBy} />
          <Find label="Search" value={text} onChange={setText} className="min-w-28 flex-1" />
          <Button look="quiet" className={SMALL} disabled={(data?.past.length ?? 0) === 0} onClick={() => setClearing(true)}>Clear</Button>
        </Bar>
        {error && <div className="p-3"><ErrorText>{error}</ErrorText></div>}
        {data && <Table label="What was run" rows={rows} keyOf={key} columns={columns} open={open} onOpen={(p) => setOpen(key(p))} empty={text || where || by ? "Nothing fits." : "Nothing was run yet. What you or agents do on servers and clusters is noted here; what you type in a terminal is not."} />}
      </div>
      {now && (
        <Side title={now.where} over={!wide} onClose={() => setOpen(null)} about={`${dayText(now.at)} ${time(now.at)}, ${now.by === "you" ? "by you" : `by ${now.agent ?? "an agent"}`}${now.ms === null ? "" : `, ${(now.ms / 1000).toFixed(1)} s`}`}>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 text-sm">
            <Exact className="text-xs!">{now.command}</Exact>
            <div className="flex flex-wrap items-center gap-2">
              <Ended p={now} />
              {now.how && <span className="text-quiet">{now.how}</span>}
              {now.threadId && now.chat && <Link className="ml-auto truncate text-accent" href={chatHref(now.threadId)}>{now.chat}</Link>}
            </div>
            {now.result && <Exact className="text-xs!">{now.result}</Exact>}
            <Button className="self-start" onClick={() => setKeeping({ command: now.command, servers: null })}>Save as command</Button>
          </div>
        </Side>
      )}
      {keeping && <KeepDialog client={client} first={keeping} servers={servers} say={say} onClose={() => setKeeping(null)} />}
      {clearing && (
        <Confirm title="Clear the history?" yes="Clear" work={() => client.request("servers.clearPast", {})} then={refresh} onClose={() => setClearing(false)}>
          The list of what you and agents ran is deleted from this computer, for all servers and clusters.
        </Confirm>
      )}
    </div>
  );
}
const Ended = ({ p }: { p: PastCommand }) => <State tone={p.code === 0 ? "good" : p.code === null ? "quiet" : "bad"}>{p.code === 0 ? "Done" : p.code === null ? (p.how ?? "Stopped") : "Failed"}</State>;
