import { useEffect, type ReactNode } from "react";
import type { DbConnection, DbValue } from "../../../../shared/database.ts";
import { doubt, ENCRYPTS, formOf, KINDS, MAYS, VALUE_NAMES, VALUES, type ValueName } from "../../logic/database/form.ts";
import { lastFailure, stateWord } from "../../logic/database/steps.ts";
import { openManage, type AboutTab as About } from "../../logic/database/tabs.ts";
import { timeText } from "../../logic/repoAge.ts";
import { Blank, Button } from "../bits.tsx";
import { useAnswer } from "../hooks.ts";
import { SMALL, Stage, useBench, useCatalog, useTabs } from "./desk.tsx";
import { PortLine, StepList } from "./State.tsx";

const Part = ({ title, children, more }: { title: string; children: ReactNode; more?: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1.5 border-t border-line pt-4">
    <div className="flex min-h-7 items-center gap-2">
      <h3 className="flex-1 text-sm font-medium">{title}</h3>
      {more}
    </div>
    {children}
  </section>
);
const Rows = ({ children }: { children: ReactNode }) => <dl className="grid grid-cols-[minmax(84px,120px)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">{children}</dl>;
const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <>
    <dt className="text-quiet">{name}</dt>
    <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
  </>
);
const Name = ({ children }: { children: ReactNode }) => <span className="font-mono text-xs">{children}</span>;
const WAITS = <span className="text-quiet">Known once it is connected</span>;
const OF = { service: "Service", deployment: "Deployment", statefulset: "Stateful set", pod: "Pod" } as const;
const DOES = { working: "at work", open: "a transaction is open", idle: "waits" } as const;

/** All about one connection: how it is, what stopped it, where it goes and what it uses. */
export function AboutTab({ tab }: { tab: About }) {
  const { desk, connections, form, connect, disconnect, remove, say } = useBench();
  const c = connections.find((x) => x.id === tab.connectionId);
  const tabs = useTabs(desk);
  const catalog = useCatalog();
  const { data, refresh } = useAnswer(desk.client, "db.about", { id: tab.connectionId }, ["databases"]);
  // Sessions come and go without a word from the server.
  const live = c?.state === "on";
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => document.hidden || refresh(), 5_000);
    return () => clearInterval(timer);
  }, [live, refresh]);
  if (!c) return <Blank title="This connection is gone"><p className="text-quiet">It was removed. Close this tab.</p></Blank>;
  const { fields, id } = c;
  const { way } = fields;
  const [on, failed, connecting] = [c.state === "on", c.state === "failed", c.state === "connecting"];
  const since = on ? c.at : failed ? (c.failed?.at ?? null) : null;
  const databases = catalog.databasesOf(id).data;
  const titleOf = (t: string | null) => {
    const found = tabs.all.find((x) => x.id === t);
    return t === null ? "The lists of the app" : t.startsWith("claude:") ? "Claude, reading for you" : found?.kind === "query" ? found.title : "A tab";
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex max-w-3xl flex-col gap-5 p-4 pb-10 sm:p-6">
        <header className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{fields.name}</h2>
            <Stage stage={fields.stage} />
            <span role="status" className={`text-sm ${on ? "text-good" : failed ? "text-bad" : "text-quiet"}`}>
              {c.state === "off" ? "Not connected" : stateWord(c)}
              {since && <span className="text-quiet">, {on ? "since " : ""}{timeText(since)}</span>}
            </span>
          </div>
          {!on && c.steps.length > 0 && <StepList steps={c.steps} />}
          {failed && <p role="alert" className="max-w-[75ch] text-sm [overflow-wrap:anywhere]">{c.problem}</p>}
          {c.state === "off" && lastFailure(c) && <p className="max-w-[75ch] text-sm text-bad [overflow-wrap:anywhere]">{lastFailure(c)} <span className="text-quiet">{timeText(c.failed!.at)}</span></p>}
          {c.asks && <p className="max-w-[75ch] text-sm">{c.asks}</p>}
          {c.notes.map((n) => <p key={n} className="max-w-[75ch] text-sm">{n}</p>)}
          <div className="flex flex-wrap gap-2">
            {on ? <Button onClick={() => disconnect(id)}>Disconnect</Button> : connecting ? <Button onClick={() => disconnect(id)}>Stop</Button> : <Button look="main" onClick={() => connect(id)}>{failed || c.failed ? "Try again" : "Connect"}</Button>}
            <Button onClick={() => form(c)}>Change</Button>
            <Button look="quiet" onClick={() => remove(c)}>Remove</Button>
          </div>
        </header>

        <Part title="Database">
          <Rows>
            <Row name="Kind">{c.version ?? KINDS[fields.kind]}</Row>
            <Row name="May">{MAYS[fields.may]}</Row>
            {fields.kind !== "sqlite" && <Row name="Encrypted">{data?.encrypted === true ? "Yes" : data?.encrypted === false ? "No" : <span className="text-quiet">{ENCRYPTS[fields.encrypt]}</span>}</Row>}
            {fields.kind === "sqlite" && <Row name="File"><Name>{fields.file}</Name></Row>}
            {fields.kind !== "sqlite" && databases && <Row name="Shown">{databases.shown.length === 0 ? "None" : databases.shown.map((d) => <Shown key={d} connection={c} database={d} />)}<span className="text-quiet">{databases.shown.length} of {databases.databases.length} databases. Choose them in the list.</span></Row>}
          </Rows>
        </Part>

        {way.by === "kube" && (
          <Part title="Through Kubernetes">
            <Rows>
              <Row name="Cluster"><Name>{way.context}</Name></Row>
              <Row name="Namespace"><Name>{way.namespace}</Name></Row>
              <Row name={OF[way.target.kind]}><Name>{way.target.name}</Name></Row>
              {way.target.kind !== "pod" && <Row name="Pod">{data?.pod ? <Name>{data.pod}</Name> : WAITS}</Row>}
              {(data?.container ?? way.container) && <Row name="Container"><Name>{data?.container ?? way.container}</Name></Row>}
              <Row name="Other programs">{c.port !== null ? <PortLine port={c.port} onCopied={() => say("Copied")} /> : fields.openPort ? WAITS : <span className="text-quiet">Not let in</span>}</Row>
            </Rows>
          </Part>
        )}

        {fields.kind !== "sqlite" && (
          <Part title="Signs in with">
            <Rows>{VALUE_NAMES.map((name) => <Value key={name} name={name} connection={c} read={name === "password" ? null : (data?.[name]?.toString() ?? null)} />)}</Rows>
          </Part>
        )}

        {on && (
          <Part title="Open sessions" more={fields.kind !== "sqlite" && <Button className={SMALL} onClick={() => desk.setTabs((t) => openManage(t, id, "sessions"))}>All on the server</Button>}>
            {data?.sessions.length ? (
              <ul className="flex flex-col gap-1 text-sm">
                {data.sessions.map((s, i) => (
                  <li key={i}>
                    {titleOf(s.tab)}
                    <span className="text-quiet">{s.database && <>, <Name>{s.database}</Name></>}, {DOES[s.state]}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-quiet">None right now. One opens when it is needed.</p>
            )}
          </Part>
        )}
      </div>
    </div>
  );
}

/** A database, and the schemas of it as far as it was opened. */
function Shown({ connection, database }: { connection: DbConnection; database: string }) {
  const inside = useCatalog().objectsOf(connection.id, database).data;
  return (
    <span className="block">
      <Name>{database}</Name>
      {inside && inside.all.length > 0 && <span className="text-quiet">: {inside.schemas.length === 0 ? "no schema" : inside.schemas.join(", ")} ({inside.schemas.length} of {inside.all.length} schemas)</span>}
    </span>
  );
}

/** What it is, and where it comes from. A password is only named. */
function Value({ name, connection: c, read }: { name: ValueName; connection: DbConnection; read: string | null }) {
  const v = c.fields[name] as DbValue | { from: "typed"; value: null } | null;
  const look = c.fields.way.by === "kube" ? doubt(formOf(c).values, name, null) : null;
  const shown = name === "password" ? null : v?.from === "typed" ? v.value : read;
  return (
    <Row name={VALUES[name]}>
      {shown !== null && <Name>{shown}</Name>}
      {v?.from === "pod" && <span className={shown === null ? "" : "text-quiet"}>{shown === null ? "From " : ", from "}<Name>{v.name}</Name></span>}
      {name === "password" && v?.from !== "pod" && (c.hasPassword ? "In the Keychain of this Mac" : <span className="text-quiet">None</span>)}
      {name !== "password" && v === null && shown === null && <span className="text-quiet">Not given</span>}
      {look && <span className="block text-xs text-ask">{look}</span>}
    </Row>
  );
}
