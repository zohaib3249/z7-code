import { useEffect, useState, type ReactNode } from "react";
import type { DbConnection, DbGrant, DbLogin, DbSession } from "../../../../shared/database.ts";
import { bytesText, countText } from "../../logic/database/grid.ts";
import { change, openQuery, type ManageTab as Manage } from "../../logic/database/tabs.ts";
import { age } from "../../logic/sidebar.ts";
import { Blank, Button, ErrorText, Menu, type MenuItem } from "../bits.tsx";
import { useAnswer, useNow } from "../hooks.ts";
import { Bar, NotYet, SMALL, Stage, useBench, useWanted } from "./desk.tsx";
import { DatabaseDialog, GrantDialog, LoginDialog, NameDialog, useTask } from "./Dialogs.tsx";
import { Failed } from "./TableTab.tsx";

const VIEWS = { databases: "Databases", logins: "Logins and rights", sessions: "Sessions" } as const;

/** The server itself: what it holds, who may come in, and who is there now. */
export function ManageTab({ tab }: { tab: Manage }) {
  const { desk, connections } = useBench();
  const connection = connections.find((c) => c.id === tab.connectionId);
  const [wanted, connect] = useWanted(connection);
  if (!connection) return <Blank title="This connection is gone"><p className="text-quiet">It was removed. Close this tab.</p></Blank>;
  if (!wanted) return <NotYet connection={connection} onGo={connect} />;
  const { fields } = connection;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar>
        <div className="segments mr-1.5">
          {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((v) => (
            <button key={v} type="button" aria-pressed={tab.view === v} onClick={() => desk.setTabs((t) => change<Manage>(t, tab.id, { view: v }))} className="min-h-[26px]! pointer-coarse:min-h-[38px]!">
              {VIEWS[v]}
            </button>
          ))}
        </div>
        <span className="flex min-w-0 items-baseline gap-2 text-xs text-quiet">
          <span className="truncate">{fields.name}</span>
          <Stage stage={fields.stage} />
          {fields.may === "read" && <span className="shrink-0">Read only</span>}
          {connection.version && <span className="truncate">{connection.version}</span>}
        </span>
      </Bar>
      {tab.view === "databases" ? <Databases connection={connection} /> : fields.kind === "sqlite" ? (
        <Blank title={tab.view === "logins" ? "SQLite has no logins" : "SQLite has no sessions"}>
          <p className="text-quiet">It is a file on this computer. Who may open the file may do everything in it.</p>
        </Blank>
      ) : tab.view === "logins" ? <Logins connection={connection} /> : <Sessions connection={connection} />}
    </div>
  );
}

const Table = ({ heads, children, wide = 640 }: { heads: string[]; children: ReactNode; wide?: number }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm" style={{ minWidth: wide }}>
      <thead>
        <tr className="border-b border-line">
          {heads.map((h, i) => (
            <th key={i} className={`py-1.5 pr-4 text-xs font-normal text-quiet ${/^(Size|Connections)$/.test(h) ? "text-right" : "text-left"}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="[&>tr]:border-b [&>tr]:border-line [&>tr:hover]:bg-raised [&_td]:py-1.5 [&_td]:pr-4 [&_td.more]:py-0">{children}</tbody>
    </table>
  </div>
);
const Page = ({ children }: { children: ReactNode }) => <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-8">{children}</div>;
const Top = ({ children }: { children: ReactNode }) => <div className="flex min-h-10 items-center gap-2 text-sm text-quiet">{children}</div>;
const Loading = () => <p className="p-4 text-sm text-quiet">Loading…</p>;

function Databases({ connection }: { connection: DbConnection }) {
  const { desk } = useBench();
  const task = useTask();
  const { id, fields } = connection;
  const { data, error, refresh } = useAnswer(desk.client, "db.databases", { id }, ["databases"]);
  const [dialog, setDialog] = useState<{ rename: string } | "new" | null>(null);
  const logins = useAnswer(desk.client, "db.logins", dialog === "new" && fields.kind !== "sqlite" ? { id } : null, []).data?.logins ?? [];
  if (!data) return error ? <Failed title="The databases can’t be shown" error={error} onAgain={refresh} /> : <Loading />;
  const can = fields.may !== "read" && fields.kind !== "sqlite";
  return (
    <Page>
      <Top>
        <span className="flex-1">{countText(data.databases.length, "database")}</span>
        {can && (
          <Button className={SMALL} onClick={() => setDialog("new")}>
            New database
          </Button>
        )}
      </Top>
      <Table heads={["Name", "Belongs to", "Encoding", "Size", "Connections", ""]}>
        {data.databases.map((d) => (
          <tr key={d.name}>
            <td className="font-mono text-xs">{d.name}</td>
            <td className="font-mono text-xs text-quiet">{d.owner}</td>
            <td className="text-xs text-quiet">{d.encoding}</td>
            <td className="text-right text-xs tabular-nums">{d.bytes !== null && bytesText(d.bytes)}</td>
            <td className="text-right text-xs tabular-nums">{d.connections}</td>
            <td className="more w-8 text-right">
              <Menu
                label={`More for ${d.name}`}
                items={[
                  { text: "New query", onPick: () => desk.setTabs((t) => openQuery(t, { connectionId: id, database: fields.kind === "sqlite" ? null : d.name })) },
                  { text: "Copy name", onPick: () => void navigator.clipboard.writeText(d.name) },
                  ...(can ? [...(fields.kind === "mysql" ? [] : [{ text: "Rename", onPick: () => setDialog({ rename: d.name }) }]), { text: "Drop", tone: "bad" as const, onPick: () => task(connection, null, { do: "database.drop", name: d.name }, `Drop the database ${d.name}?`, `${d.name} is gone`, refresh) }] : []),
                ]}
              />
            </td>
          </tr>
        ))}
      </Table>
      {dialog === "new" && <DatabaseDialog connection={connection} logins={logins.map((l) => l.name)} onClose={() => (setDialog(null), refresh())} />}
      {dialog !== null && typeof dialog === "object" && <NameDialog title={`Rename ${dialog.rename}`} value={dialog.rename} hint="Programs that use the old name no longer find it." onClose={() => setDialog(null)} onGo={(to) => task(connection, null, { do: "database.rename", name: dialog.rename, to }, `Rename ${dialog.rename}?`, `It is called ${to} now`, () => (setDialog(null), refresh()))} />}
    </Page>
  );
}

function Logins({ connection }: { connection: DbConnection }) {
  const { desk } = useBench();
  const task = useTask();
  const { id, fields } = connection;
  const { data, error, refresh } = useAnswer(desk.client, "db.logins", { id }, ["databases"]);
  const databases = useAnswer(desk.client, "db.databases", { id }, ["databases"]).data?.databases.map((d) => d.name) ?? [];
  const [dialog, setDialog] = useState<{ what: "new" } | { what: "change" | "grant"; login: DbLogin } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return error ? <Failed title="The logins can’t be shown" error={error} onAgain={refresh} /> : <Loading />;
  const can = fields.may !== "read";
  const can2 = (l: DbLogin) => [l.admin && "everything", l.makesDatabases && !l.admin && "makes databases", l.makesLogins && !l.admin && "makes logins"].filter(Boolean).join(", ");
  const grantsOf = (l: DbLogin) => data.grants.filter((g) => g.login === l.name);
  const items = (l: DbLogin): MenuItem[] => [
    { text: "Copy name", onPick: () => void navigator.clipboard.writeText(l.name) },
    ...(can ? [{ text: "Change, or set a password", onPick: () => setDialog({ what: "change", login: l }) }, { text: "Give rights", onPick: () => setDialog({ what: "grant", login: l }) }, { text: "Drop", tone: "bad" as const, onPick: () => task(connection, null, { do: "login.drop", name: l.name }, `Drop the login ${l.name}?`, `${l.name} is gone`, refresh, "What signs in with it no longer gets in.") }] : []),
  ];
  return (
    <Page>
      <Top>
        <span className="flex-1">{countText(data.logins.length, "login")}</span>
        {can && (
          <Button className={SMALL} onClick={() => setDialog({ what: "new" })}>
            New login
          </Button>
        )}
      </Top>
      <Table heads={["Name", "May sign in", "May also", "Has all rights of", "Connections", ""]} wide={720}>
        {data.logins.flatMap((l) => {
          const grants = grantsOf(l);
          const isOpen = open === l.name;
          return [
            <tr key={l.name}>
              <td className="font-mono text-xs">
                <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : l.name)} className="text-left underline-offset-2 hover:underline">
                  {l.name}
                </button>
              </td>
              <td className="text-xs text-quiet">
                {l.canLogin ? "yes" : "no"}
                {l.until && `, until ${l.until.slice(0, 10)}`}
              </td>
              <td className={`text-xs ${l.admin ? "" : "text-quiet"}`}>{can2(l)}</td>
              <td className="font-mono text-xs text-quiet">{l.memberOf.join(", ")}</td>
              <td className="text-right text-xs tabular-nums">{l.connections}</td>
              <td className="more w-8 text-right">
                <Menu label={`More for ${l.name}`} items={items(l)} />
              </td>
            </tr>,
            ...(isOpen
              ? [
                  <tr key={`${l.name}:rights`} className="hover:bg-transparent!">
                    <td colSpan={6} className="pr-0! pl-5">
                      <Grants grants={grants} admin={l.admin} onTake={can ? (g) => task(connection, targetOf(g).database, { do: "revoke", login: l.name, on: targetOf(g).on, may: g.may }, `Take these rights from ${l.name}?`, "The rights are gone", refresh) : null} />
                    </td>
                  </tr>,
                ]
              : []),
          ];
        })}
      </Table>
      <p className="pt-3 text-xs text-quiet">Click a name to see what it may do.{fields.kind !== "mysql" && " Rights are those in the database this connection starts with."}</p>
      {(dialog?.what === "new" || dialog?.what === "change") && <LoginDialog connection={connection} login={dialog.what === "change" ? dialog.login : null} all={data.logins} onDone={refresh} onClose={() => setDialog(null)} />}
      {dialog?.what === "grant" && <GrantDialog connection={connection} login={dialog.login.name} databases={databases} onDone={refresh} onClose={() => setDialog(null)} />}
    </Page>
  );
}

/** "table shop.public.orders", "schema public", "database shop" as the server writes it. */
function targetOf(g: DbGrant): { database: string | null; on: { kind: "database" | "schema" | "table"; schema: string | null; name: string } } {
  const [, kind = "table", rest = g.on] = /^(database|schema|table) (.+)$/.exec(g.on) ?? [];
  const parts = rest.split(".");
  return { database: null, on: { kind: kind as "table", schema: kind === "table" && parts.length > 1 ? parts.at(-2)! : null, name: parts.at(-1)! } };
}

function Grants({ grants, admin, onTake }: { grants: DbGrant[]; admin: boolean; onTake: ((g: DbGrant) => void) | null }) {
  if (admin) return <p className="text-sm text-quiet">May do everything.</p>;
  if (grants.length === 0) return <p className="text-sm text-quiet">Nothing was given to it by name.</p>;
  return (
    <ul>
      {grants.map((g) => (
        <li key={g.on} className="flex min-h-7 items-center gap-4 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono">{g.on}</span>
          <span className="min-w-0 flex-1 text-quiet">{g.may.join(", ").toLowerCase()}</span>
          {onTake && g.on !== "everything" && g.on !== "?" && (
            <button type="button" onClick={() => onTake(g)} className="shrink-0 text-quiet hover:text-bad">
              Take away
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Sessions({ connection }: { connection: DbConnection }) {
  const { desk } = useBench();
  const task = useTask();
  const now = useNow(1000);
  const { data, error, refresh } = useAnswer(desk.client, "db.sessions", { id: connection.id }, []);
  const [mine, setMine] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => !document.hidden && refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  if (!data) return error ? <Failed title="The sessions can’t be shown" error={error} onAgain={refresh} /> : <Loading />;
  const can = connection.fields.may !== "read";
  const shown = data.sessions.filter((s) => mine || !s.own);
  const own = data.sessions.length - data.sessions.filter((s) => !s.own).length;
  const stop = (s: DbSession, whole: boolean) => task(connection, null, { do: "session.stop", id: s.id, whole }, whole ? `End the session of ${s.login}?` : `Stop what ${s.login} runs?`, whole ? "The session was ended" : "The statement was stopped", refresh, whole ? "The program loses its connection. What it did not commit is taken back." : undefined);
  return (
    <Page>
      <Top>
        <span className="flex-1">{countText(shown.length, "session")}, read again every 5 seconds</span>
        {own > 0 && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
            Also this app’s ({own})
          </label>
        )}
      </Top>
      <ErrorText>{error}</ErrorText>
      <Table heads={["Login", "Database", "State", "Statement", "From", ""]} wide={760}>
        {shown.map((s) => (
          <tr key={s.id}>
            <td className="font-mono text-xs whitespace-nowrap">
              {s.login}
              {s.app && <span className="block max-w-40 truncate font-sans text-quiet">{s.app}</span>}
            </td>
            <td className="font-mono text-xs">{s.database}</td>
            <td className="text-xs whitespace-nowrap">
              {s.state}
              {s.since && <span className="block text-quiet tabular-nums">{Date.now() - Date.parse(s.since) < 60_000 ? `${Math.max(0, Math.round((now - Date.parse(s.since)) / 1000))} s` : age(s.since, now)}</span>}
              {s.waitsFor.length > 0 && <span className="block text-ask">waits for {s.waitsFor.join(", ")}</span>}
            </td>
            <td className="max-w-md">
              <span className="line-clamp-3 font-mono text-xs [overflow-wrap:anywhere]" title={s.sql ?? undefined}>
                {s.sql}
              </span>
            </td>
            <td className="font-mono text-xs text-quiet">
              {s.from}
              <span className="block">{s.id}</span>
            </td>
            <td className="more w-8 text-right">{can && <Menu label={`More for session ${s.id}`} items={[{ text: "Stop its statement", onPick: () => stop(s, false) }, { text: "End the session", tone: "bad", onPick: () => stop(s, true) }]} />}</td>
          </tr>
        ))}
      </Table>
      {shown.length === 0 && <p className="py-3 text-sm text-quiet">Nobody else is connected.</p>}
    </Page>
  );
}
