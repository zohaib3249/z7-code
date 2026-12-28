import { useMemo, useState } from "react";
import type { AppKind, ServerApp, ServerDo, ServerOverview, ServerProcess, ServerThing } from "../../../../shared/servers.ts";
import { longText, memoryText } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, ErrorText, Exact, Menu, type MenuItem } from "../bits.tsx";
import { LogView } from "./LogView.tsx";
import { Bar, Find, Side, SMALL, State, Table, useLive, type Column, type Sort } from "./parts.tsx";
import type { Act } from "./Act.tsx";

const KIND: Record<AppKind, string> = { service: "Services", container: "Containers", pm2: "pm2 apps" };
const ONE: Record<AppKind, string> = { service: "Service", container: "Container", pm2: "pm2 app" };
const TONE = { on: "good", off: "quiet", failed: "bad", changing: "ask" } as const;
const WORD = { on: "Running", off: "Stopped", failed: "Failed", changing: "Changing" } as const;
type View = AppKind | "processes";
const keyOf = (a: ServerApp) => `${a.kind}/${a.id}`;
const cpuText = (n: number | null) => (n === null ? "" : `${n < 10 ? Number(n.toFixed(1)) : Math.round(n)}%`);

export function canDo(a: ServerApp): ServerDo[] {
  return [...(a.state === "on" || a.state === "changing" ? (["restart", "stop"] as const) : (["start"] as const)), ...(a.boot === null ? [] : a.boot ? (["noboot"] as const) : (["boot"] as const))];
}
const SAY: Record<ServerDo, string> = { start: "Start", stop: "Stop", restart: "Restart", boot: "Start at boot", noboot: "Don’t start at boot", end: "End it", kill: "End it at once" };

export function Apps({ client, id, of, open, onOpen, onAct, wide }: { client: WsClient; id: string; of: ServerOverview; open: string | null; onOpen: (key: string | null) => void; onAct: (a: Act) => void; wide: boolean }) {
  const kinds = (Object.keys(KIND) as AppKind[]).filter((k) => of.apps.some((a) => a.kind === k));
  const [picked, setPicked] = useState<View | null>(null);
  const opened = of.apps.find((a) => keyOf(a) === open);
  const view: View = picked ?? opened?.kind ?? kinds[0] ?? "processes";
  const [find, setFind] = useState("");
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState<Sort>({ by: "name", down: false });
  const [order, setOrder] = useState<Sort>({ by: "cpu", down: true });
  const asked = find.trim().toLowerCase();
  /** What was just stopped stays in sight. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());

  const apps = useMemo(() => {
    const value = (a: ServerApp) => (sort.by === "cpu" ? (a.cpu ?? -1) : sort.by === "memory" ? (a.memory ?? -1) : 0);
    const rank = { failed: 0, changing: 1, on: 2, off: 3 };
    return of.apps
      .filter((a) => a.kind === view && (all || asked !== "" || !a.plain || touched.has(keyOf(a))) && `${a.name} ${a.about} ${a.words}`.toLowerCase().includes(asked))
      .sort((a, b) => (sort.down ? -1 : 1) * (sort.by === "state" ? rank[a.state] - rank[b.state] : sort.by === "name" ? a.name.localeCompare(b.name, "en", { numeric: true }) : value(a) - value(b)) || a.name.localeCompare(b.name));
  }, [of, view, all, asked, sort, touched]);
  const processes = useMemo(() => {
    const value = (p: ServerProcess): number | string => (order.by === "name" ? p.name : order.by === "user" ? p.user : order.by === "pid" ? p.pid : order.by === "for" ? (p.seconds ?? -1) : order.by === "memory" ? (p.memory ?? -1) : (p.cpu ?? -1));
    return of.processes.filter((p) => `${p.command} ${p.name} ${p.user} ${p.pid}`.toLowerCase().includes(asked)).sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      return (order.down ? -1 : 1) * (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) || a.pid - b.pid;
    });
  }, [of, asked, order]);

  const act = (a: ServerApp, what: ServerDo) => (setTouched((t) => new Set(t).add(keyOf(a))), onAct({ thing: { kind: a.kind, id: a.id }, what, name: a.name, warn: what === "stop" || what === "restart" ? a.warn : null }));
  const end = (p: ServerProcess, what: "end" | "kill") => onAct({ thing: { kind: "process", pid: p.pid, seconds: p.seconds, name: p.name }, what, name: `${p.name} (process ${p.pid})`, warn: null });
  const items = (a: ServerApp): MenuItem[] => canDo(a).map((d) => ({ text: SAY[d], onPick: () => act(a, d), ...(d === "stop" && { tone: "bad" as const }) }));

  const columns: Column<ServerApp>[] = [
    { id: "name", head: "Name", width: "minmax(0,2fr)", sort: true, cell: (a) => <><span className="font-medium">{a.name}</span>{a.about && a.about !== a.name && <span className="ml-2 text-quiet">{a.about}</span>}</> },
    { id: "state", head: "State", width: "minmax(96px,1fr)", sort: true, cell: (a) => <State tone={TONE[a.state]}>{a.kind === "container" && a.words ? a.words : WORD[a.state]}</State> },
    { id: "cpu", head: "CPU", width: "56px", right: true, sort: true, from: 460, cell: (a) => cpuText(a.cpu) },
    { id: "memory", head: "Memory", width: "72px", right: true, sort: true, from: 460, cell: (a) => (a.memory === null ? "" : memoryText(a.memory)) },
    { id: "boot", head: "At boot", width: "64px", from: 640, cell: (a) => <span className="text-quiet">{a.boot === null ? "" : a.boot ? "Starts" : "Off"}</span> },
  ];
  const rows: Column<ServerProcess>[] = [
    { id: "name", head: "Program", width: "minmax(0,1fr)", sort: true, cell: (p) => <><span className="font-medium">{p.name}</span><span className="ml-2 font-mono text-xs text-quiet">{p.command}</span></> },
    { id: "user", head: "User", width: "84px", sort: true, from: 560, cell: (p) => <span className="text-quiet">{p.user}</span> },
    { id: "pid", head: "Number", width: "64px", sort: true, right: true, from: 640, cell: (p) => <span className="text-quiet">{p.pid}</span> },
    { id: "for", head: "Runs for", width: "84px", sort: true, right: true, from: 700, cell: (p) => (p.seconds === null ? "" : longText(p.seconds)) },
    { id: "cpu", head: "CPU", width: "52px", sort: true, right: true, cell: (p) => cpuText(p.cpu) },
    { id: "memory", head: "Memory", width: "72px", sort: true, right: true, cell: (p) => (p.memory === null ? "" : memoryText(p.memory)) },
  ];
  const process = open?.startsWith("process/") ? of.processes.find((p) => `process/${p.pid}` === open) : undefined;
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <Bar>
          <div role="group" aria-label="What to show" className="segments max-w-full overflow-x-auto">
            {[...kinds, "processes" as const].map((k) => (
              <button key={k} type="button" aria-pressed={view === k} onClick={() => (setPicked(k), onOpen(null))}>
                {k === "processes" ? "Processes" : KIND[k]}
              </button>
            ))}
          </div>
          <Find label="Search" value={find} onChange={setFind} className="min-w-28 flex-1" />
          {view === "service" && (
            <label className="flex items-center gap-2 text-sm text-quiet">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Also the system’s own
            </label>
          )}
        </Bar>
        {view === "processes" ? (
          <Table label="Processes" rows={processes} keyOf={processKey} columns={rows} sort={order} onSort={setOrder} open={open} onOpen={(p) => onOpen(processKey(p))} empty="No process has this in its name." />
        ) : (
          <Table label={KIND[view]} rows={apps} keyOf={keyOf} columns={columns} sort={sort} onSort={setSort} open={open} onOpen={(a) => onOpen(keyOf(a))} menu={(a) => <Menu label={`What to do with ${a.name}`} items={items(a)} />} empty={asked ? "Nothing has this in its name." : "Nothing here that was added to the system. Tick “Also the system’s own” to see all."} />
        )}
      </div>
      {opened && (
        <Side
          title={opened.name}
          about={[ONE[opened.kind], opened.about].filter(Boolean).join(", ")}
          over={!wide}
          onClose={() => onOpen(null)}
          actions={
            <span className="flex flex-wrap justify-end gap-1.5">
              {canDo(opened).filter((d) => d !== "boot" && d !== "noboot").map((d) => (
                <Button key={d} className={SMALL} onClick={() => act(opened, d)}>
                  {SAY[d]}
                </Button>
              ))}
            </span>
          }
        >
          <Details key={open} client={client} id={id} thing={{ kind: opened.kind, id: opened.id }} name={opened.name} log />
        </Side>
      )}
      {process && (
        <Side
          title={process.name}
          about={`Process ${process.pid} of ${process.user}`}
          over={!wide}
          onClose={() => onOpen(null)}
          actions={
            !process.fixed && (
              <span className="flex gap-1.5">
                <Button className={SMALL} onClick={() => end(process, "end")}>End it</Button>
                <Menu label="More" items={[{ text: "End it at once", tone: "bad", onPick: () => end(process, "kill") }]} />
              </span>
            )
          }
        >
          {process.fixed && <p className="border-b border-line px-4 py-2 text-sm text-quiet">It can’t be ended from here: the system or this connection would go with it.</p>}
          {process.app && <Button look="quiet" className="mx-1 mt-1 self-start" onClick={() => onOpen(`${process.app!.kind}/${process.app!.id}`)}>Go to its {ONE[process.app.kind].toLowerCase()}</Button>}
          <Details key={open} client={client} id={id} thing={{ kind: "process", pid: process.pid, seconds: process.seconds, name: process.name }} name={process.name} log={false} />
        </Side>
      )}
      {open !== null && !opened && !process && of.processes.length > 0 && (
        <Side title="It is gone" over={!wide} onClose={() => onOpen(null)}>
          <p className="p-4 text-sm text-quiet">It ended, or the server does not have it any more.</p>
        </Side>
      )}
    </div>
  );
}
const processKey = (p: ServerProcess) => `process/${p.pid}`;

function Details({ client, id, thing, name, log }: { client: WsClient; id: string; thing: ServerThing; name: string; log: boolean }) {
  const [tab, setTab] = useState<"log" | "about">(log ? "log" : "about");
  const about = useLive(client, "servers.about", tab === "about" ? { id, thing } : null, null);
  return (
    <>
      {log && (
        <div role="tablist" className="tabs px-4">
          <button type="button" role="tab" aria-selected={tab === "log"} onClick={() => setTab("log")}>Log</button>
          <button type="button" role="tab" aria-selected={tab === "about"} onClick={() => setTab("about")}>Details</button>
        </div>
      )}
      {tab === "log" ? (
        <LogView client={client} about={JSON.stringify([id, thing])} start={() => client.request("servers.logs", { id, thing })} name={name} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <ErrorText>{about.error}</ErrorText>
          {about.data ? <Exact className="text-xs!">{about.data.text || "The server says nothing about it."}</Exact> : !about.error && <p className="text-sm text-quiet">Loading…</p>}
        </div>
      )}
    </>
  );
}
