import { useMemo, useState } from "react";
import type { ServerOverview, ServerPort } from "../../../../shared/servers.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Menu, type MenuItem } from "../bits.tsx";
import type { Act } from "./Act.tsx";
import { Bar, doing, Find, OpenPorts, SMALL, Table, type Column, type Say, type Sort } from "./parts.tsx";
import { serverPlace } from "../../../../shared/servers.ts";

const keyOf = (p: ServerPort) => `${p.proto}/${p.address}/${p.port}/${p.pid ?? ""}`;

export function Ports({ client, id, of, onApp, onAct, say }: { client: WsClient; id: string; of: ServerOverview; onApp: (key: string) => void; onAct: (a: Act) => void; say: Say }) {
  const [find, setFind] = useState("");
  const [outside, setOutside] = useState(false);
  const [sort, setSort] = useState<Sort>({ by: "port", down: false });
  const appOf = (p: ServerPort) => of.apps.find((a) => a.kind === p.app?.kind && a.id === p.app.id);
  const rows = useMemo(() => {
    const asked = find.trim().toLowerCase();
    const value = (p: ServerPort) => (sort.by === "program" ? (appOf(p)?.name ?? p.program ?? "~") : sort.by === "from" ? String(Number(p.outside)) : "");
    return of.ports
      .filter((p) => (!outside || p.outside) && `${p.port} ${p.program ?? ""} ${appOf(p)?.name ?? ""} ${p.address}`.toLowerCase().includes(asked))
      .sort((a, b) => (sort.down ? -1 : 1) * (sort.by === "port" ? a.port - b.port : value(a).localeCompare(value(b))) || a.port - b.port);
  }, [of, find, outside, sort]);
  const here = (p: ServerPort) => void doing(say, async () => {
    const t = await client.request("servers.openPort", { id, host: p.address, port: p.port, name: appOf(p)?.name ?? p.program });
    say(`Open on this computer at 127.0.0.1:${t.here}.`);
  });
  const columns: Column<ServerPort>[] = [
    { id: "port", head: "Port", width: "84px", sort: true, cell: (p) => <><span className="font-medium tabular-nums">{p.port}</span>{p.proto === "udp" && <span className="ml-1.5 text-xs text-quiet">udp</span>}</> },
    { id: "program", head: "Held by", width: "minmax(0,1fr)", sort: true, cell: (p) => {
      const app = appOf(p);
      return app ? <button type="button" className="max-w-full truncate text-accent" onClick={() => onApp(`${app.kind}/${app.id}`)}>{app.name}</button> : (p.program ?? <span className="text-quiet">Not told to this user</span>);
    } },
    { id: "from", head: "Who can reach it", width: "minmax(108px,1fr)", sort: true, cell: (p) => (p.outside ? <span title={`Listens on ${p.address}. A firewall may still be in the way.`}>Others too</span> : <span className="text-quiet">Only the server itself</span>) },
    { id: "address", head: "Address", width: "minmax(0,150px)", from: 640, cell: (p) => <span className="font-mono text-xs text-quiet">{p.address}</span> },
    { id: "do", head: "", width: "88px", from: 420, right: true, cell: (p) => p.proto === "tcp" && <Button look="quiet" className="min-h-7! px-2! text-accent!" title="Only you can use it, on this computer" onClick={() => here(p)}>Open here</Button> },
  ];
  const items = (p: ServerPort): MenuItem[] => {
    const app = appOf(p);
    return [
      ...(p.proto === "tcp" ? [{ text: "Open here, on this computer", onPick: () => here(p) }] : []),
      ...(app ? [{ text: `Go to ${app.name}`, onPick: () => onApp(`${app.kind}/${app.id}`) }, { text: `Stop ${app.name}`, tone: "bad" as const, onPick: () => onAct({ thing: { kind: app.kind, id: app.id }, what: "stop", name: app.name, warn: app.warn }) }] : []),
    ];
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        <Find label="Search a port or program" value={find} onChange={setFind} className="min-w-28 flex-1" />
        <Button className={SMALL} aria-pressed={outside} onClick={() => setOutside(!outside)}>
          {outside ? "Show all" : "Only those others can reach"}
        </Button>
      </Bar>
      <OpenPorts client={client} place={serverPlace(id)} say={say} />
      <Table label="Open ports" rows={rows} keyOf={keyOf} columns={columns} sort={sort} onSort={setSort} menu={(p) => (items(p).length > 0 ? <Menu label={`What to do with port ${p.port}`} items={items(p)} /> : null)} empty={find || outside ? "No port fits." : "No program listens on a port, or this user may not see it."} />
    </div>
  );
}
