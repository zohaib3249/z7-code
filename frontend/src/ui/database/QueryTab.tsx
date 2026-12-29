import { Divider, useSize } from "../Divider.tsx";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DbConnection, DbPart } from "../../../../shared/database.ts";
import { MAYS } from "../../logic/database/form.ts";
import { countText } from "../../logic/database/grid.ts";
import { change, type QueryTab as Query } from "../../logic/database/tabs.ts";
import { plainError } from "../../logic/errors.ts";
import { Button, ErrorText, Exact, IconButton, Menu } from "../bits.tsx";
import { later } from "../later.tsx";
import { Select } from "../Select.tsx";
import { Statements } from "./Approve.tsx";
import { Bar, keyName, SMALL, Stage, useBench, useCatalog } from "./desk.tsx";
import type { Aim, EditorHandle } from "./Editor.tsx";
import { SaveDialog } from "./Kept.tsx";
import { Results, useMistakes } from "./Results.tsx";

// The editor is big: the list of tables does not wait for it.
const SqlEditor = later(() => import("./Editor.tsx").then((m) => m.SqlEditor));
const LIMITS = [100, 500, 2_000, 10_000];
const LIMIT = "z7:db:limit";
const RUN: Record<Aim, [text: string, about: string]> = { mark: ["Run what is marked", "Only the text you marked"], one: ["Run statement", "The statement at the cursor, with the line beside it"], all: ["Run", "What is written here"] };
const NOWHERE = "none";

export function QueryTab({ tab, onHistory }: { tab: Query; onHistory: (what: "saved" | "past") => void }) {
  const { desk, connections, form, say, claude } = useBench();
  const catalog = useCatalog();
  const { runs } = desk;
  const run = useSyncExternalStore(runs.onChange, () => runs.of(tab.id));
  const isOpen = useSyncExternalStore(runs.onChange, () => runs.isOpen(tab.id));
  const connection = connections.find((c) => c.id === tab.connectionId);
  const kind = connection?.fields.kind ?? "postgres";
  const flat = kind === "sqlite";
  const databases = connection && !flat ? catalog.databasesOf(connection.id) : null;
  const handle = useRef<EditorHandle | null>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const [height, setHeight] = useSize("db:editor", 260, 90, () => Math.max(120, (box?.clientHeight ?? 700) - 160));
  const [aim, setAim] = useState<Aim>("all");
  const [limit, setLimit] = useState(() => Number(localStorage.getItem(LIMIT)) || 500);
  const [saving, setSaving] = useState(false);
  const [plan, setPlan] = useState<{ sql: string; text: string | null; error: string | null } | null>(null);
  const [picked, setPicked] = useState(0);
  const mistakes = useMistakes(run);
  const patch = useCallback((p: Partial<Query>) => desk.setTabs((t) => change<Query>(t, tab.id, p)), [desk, tab.id]);

  // The names of the databases are needed for the picker.
  const id = connection?.id;
  const on = connection?.state;
  const hasSchemas = kind === "postgres";
  useEffect(() => {
    if (id === undefined || flat || on !== "on") return;
    void catalog.loadDatabases(id);
    if (hasSchemas) void catalog.loadObjects(id, tab.database);
  }, [id, flat, on, catalog, hasSchemas, tab.database]);
  const schema = hasSchemas && tab.schema ? { schema: tab.schema } : {};
  // After a run the first mistake is shown, else the last that gave rows.
  useEffect(() => {
    if (run?.phase !== "ended") return;
    const bad = run.parts.findIndex((p) => p.kind === "error");
    setPicked(bad >= 0 ? bad : Math.max(0, run.parts.findLastIndex((p) => p.kind === "rows")));
  }, [run]);

  const onHandle = useCallback(
    (h: EditorHandle | null) => {
      handle.current = h;
      desk.pen = h && { now: () => h.now()?.sql ?? null, put: h.put };
    },
    [desk],
  );
  const busy = run?.phase === "running";
  const start = (all: boolean) => {
    if (busy) return;
    if (!connection) return say("Pick the connection this should run on first.", "bad");
    const every = { sql: handle.current?.text() ?? "", at: 0 };
    const what = all ? every : (handle.current?.now() ?? every);
    if (what.sql.trim() === "") return say("There is nothing to run yet. Write a statement first.", "bad");
    setPlan(null);
    void runs.run({ id: connection.id, database: tab.database, ...schema, tab: tab.id, sql: what.sql, limit, at: what.at });
  };
  const more = (sql: string) => {
    if (!run) return;
    const at = run.asked.at + Math.max(0, run.asked.sql.indexOf(sql));
    void runs.run({ ...run.asked, sql, at, limit: run.asked.limit < 2000 ? 2000 : 10_000 });
  };
  const explain = async () => {
    const what = handle.current?.now();
    if (!connection || !what) return say(connection ? "Put the cursor into a statement first." : "Pick the connection first.", "bad");
    setPlan({ sql: what.sql, text: null, error: null });
    try {
      setPlan({ sql: what.sql, error: null, ...(await desk.client.request("db.explain", { id: connection.id, database: tab.database, ...schema, tab: tab.id, sql: what.sql })) });
    } catch (err) {
      setPlan({ sql: what.sql, text: null, error: plainError(err) });
    }
  };
  const save = async () => {
    if (!tab.savedId) return setSaving(true);
    try {
      await desk.client.request("db.keep", { id: tab.savedId, name: tab.title, sql: tab.sql, connectionId: tab.connectionId, database: tab.database });
      say(`Saved as ${tab.title}`);
    } catch (err) {
      say(plainError(err), "bad");
    }
  };
  const fix = (part: Extract<DbPart, { kind: "error" }>) => claude({ text: "Fix this.", sql: part.sql, error: part.message });
  const layOut = () => handle.current?.format() === false && say("There is nothing to lay out: it is empty, tidy already, or not a statement this can lay out.");
  const only = (sql: string) => void (connection && !busy && runs.run({ id: connection.id, database: tab.database, tab: tab.id, ...schema, sql, limit, at: 0 }));

  return (
    <div ref={setBox} className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <Bar>
          <Where tab={tab} connection={connection} connections={connections} databases={databases?.data?.databases ?? []} schemas={hasSchemas && connection ? (catalog.objectsOf(connection.id, tab.database).data?.all ?? []) : []} patch={patch} disabled={busy || isOpen} onNew={() => form(null)} />
          <span className="flex-1" />
          <div className="flex flex-wrap items-center gap-1">
            <Select
              aria-label="How many rows are read at most"
              className="min-h-7! text-xs! pointer-coarse:min-h-10!"
              value={String(limit)}
              options={LIMITS.map((n) => ({ value: String(n), label: `${countText(n, "row")} at most` }))}
              onPick={(n) => {
                setLimit(Number(n));
                try {
                  localStorage.setItem(LIMIT, n);
                } catch {
                  // Only not kept.
                }
              }}
            >
              {countText(limit, "row")}
            </Select>
            {busy ? (
              <Button className={SMALL} disabled={run.stopping} onClick={() => runs.stop(tab.id)}>
                {run.stopping ? "Stopping…" : "Stop"}
              </Button>
            ) : (
              <Button look="main" className={SMALL} disabled={!connection} title={`${RUN[aim][1]} (${keyName("⌘Return", "Ctrl+Enter")})`} onClick={() => start(false)}>
                {RUN[aim][0]}
              </Button>
            )}
            <Button look="quiet" className={`${SMALL} max-sm:disabled:hidden`} disabled={busy || !connection || aim === "all"} title={`Every statement here (${keyName("⇧⌘Return", "Ctrl+Shift+Enter")})`} onClick={() => start(true)}>
              Run all
            </Button>
            <Button look="quiet" className={SMALL} disabled={busy || !connection} title="How the database would do it. It does not run." onClick={() => void explain()}>
              Plan
            </Button>
            <Button look="quiet" className={SMALL} title={`Lay the SQL out in lines (${keyName("⇧⌥F", "Shift+Alt+F")})`} onClick={layOut}>
              Format
            </Button>
            <Button look="quiet" className={SMALL} disabled={tab.sql.trim() === ""} title={`${tab.savedId ? `Save what you changed in “${tab.title}”` : "Keep this query under a name, with a description"} (${keyName("⌘S", "Ctrl+S")})`} onClick={() => void save()}>
              Save
            </Button>
            <IconButton icon="bookmark" label="Saved queries" className="size-7! pointer-coarse:size-10!" onClick={() => onHistory("saved")} />
            <IconButton icon="clock" label="What ran before" className="size-7! pointer-coarse:size-10!" onClick={() => onHistory("past")} />
            {tab.savedId && <Menu label="More for this query" items={[{ text: "Save under another name", onPick: () => setSaving(true) }]} />}
          </div>
        </Bar>
        {isOpen && !busy && (
          <div role="status" className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1 text-sm">
            <span className="flex-1 text-ask">You began a transaction. What you change is not final until you commit it.</span>
            <Button className={SMALL} onClick={() => only("ROLLBACK")}>
              Take it back
            </Button>
            <Button className={SMALL} onClick={() => only("COMMIT")}>
              Commit
            </Button>
          </div>
        )}
        <div className="relative shrink-0" style={{ height: run || plan ? height : undefined, flex: run || plan ? undefined : 1 }}>
          <SqlEditor tab={tab.id} first={tab.sql} kind={kind} id={connection?.id ?? null} database={tab.database} ready={connection?.state === "on"} catalog={catalog} mistakes={mistakes} onChange={(sql) => patch({ sql })} onRun={start} onSave={() => void save()} onAim={setAim} onHandle={onHandle} />
          {tab.sql === "" && <p className="pointer-events-none absolute top-2 left-14 font-mono text-[13px] leading-5 text-quiet/80">{connection ? "Write SQL here" : "Pick a connection above, then write SQL here"}</p>}
        </div>
        {(run || plan) && (
          <>
            <Divider label="Height of the editor" size={height} onSize={setHeight} grows="down" />
            {plan ? (
              <Plan plan={plan} onClose={() => setPlan(null)} />
            ) : (
              run && run.phase !== "asks" && <Results run={run} kind={kind} picked={picked} onPick={setPicked} onStop={() => runs.stop(tab.id)} onMore={more} onGo={(at) => handle.current?.focus(at)} onFix={connection ? fix : null} />
            )}
          </>
        )}
      </div>
      {run?.phase === "asks" && connection && <Statements title={run.checks.length === 1 ? "Run this change?" : "Run these statements?"} connection={connection} database={tab.database} checks={run.checks} note={run.asked.schema ? `Names without a schema are looked for in ${run.asked.schema}.` : undefined} onYes={(typed) => runs.yes(tab.id, typed)} onNo={() => (runs.no(tab.id), setTimeout(() => handle.current?.focus()))} />}
      {saving && <SaveDialog of={{ id: null, name: /^Query \d+$/.test(tab.title) ? "" : tab.title, about: "", sql: tab.sql, connectionId: tab.connectionId, database: tab.database }} onClose={() => setSaving(false)} onSaved={(s) => patch({ savedId: s.id, title: s.name })} />}
    </div>
  );
}

/** Where this runs: always in sight, with its stage. */
function Where({ tab, connection, connections, databases, schemas, patch, disabled, onNew }: { tab: Query; connection: DbConnection | undefined; connections: readonly DbConnection[]; databases: readonly string[]; schemas: readonly string[]; patch: (p: Partial<Query>) => void; disabled: boolean; onNew: () => void }) {
  const NEW = "new";
  const all = databases.length > 0 ? databases : tab.database ? [tab.database] : [];
  const start = connection?.fields.database;
  const own = start?.from === "typed" ? start.value : null; // where it is when nothing was picked
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Select
        aria-label="Connection"
        className="min-h-7! max-w-52 pointer-coarse:min-h-10!"
        disabled={disabled}
        value={connection?.id ?? NOWHERE}
        options={[...(connection ? [] : [{ value: NOWHERE, label: "Pick a connection" }]), ...connections.map((c) => ({ value: c.id, label: c.fields.name, note: `${c.fields.stage}${c.fields.may === "read" ? ", read only" : ""}` })), { value: NEW, label: "Add a connection" }]}
        onPick={(v) => (v === NEW ? onNew() : v !== NOWHERE && patch({ connectionId: v, database: null, schema: null }))}
      />
      {connection && connection.fields.kind !== "sqlite" && (all.length > 0 || tab.database === null) && (
        <Select aria-label="Database" className="min-h-7! max-w-44 pointer-coarse:min-h-10!" disabled={disabled || all.length === 0} value={tab.database ?? ""} options={[...(tab.database === null ? [{ value: "", label: own ?? "Its own database" }] : []), ...all.filter((d) => tab.database !== null || d !== own).map((d) => ({ value: d, label: d }))]} onPick={(d) => patch({ database: d || null, schema: null })} />
      )}
      {(schemas.length > 1 || tab.schema) && (
        <Select aria-label="Schema that names without one are looked for in" className="min-h-7! max-w-40 pointer-coarse:min-h-10!" disabled={disabled} value={tab.schema ?? ""} options={[{ value: "", label: "Usual schema", note: "As the database has it" }, ...[...new Set([...schemas, ...(tab.schema ? [tab.schema] : [])])].map((s) => ({ value: s, label: s }))]} onPick={(s) => patch({ schema: s || null })} />
      )}
      {connection && (
        <span className="flex items-baseline gap-2 px-1 whitespace-nowrap">
          <Stage stage={connection.fields.stage} />
          {connection.fields.may !== "ask" && <span className="text-xs text-quiet">{MAYS[connection.fields.may]}</span>}
        </span>
      )}
    </div>
  );
}

function Plan({ plan, onClose }: { plan: { sql: string; text: string | null; error: string | null }; onClose: () => void }) {
  return (
    <section aria-label="Plan" className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-canvas pr-1 pl-3 text-xs">
        <span className="font-medium">Plan</span>
        <span className="min-w-0 flex-1 truncate font-mono text-quiet">{plan.sql.replace(/\s+/g, " ")}</span>
        <IconButton icon="close" label="Close the plan" className="size-7!" onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3">{plan.error ? <ErrorText>{plan.error}</ErrorText> : plan.text === null ? <p className="text-sm text-quiet">Asking the database…</p> : <Exact className="bg-transparent! p-0! text-xs!">{plan.text}</Exact>}</div>
    </section>
  );
}
