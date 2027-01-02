import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Cluster, ClusterOverview, ClusterRow, Tone } from "../../../../shared/servers.ts";
import { clusterPlace } from "../../../../shared/servers.ts";
import { GROUPS, kindName, typeName } from "../../logic/servers/kinds.ts";
import { agoText, clusterHref, coresText, memoryText, natural, readTabs, readThing, rowsShown, thingText, withoutTab, withTab, type ClusterTab } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Blank, Bones, Button, ErrorText, Exact, IconButton, Link, Menu } from "../bits.tsx";
import { Divider, useSize } from "../Divider.tsx";
import { goTo, useAnswer, useNow, useQuery } from "../hooks.ts";
import { later } from "../later.tsx";
import { Select } from "../Select.tsx";
import { AgentsButton } from "./Agents.tsx";
import { Bar, Dot, Find, Freshness, OpenPorts, SMALL, State, Table, useLive, type Column, type Say, type Sort } from "./parts.tsx";
import { ShellPanel, useShells } from "./Shells.tsx";

/** It shows texts in the editor, which is by far the biggest part of the app. */
const ClusterDetails = later(() => import("./ClusterDetails.tsx").then((m) => m.ClusterDetails));
const TABS = "z7:servers:tabs";
/** What is open of all clusters, kept in this browser. */
export function useClusterTabs() {
  const [tabs, setTabs] = useState(() => readTabs(localStorage.getItem(TABS)));
  const change = useCallback((next: (old: ClusterTab[]) => ClusterTab[]) => setTabs((old) => {
    const now = next(old);
    try {
      localStorage.setItem(TABS, JSON.stringify(now));
    } catch {
      // Only not kept.
    }
    return now;
  }), []);
  return { tabs, change };
}
const keyOf = (r: ClusterRow) => thingText(r);
const same = (a: ClusterTab, b: ClusterTab) => a.context === b.context && a.namespace === b.namespace;

export function ClusterView({ client, cluster, clusters, wide, say, onForget }: { client: WsClient; cluster: Cluster; clusters: readonly Cluster[]; wide: boolean; say: Say; onForget: () => void }) {
  const { context, name } = cluster;
  const query = new URLSearchParams(useQuery());
  const namespace = query.get("ns");
  const kind = query.get("kind") ?? "overview";
  const open = query.get("open");
  const thing = readThing(open);
  const { tabs, change } = useClusterTabs();
  const now: ClusterTab = { context, namespace };
  useEffect(() => {
    if (kind !== "namespaces") change((old) => withTab(old, { context, namespace }));
  }, [change, context, namespace, kind]);
  const go = (q: { ns?: string | null; kind?: string; open?: string | null }) => goTo(clusterHref(context, { ns: namespace, kind, open: null, ...q }));
  const close = (t: ClusterTab) => {
    const { tabs: left, next } = withoutTab(tabs, t);
    if (same(t, now) && kind !== "namespaces") goTo(next ? clusterHref(next.context, { ns: next.namespace, kind: "pods" }) : clusterHref(context, { kind: "namespaces" }));
    change(() => left);
  };
  const [paused, setPaused] = useState(false);
  const [others, setOthers] = useState(false);
  const isOther = !GROUPS.some((g) => kind in g.kinds);
  const more = useAnswer(client, "cluster.kinds", others || isOther ? { context } : null, []);
  const shells = useShells(client, clusterPlace(context));
  const [below, setBelow] = useState(false);
  const [height, setHeight] = useSize("servers:terminal", 280, 120, () => innerHeight - 260);
  const shell = (t: { namespace: string | null; name: string }, container: string | null) => {
    setBelow(true);
    void shells.open((size) => client.request("cluster.shell", { context, namespace: t.namespace, pod: t.name, container, ...size }));
  };
  const nameOf = (t: ClusterTab) => clusters.find((c) => c.context === t.context)?.name ?? t.context;
  const openRow = (r: ClusterRow) => go({ open: keyOf(r) });
  const kindOptions = [...GROUPS.flatMap((g) => Object.entries(g.kinds).map(([value, label]) => ({ value, label: label as string }))), ...(more.data?.kinds ?? []).map((k) => ({ value: k.name, label: k.kind })), ...(isOther && !more.data ? [{ value: kind, label: kindName(kind) }] : [])];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-canvas">
        <div role="tablist" aria-label="Open clusters and namespaces" className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]">
          {tabs.map((t) => {
            const on = same(t, now) && kind !== "namespaces";
            const label = `${nameOf(t)}, ${t.namespace ?? "all namespaces"}`;
            return (
              <div key={`${t.context} ${t.namespace ?? ""}`} onAuxClick={(e) => e.button === 1 && close(t)} ref={on ? (el) => void el?.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" } as ScrollIntoViewOptions) : undefined} className={`flex max-w-64 shrink-0 items-center border-r border-line pl-3 text-sm ${on ? "-mb-px bg-page" : "text-quiet hover:bg-hover hover:text-ink"}`}>
                <button type="button" role="tab" aria-selected={on} title={label} onClick={() => goTo(clusterHref(t.context, { ns: t.namespace, kind: kind === "namespaces" ? "overview" : isOther ? "pods" : kind }))} className="min-w-0 self-stretch truncate">
                  {t.namespace ?? "All namespaces"} <span className="text-quiet">{nameOf(t)}</span>
                </button>
                <IconButton icon="close" label={`Close ${label}`} onClick={() => close(t)} className="mx-1 size-6! [&_svg]:size-3" />
              </div>
            );
          })}
        </div>
        <Menu label="Open another namespace" icon="plus" className="mx-1 self-center" items={[{ text: `Namespaces of ${name}`, onPick: () => goTo(clusterHref(context, { kind: "namespaces" })) }, ...clusters.filter((c) => c.context !== context).map((c) => ({ id: c.context, text: `Namespaces of ${c.name}${c.account ? `, ${c.account}` : ""}`, onPick: () => goTo(clusterHref(c.context, { kind: "namespaces" })) }))]} />
      </div>
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-1.5">
        <h2 className="font-medium">{name}</h2>
        <span className="min-w-0 truncate text-xs text-quiet" title={context}>
          {[cluster.account && `Account ${cluster.account}`, cluster.region, cluster.profile && `profile ${cluster.profile}`].filter(Boolean).join(", ")}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          <AgentsButton client={client} place={clusterPlace(context)} name={name} agents={cluster.agents} cluster={context} say={say} />
          {(shells.all?.length ?? 0) > 0 && <Button className={SMALL} aria-pressed={below} onClick={() => setBelow(!below)}>{below ? "Hide terminal" : "Terminal"}</Button>}
          <Menu label={`More about ${name}`} items={[{ text: "What was run", onPick: () => goTo(`/servers/history?of=${encodeURIComponent(clusterPlace(context))}`) }, { text: "Copy its full name", onPick: () => void navigator.clipboard.writeText(context).then(() => say("Copied.")) }, ...(cluster.own ? [{ text: "Remove", tone: "bad" as const, onPick: onForget }] : [])]} />
        </span>
      </header>
      <OpenPorts client={client} place={clusterPlace(context)} say={say} />
      <div className="relative flex min-h-0 flex-1">
        {wide && (
          <nav aria-label="Kinds" className="flex w-40 shrink-0 flex-col overflow-y-auto border-r border-line p-2 text-sm">
            {GROUPS.map((g) => (
              <div key={g.name} className="flex flex-col">
                {g.name && <span className="px-2 pt-2.5 pb-1 text-xs text-quiet">{g.name}</span>}
                {Object.entries(g.kinds).map(([k, label]) => <Link key={k} href={clusterHref(context, { ns: namespace, kind: k })} aria-current={kind === k ? "page" : undefined} className="rounded-md px-2 py-1 hover:bg-hover aria-[current=page]:bg-picked">{label}</Link>)}
              </div>
            ))}
            <button type="button" aria-expanded={others || isOther} onClick={() => setOthers(!others)} className="mt-2 rounded-md px-2 py-1 text-left text-xs text-quiet hover:bg-hover hover:text-ink">Other kinds</button>
            {(others || isOther) && (
              <>
                {more.error && <div className="px-2"><ErrorText>{more.error}</ErrorText></div>}
                {!more.data && !more.error && <span className="px-2 text-xs text-quiet">Loading…</span>}
                {more.data?.kinds.length === 0 && <span className="px-2 text-xs text-quiet">None</span>}
                {more.data?.kinds.map((k) => <Link key={k.name} title={k.name} href={clusterHref(context, { ns: namespace, kind: k.name })} aria-current={kind === k.name ? "page" : undefined} className="truncate rounded-md px-2 py-1 hover:bg-hover aria-[current=page]:bg-picked">{k.kind}</Link>)}
              </>
            )}
          </nav>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {!wide && (
            <Bar>
              <Select aria-label="What to look at" className="flex-1" value={kind} options={kindOptions} onPick={(k) => go({ kind: k })} />
              {!others && <Button look="quiet" className={SMALL} onClick={() => setOthers(true)}>More kinds</Button>}
            </Bar>
          )}
          {kind === "namespaces" ? (
            <Namespaces key={context} client={client} context={context} onOpen={(ns) => goTo(clusterHref(context, { ns, kind: "pods" }))} />
          ) : kind === "overview" ? (
            <Health key={`${context} ${namespace}`} client={client} context={context} namespace={namespace} paused={paused} onPause={setPaused} onOpen={openRow} onKind={(k) => go({ kind: k })} />
          ) : (
            <Rows key={`${context} ${namespace} ${kind}`} client={client} context={context} namespace={namespace} kind={kind} open={open} paused={paused} onPause={setPaused} onOpen={openRow} {...(kind === "pods" && { onShell: (r: ClusterRow) => shell(r, null) })} />
          )}
        </div>
        {thing && <ClusterDetails key={`${context} ${open}`} client={client} cluster={cluster} thing={thing} over={!wide} say={say} onClose={() => go({})} onOpen={openRow} onShell={shell} />}
      </div>
      {below && (
        <>
          <Divider label="Height of the terminal" size={height} onSize={setHeight} onUsual={() => setHeight(280)} grows="up" />
          <div className="flex min-h-0 shrink-0" style={{ height }}>
            <ShellPanel client={client} place={clusterPlace(context)} shells={shells} onNew={null} onHide={() => setBelow(false)} none="No shell is open. Open a pod and press Shell." />
          </div>
        </>
      )}
    </div>
  );
}

function Failed({ error, onAgain }: { error: string; onAgain: () => void }) {
  // The way back in is a command for a terminal.
  const command = /\brun (aws .+?) there/.exec(error)?.[1];
  return (
    <Blank title="The cluster can’t be read">
      <p className="text-quiet [overflow-wrap:anywhere]">{error}</p>
      {command && <Exact className="max-w-full text-left">{command}</Exact>}
      <div className="flex gap-2">
        {command && <Button onClick={() => void navigator.clipboard.writeText(command)}>Copy the command</Button>}
        <Button look="main" onClick={onAgain}>Try again</Button>
      </div>
    </Blank>
  );
}
const nsKey = (n: string) => n;
function Namespaces({ client, context, onOpen }: { client: WsClient; context: string; onOpen: (namespace: string | null) => void }) {
  const { data, error, refresh } = useAnswer(client, "kube.namespaces", { context }, []);
  const [find, setFind] = useState("");
  const all = (data?.namespaces ?? []).filter((n) => n.includes(find.trim().toLowerCase()));
  if (error && !data) return <Failed error={error} onAgain={refresh} />;
  return (
    <>
      <Bar>
        <Find label="Search a namespace" value={find} onChange={setFind} className="flex-1" />
        <Button className={SMALL} onClick={() => onOpen(null)}>All namespaces together</Button>
      </Bar>
      {!data ? <Bones className="p-4" /> : <Table label="Namespaces" rows={all} keyOf={nsKey} columns={[{ id: "name", head: "Namespace", width: "1fr", cell: (n) => n }]} onOpen={onOpen} empty={find ? "No namespace has this in its name." : "You may not see any namespace here. Ask who runs the cluster, or open all together."} />}
    </>
  );
}

const WIDE: Record<string, string> = { "What happened": "minmax(0,2fr)", About: "minmax(0,1fr)", Image: "minmax(0,1fr)", Hosts: "minmax(0,1fr)", Node: "minmax(0,1fr)", Address: "minmax(0,1fr)" };
function Rows({ client, context, namespace, kind, open, paused, onPause, onOpen, onShell }: { client: WsClient; context: string; namespace: string | null; kind: string; open: string | null; paused: boolean; onPause: (p: boolean) => void; onOpen: (r: ClusterRow) => void; onShell?: (r: ClusterRow) => void }) {
  const [many, setMany] = useState(false);
  const live = useLive(client, "cluster.rows", { context, namespace, kind }, paused ? null : many ? 15_000 : 5_000);
  const { data } = live;
  useEffect(() => setMany((data?.rows.length ?? 0) > 500), [data]);
  const now = useNow();
  const events = kind === "events";
  const [find, setFind] = useState("");
  const [state, setState] = useState("");
  const [node, setNode] = useState("");
  const [sort, setSort] = useState<Sort>({ by: events ? "age" : "name", down: false });
  const states = useMemo(() => [...new Set((data?.rows ?? []).map((r) => r.state))].filter(Boolean).sort(), [data]);
  const nodes = useMemo(() => [...new Set((data?.rows ?? []).flatMap((r) => r.node ?? []))].sort(natural), [data]);
  const rows = useMemo(() => {
    const found = rowsShown(data?.rows ?? [], { find, state, node });
    const cell = data?.heads.indexOf(sort.by) ?? -1;
    const sign = sort.down ? -1 : 1;
    const by = (a: ClusterRow, b: ClusterRow) => (cell >= 0 ? natural(a.cells[cell] ?? "", b.cells[cell] ?? "") : sort.by === "namespace" ? natural(a.namespace ?? "", b.namespace ?? "") : sort.by === "state" ? natural(a.state, b.state) : sort.by === "cpu" ? (a.cpu ?? -1) - (b.cpu ?? -1) : sort.by === "memory" ? (a.memory ?? -1) - (b.memory ?? -1) : sort.by === "age" ? natural(b.at ?? "", a.at ?? "") : natural(a.name, b.name));
    return found.sort((a, b) => sign * by(a, b) || natural(a.name, b.name));
  }, [data, find, state, node, sort]);
  const columns = useMemo((): Column<ClusterRow>[] => {
    const anyState = states.length > 0;
    return [
      ...(events ? [] : [{ id: "name", head: "Name", width: "minmax(120px,2fr)", sort: true, cell: (r: ClusterRow) => <span className="font-medium" title={r.name}>{r.name}</span> }]),
      ...(anyState ? [{ id: "state", head: "State", width: "minmax(92px,150px)", sort: true, cell: (r: ClusterRow) => (r.state ? <State tone={r.tone}>{r.state}</State> : null) }] : []),
      ...(namespace === null && data?.rows.some((r) => r.namespace !== null) ? [{ id: "namespace", head: "Namespace", width: "minmax(0,1fr)", sort: true, from: 640, cell: (r: ClusterRow) => <span className="text-quiet">{r.namespace}</span> }] : []),
      ...(data?.heads ?? []).map((h, i) => ({ id: h, head: h, width: WIDE[h] ?? "minmax(56px,96px)", sort: true, from: h === "What happened" ? 0 : i === 0 ? 420 : WIDE[h] ? 760 : 560, cell: (r: ClusterRow) => <span className="text-quiet" title={r.cells[i]}>{r.cells[i]}</span> })),
      ...(data?.measured ? [
        { id: "cpu", head: "CPU", width: "64px", right: true, sort: true, from: 700, cell: (r: ClusterRow) => (r.cpu === null ? "" : coresText(r.cpu)) },
        { id: "memory", head: "Memory", width: "68px", right: true, sort: true, from: 700, cell: (r: ClusterRow) => (r.memory === null ? "" : memoryText(r.memory)) },
      ] : []),
      { id: "age", head: events ? "Last seen" : "Age", width: "72px", right: true, sort: true, from: 360, cell: (r) => <span className="text-quiet">{agoText(r.at, now)}</span> },
    ];
  }, [data, namespace, states, events, now]);
  if (live.error && !data) return <Failed error={live.error} onAgain={live.refresh} />;
  return (
    <>
      <Bar>
        <Find label="Search, or app=web for a label" value={find} onChange={setFind} className="min-w-32 flex-1" />
        {states.length > 1 && <Select aria-label="State" className="min-h-7! max-w-44" value={state} options={[{ value: "", label: "Every state" }, ...states.map((s) => ({ value: s, label: s }))]} onPick={setState} />}
        {nodes.length > 1 && <Select aria-label="Node" className="min-h-7! max-w-44" value={node} options={[{ value: "", label: "Every node" }, ...nodes.map((s) => ({ value: s, label: s }))]} onPick={setNode} />}
        <span className="text-xs text-quiet tabular-nums">{data && (rows.length === data.rows.length ? rows.length : `${rows.length} of ${data.rows.length}`)}</span>
        <Freshness at={live.at} busy={live.busy} paused={paused} onPause={onPause} onRefresh={live.refresh} />
      </Bar>
      {live.error && <div className="border-b border-line px-3 py-2"><ErrorText>{live.error}</ErrorText></div>}
      {data?.cut && <p className="border-b border-line px-3 py-1.5 text-sm text-ask">Only the first {data.rows.length} are shown. Open one namespace to see the others.</p>}
      {!data ? <Bones className="p-4" /> : (
        <Table label={kindName(kind)} rows={rows} keyOf={keyOf} columns={columns} sort={sort} onSort={setSort} open={open} onOpen={onOpen} {...(onShell && { menu: (r: ClusterRow) => <IconButton icon="terminal" label={`Shell in ${r.name}`} onClick={() => onShell(r)} className="size-7!" /> })} empty={data.rows.length === 0 ? `No ${kindName(kind).toLowerCase()} ${namespace === null ? "in this cluster" : `in ${namespace}`}.` : "Nothing fits."} />
      )}
    </>
  );
}

function Health({ client, context, namespace, paused, onPause, onOpen, onKind }: { client: WsClient; context: string; namespace: string | null; paused: boolean; onPause: (p: boolean) => void; onOpen: (r: ClusterRow) => void; onKind: (kind: string) => void }) {
  const live = useLive(client, "cluster.overview", { context, namespace }, paused ? null : 10_000);
  const { data } = live;
  const now = useNow();
  if (live.error && !data) return <Failed error={live.error} onAgain={live.refresh} />;
  return (
    <>
      <Bar>
        <span className="flex-1 text-sm text-quiet">{namespace === null ? "All namespaces" : `Namespace ${namespace}`}</span>
        <Freshness at={live.at} busy={live.busy} paused={paused} onPause={onPause} onRefresh={live.refresh} />
      </Bar>
      {live.error && <div className="border-b border-line px-3 py-2"><ErrorText>{live.error}</ErrorText></div>}
      {!data ? <Bones className="p-4" /> : <HealthBody of={data} now={now} onOpen={onOpen} onKind={onKind} all={namespace === null} />}
    </>
  );
}
function HealthBody({ of, now, onOpen, onKind, all }: { of: ClusterOverview; now: number; onOpen: (r: ClusterRow) => void; onKind: (kind: string) => void; all: boolean }) {
  const tone = (c: { all: number; good: number }): Tone => (c.good < c.all ? "ask" : "good");
  const first = of.problems.slice(0, 60);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-5 p-4">
        <section aria-label="Not healthy" className="flex flex-col gap-2">
          <h3 className="px-1 text-sm font-medium">{of.problems.length === 0 ? "Everything is healthy" : `Not healthy: ${of.problems.length}`}</h3>
          {first.length > 0 && (
            <div className="rows">
              {first.map((r) => (
                <div key={keyOf(r)}>
                  <button type="button" onClick={() => onOpen(r)} className="grid min-h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 text-left text-sm hover:bg-raised">
                    <span className="truncate"><span className="font-medium">{r.name}</span> <span className="text-quiet">{typeName(r.type)}{all && r.namespace ? ` in ${r.namespace}` : ""}</span></span>
                    <State tone={r.tone}>{r.state}</State>
                  </button>
                </div>
              ))}
              {of.problems.length > first.length && <p className="py-2 text-sm text-quiet">And {of.problems.length - first.length} more. Look at the pods and sort by state.</p>}
            </div>
          )}
        </section>
        <section aria-label="What there is" className="flex flex-col gap-2">
          <h3 className="px-1 text-sm font-medium">What there is</h3>
          <div className="rows">
            {of.counts.map((c) => (
              <div key={c.kind}>
                <button type="button" onClick={() => onKind(c.kind)} className="flex min-h-9 items-center gap-2.5 text-left text-sm hover:bg-raised">
                  <Dot tone={c.all === 0 ? "quiet" : tone(c)} />
                  <span className="flex-1">{kindName(c.kind)}</span>
                  <span className="text-quiet tabular-nums">{c.good === c.all ? c.all : `${c.good} of ${c.all} healthy`}</span>
                </button>
              </div>
            ))}
          </div>
        </section>
        {of.events.length > 0 && (
          <section aria-label="Warnings" className="flex flex-col gap-2">
            <h3 className="px-1 text-sm font-medium">Newest warnings</h3>
            <div className="rows">
              {of.events.slice(0, 20).map((r) => (
                <div key={keyOf(r)} className="flex gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="font-medium">{r.cells[0]}</span> <span className="text-quiet">{r.cells[1]}</span></span>
                  <span className="shrink-0 text-quiet">{agoText(r.at, now)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
        {of.notes.map((n) => <p key={n} className="px-1 text-sm text-quiet">{n}</p>)}
      </div>
    </div>
  );
}
