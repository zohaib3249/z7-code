import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Cluster, ClusterDetail, ClusterRow } from "../../../../shared/servers.ts";
import { CHANGES, deleteWill, typeName, type Change } from "../../logic/servers/kinds.ts";
import { agoText, coresText, memoryText, podLine, thingText } from "../../logic/servers/view.ts";
import type { WsClient } from "../../rpc/socket.ts";
import { Button, Dialog, ErrorText, Exact, Menu, TextField } from "../bits.tsx";
import { LOOK, monaco, placeIn } from "../code/monaco.ts";
import { Confirm } from "../Confirm.tsx";
import { useNow, useOnce } from "../hooks.ts";
import { Select } from "../Select.tsx";
import { LogView } from "./LogView.tsx";
import { Bar, doing, Side, SMALL, State, useLive, type Say } from "./parts.tsx";

interface Thing {
  type: string;
  namespace: string | null;
  name: string;
}
type Tab = "about" | "logs" | "yaml" | "text";

/** One thing of a cluster: what it is, what belongs to it, its log and its text, and what can be done with it. */
export function ClusterDetails({ client, cluster, thing, over, say, onClose, onOpen, onShell }: { client: WsClient; cluster: Cluster; thing: Thing; over: boolean; say: Say; onClose: () => void; onOpen: (r: ClusterRow) => void; onShell: (pod: Thing, container: string | null) => void }) {
  const at = { context: cluster.context, ...thing };
  const { data, error, refresh } = useLive(client, "cluster.detail", at, 10_000);
  const [tab, setTab] = useState<Tab>("about");
  const [log, setLog] = useState<{ container: string | null; previous: boolean }>({ container: null, previous: false });
  const [asking, setAsking] = useState<Change | null>(null);
  const can = data?.can ?? [];
  const changes = can.filter((c): c is Change => c in CHANGES);
  const running = data?.containers.filter((c) => !c.first) ?? [];
  const shell = (container: string | null) => onShell(thing, container);
  const isPod = thing.type === "pod";
  const tabs: [Tab, string][] = [["about", "Summary"], ...(can.includes("logs") ? [["logs", isPod ? "Log" : "Logs of all pods"] as [Tab, string]] : []), ["yaml", "YAML"], ["text", "Description"]];
  const before = data?.containers.some((c) => (log.container === null || c.name === log.container) && c.before) ?? false;
  return (
    <Side
      title={thing.name}
      over={over}
      onClose={onClose}
      about={[typeName(thing.type), thing.namespace && `in ${thing.namespace}`].filter(Boolean).join(" ")}
      actions={
        <span className="flex items-center gap-1.5">
          {can.includes("shell") && (running.length > 1 ? (
            <Menu label="Shell in a container" className="w-auto! border border-edge px-2.5 text-sm text-ink!" items={running.map((c) => ({ text: c.name, onPick: () => shell(c.name) }))}>Shell</Menu>
          ) : <Button className={SMALL} onClick={() => shell(running[0]?.name ?? null)}>Shell</Button>)}
          {changes.length > 0 && <Menu label={`What to do with ${thing.name}`} items={changes.map((c) => ({ text: CHANGES[c].say, onPick: () => setAsking(c), ...(CHANGES[c].tone && { tone: CHANGES[c].tone }) }))} />}
        </span>
      }
    >
      <div role="tablist" className="tabs px-4">
        {tabs.map(([t, label]) => <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{label}</button>)}
      </div>
      {error && !data ? <div className="flex flex-col items-start gap-3 p-4"><ErrorText>{error}</ErrorText><Button onClick={refresh}>Try again</Button></div> : !data ? <p className="p-4 text-sm text-quiet">Loading…</p> : tab === "about" ? (
        <About of={data} onOpen={onOpen} onLog={(c) => (setLog({ container: c, previous: false }), setTab("logs"))} onPort={(port) => void doing(say, async () => {
          const t = await client.request("cluster.openPort", { ...at, port });
          say(`Open on this computer at 127.0.0.1:${t.here}.`);
        })} />
      ) : tab === "logs" ? (
        <LogView client={client} about={JSON.stringify([at, log])} start={() => client.request("cluster.logs", { ...at, ...log })} name={[thing.name, log.container].filter(Boolean).join("-")} shown={podLine}>
          {data.containers.length > 1 && <Select aria-label="Container" className="min-h-7! max-w-44" value={log.container ?? ""} options={[{ value: "", label: "All containers" }, ...data.containers.map((c) => ({ value: c.name, label: c.name }))]} onPick={(c) => setLog({ container: c || null, previous: false })} />}
          {isPod && (before || log.previous) && (
            <label className="flex items-center gap-1.5 text-sm text-quiet"><input type="checkbox" checked={log.previous} onChange={(e) => setLog({ ...log, previous: e.target.checked })} /> From before the restart</label>
          )}
        </LogView>
      ) : (
        <Text key={tab} client={client} cluster={cluster} thing={thing} as={tab === "yaml" ? "yaml" : "about"} canEdit={tab === "yaml" && can.includes("edit")} say={say} onDone={refresh} />
      )}
      {asking && data && <ChangeDialog client={client} cluster={cluster} thing={thing} what={asking} replicas={data.replicas} say={say} onDone={() => (asking === "delete" ? onClose() : refresh())} onClose={() => setAsking(null)} />}
    </Side>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1.5">
    <h3 className="text-sm font-medium">{title}</h3>
    {children}
  </section>
);
function About({ of, onOpen, onLog, onPort }: { of: ClusterDetail; onOpen: (r: ClusterRow) => void; onLog: (container: string) => void; onPort: (port: number) => void }) {
  const now = useNow();
  const { row } = of;
  const labels = Object.entries(row.labels);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 text-sm">
      <dl className="grid grid-cols-[minmax(84px,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 [&>dd]:[overflow-wrap:anywhere] [&>dt]:text-quiet">
        {row.state && <><dt>State</dt><dd><State tone={row.tone}>{row.state}</State></dd></>}
        {row.at && <><dt>Age</dt><dd>{agoText(row.at, now)}</dd></>}
        {row.cpu !== null && <><dt>CPU</dt><dd>{coresText(row.cpu)}</dd></>}
        {row.memory !== null && <><dt>Memory</dt><dd>{memoryText(row.memory)}</dd></>}
        {of.facts.map(([k, v]) => <div key={k} className="contents [&>dt]:text-quiet"><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {of.ports.length > 0 && (
        <Part title="Ports">
          <div className="flex flex-wrap gap-2">
            {of.ports.map((p) => <Button key={p} className={SMALL} title="Only you can use it, on this computer" onClick={() => onPort(p)}>Open {p} here</Button>)}
          </div>
        </Part>
      )}
      {of.containers.length > 0 && (
        <Part title={of.containers.length === 1 ? "Container" : "Containers"}>
          <ul className="flex flex-col divide-y divide-line">
            {of.containers.map((c) => (
              <li key={c.name} className="flex flex-col gap-0.5 py-2">
                <span className="flex items-center gap-3">
                  <span className="min-w-0 truncate font-medium">{c.name}</span>
                  {c.state && <State tone={c.tone}>{c.first ? `${c.state}, only at the start` : c.state}</State>}
                  {of.can.includes("logs") && <button type="button" className="ml-auto text-accent" onClick={() => onLog(c.name)}>Log</button>}
                </span>
                <span className="font-mono text-xs text-quiet [overflow-wrap:anywhere]">{c.image}</span>
                <span className="text-xs text-quiet">{[c.restarts > 0 && `restarted ${c.restarts} ${c.restarts === 1 ? "time" : "times"}`, c.limits].filter(Boolean).join(", ")}</span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {of.keys.length > 0 && (
        <Part title="Keys in it">
          <p className="font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{of.keys.join(", ")}</p>
          {row.type === "secret" && <p className="text-xs text-quiet">The app never reads the values of secrets.</p>}
        </Part>
      )}
      {of.related.length > 0 && (
        <Part title="Belongs together">
          <ul className="flex flex-col divide-y divide-line">
            {of.related.slice(0, 100).map((r) => (
              <li key={thingText(r)}>
                <button type="button" onClick={() => onOpen(r)} className="grid min-h-8 w-full grid-cols-[88px_minmax(0,1fr)_auto] items-center gap-x-3 text-left hover:text-accent">
                  <span className="text-quiet">{typeName(r.type)}</span>
                  <span className="truncate">{r.name}</span>
                  {r.state ? <State tone={r.tone}>{r.state}</State> : <span />}
                </button>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {of.events.length > 0 && (
        <Part title="What happened">
          <ul className="flex flex-col gap-2">
            {of.events.slice(0, 30).map((e) => (
              <li key={thingText(e)} className="flex gap-3">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className={e.tone === "quiet" || e.tone === "good" ? "" : "text-ask"}>{e.state}</span> <span className="text-quiet">{e.cells[1]}</span></span>
                <span className="shrink-0 text-quiet">{agoText(e.at, now)}</span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {labels.length > 0 && <Part title="Labels"><p className="font-mono text-xs leading-relaxed text-quiet [overflow-wrap:anywhere]">{labels.map(([k, v]) => `${k}=${v}`).join("  ")}</p></Part>}
    </div>
  );
}

/** The place in every question: account, cluster, namespace. */
function Where({ cluster, thing }: { cluster: Cluster; thing: Thing }) {
  const facts: [string, string | null][] = [["AWS account", cluster.account], ["Cluster", cluster.name], ["Namespace", thing.namespace], [typeName(thing.type), thing.name]];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-md bg-raised p-3 text-sm">
      {facts.map(([k, v]) => v && <div key={k} className="contents"><dt className="text-quiet">{k}</dt><dd className="[overflow-wrap:anywhere]">{v}</dd></div>)}
    </dl>
  );
}
function ChangeDialog({ client, cluster, thing, what, replicas, say, onDone, onClose }: { client: WsClient; cluster: Cluster; thing: Thing; what: Change; replicas: number | null; say: Say; onDone: () => void; onClose: () => void }) {
  const c = CHANGES[what];
  const [count, setCount] = useState(String(replicas ?? 1));
  const task = what === "scale" ? { do: what, replicas: Number(count) } : { do: what };
  return (
    <Confirm title={`${c.say}: ${thing.name}`} yes={what === "scale" ? "Change it" : c.say} look={c.tone === "bad" || (what === "scale" && count === "0") ? "bad" : "main"} disabled={what === "scale" && (count === "" || Number(count) > 1000)} work={() => client.request("cluster.act", { context: cluster.context, ...thing, task })} then={() => (say(c.done), onDone())} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <Where cluster={cluster} thing={thing} />
        {what === "scale" ? (
          <>
            <label className="flex items-center gap-3">How many pods <TextField aria-label="How many pods" autoFocus inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, "").slice(0, 4))} className="w-20" /> <span className="text-sm text-quiet">{replicas !== null && `now ${replicas}`}</span></label>
            {count === "0" && <p className="text-bad">With 0 nothing of it runs any more, and nobody gets an answer from it.</p>}
          </>
        ) : <p>{what === "delete" ? deleteWill(thing.type) : c.will}</p>}
      </div>
    </Confirm>
  );
}

/** YAML or the description. YAML can be changed; the difference is shown before it goes to the cluster. */
function Text({ client, cluster, thing, as, canEdit, say, onDone }: { client: WsClient; cluster: Cluster; thing: Thing; as: "yaml" | "about"; canEdit: boolean; say: Say; onDone: () => void }) {
  const at = { context: cluster.context, ...thing };
  const { data, error, refresh } = useLive(client, "cluster.text", { ...at, as }, null);
  const [editing, setEditing] = useState(false);
  const [changed, setChanged] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const text = data?.text;
  useLayoutEffect(() => {
    if (as !== "yaml" || text === undefined) return;
    const host = placeIn(box.current!);
    const model = monaco.editor.createModel(text, "yaml");
    const made = monaco.editor.create(host, { ...LOOK, model, readOnly: true, ariaLabel: `YAML of ${thing.name}`, lineNumbersMinChars: 3 });
    editor.current = made;
    setChanged(false);
    model.onDidChangeContent(() => setChanged(model.getValue() !== text));
    return () => {
      made.dispose();
      model.dispose();
      host.remove();
      editor.current = null;
    };
  }, [text, as, thing.name]);
  useEffect(() => void editor.current?.updateOptions({ readOnly: !editing }), [editing, text]);
  if (error) return <div className="flex flex-col items-start gap-3 p-4"><ErrorText>{error}</ErrorText><Button onClick={refresh}>Try again</Button></div>;
  if (text === undefined) return <p className="p-4 text-sm text-quiet">Loading…</p>;
  if (as === "about") return <div className="min-h-0 flex-1 overflow-auto p-4"><Exact className="text-xs! whitespace-pre! [overflow-wrap:normal]! w-max min-w-full">{text}</Exact></div>;
  return (
    <>
      <Bar>
        <span className="flex-1" />
        <Button look="quiet" className={SMALL} onClick={() => void navigator.clipboard.writeText(editor.current?.getValue() ?? text).then(() => say("Copied."))}>Copy</Button>
        {canEdit && !editing && <Button className={SMALL} onClick={() => setEditing(true)}>Change it</Button>}
        {editing && (
          <>
            <Button className={SMALL} onClick={() => (editor.current?.setValue(text), setEditing(false))}>Leave it</Button>
            <Button look="main" className={SMALL} disabled={!changed} onClick={() => setNext(editor.current!.getValue())}>Show the difference</Button>
          </>
        )}
      </Bar>
      <div ref={box} className="relative min-h-0 flex-1" />
      {next !== null && <ApplyDialog client={client} cluster={cluster} thing={thing} before={text} after={next} onClose={() => setNext(null)} onDone={() => (say("Changed in the cluster."), setNext(null), setEditing(false), refresh(), onDone())} />}
    </>
  );
}
/** Of its own: it is drawn once the dialog around it is there. */
function Difference({ before, after }: { before: string; after: string }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = placeIn(box.current!);
    const made = monaco.editor.createDiffEditor(host, { ...LOOK, readOnly: true, renderSideBySide: innerWidth > 1000, renderOverviewRuler: false, hideUnchangedRegions: { enabled: true } });
    const [original, modified] = [monaco.editor.createModel(before, "yaml"), monaco.editor.createModel(after, "yaml")];
    made.setModel({ original, modified });
    return () => {
      made.dispose();
      original.dispose();
      modified.dispose();
      host.remove();
    };
  }, [before, after]);
  return <div ref={box} className="relative min-h-0 flex-1 border-y border-line" />;
}
function ApplyDialog({ client, cluster, thing, before, after, onClose, onDone }: { client: WsClient; cluster: Cluster; thing: Thing; before: string; after: string; onClose: () => void; onDone: () => void }) {
  const once = useOnce();
  return (
    <Dialog title={`Change ${thing.name}`} onClose={onClose} className="h-[min(44rem,92dvh)] w-[min(64rem,96vw)]!">
      <div className="p-4 pb-3"><Where cluster={cluster} thing={thing} /></div>
      <Difference before={before} after={after} />
      <footer className="flex flex-wrap items-center justify-end gap-2 p-4">
        <div className="mr-auto"><ErrorText>{once.error}</ErrorText></div>
        <Button onClick={onClose}>Back</Button>
        <Button look="main" disabled={once.busy} onClick={() => once.run(async () => (await client.request("cluster.apply", { context: cluster.context, ...thing, yaml: after }), onDone()))}>{once.busy ? "One moment…" : "Change it in the cluster"}</Button>
      </footer>
    </Dialog>
  );
}
