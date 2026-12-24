import { useEffect, useState, type ReactNode } from "react";
import type { DbColumn, DbConnection } from "../../../../shared/database.ts";
import { quoteName, tableName } from "../../logic/database/sql.ts";
import { openQuery, openTable, type TableTab } from "../../logic/database/tabs.ts";
import { Button, Menu } from "../bits.tsx";
import { SMALL, useBench, useCatalog } from "./desk.tsx";
import { ColumnDialog, IndexDialog, ruleStart, useTask } from "./Dialogs.tsx";
import { Failed } from "./TableTab.tsx";

const HEAD = "sticky top-0 bg-page py-1.5 pr-4 text-left text-xs font-normal text-quiet";
const CELL = "py-1.5 pr-4 align-top";

function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex min-h-9 items-center gap-3 border-b border-line">
        <h2 className="flex-1 text-sm font-medium">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
const None = ({ children }: { children: ReactNode }) => <p className="py-2 text-sm text-quiet">{children}</p>;
const RULE = { foreign: "Points to", check: "Check", unique: "No two the same", primary: "Key" };

/** How a table is built, and changing it. */
export function Structure({ tab, connection }: { tab: TableTab; connection: DbConnection }) {
  const { desk } = useBench();
  const catalog = useCatalog();
  const task = useTask();
  const { connectionId: id, database, schema, name } = tab;
  const { data, error } = catalog.tableOf(id, database, schema, name);
  const [dialog, setDialog] = useState<{ column: DbColumn | null } | "index" | null>(null);
  useEffect(() => void catalog.loadTable(id, database, schema, name, true), [catalog, id, database, schema, name]);
  if (!data) return error ? <Failed title="The structure can’t be shown" error={error} onAgain={() => void catalog.loadTable(id, database, schema, name, true)} /> : <p className="p-4 text-sm text-quiet">Loading…</p>;
  const { kind, may } = connection.fields;
  const can = may !== "read" && tab.object === "table";
  const at = { schema, table: name };
  const full = tableName(schema, name, kind);
  const write = (sql: string) => desk.setTabs((t) => openQuery(t, { connectionId: id, database, sql }));
  const place = { connection, database, schema, table: name };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-8">
      <div className="flex max-w-6xl flex-col gap-6">
        <Part title="Columns" action={can && <Button look="quiet" className={SMALL} onClick={() => setDialog({ column: null })}>Add a column</Button>}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line">
                  {["Name", "Type", "NULL", "Default", "Points to", ""].map((h) => (
                    <th key={h} className={HEAD}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.columns.map((c) => (
                  <tr key={c.name} className="border-b border-line hover:bg-raised">
                    <td className={`${CELL} font-mono text-xs`}>
                      {c.name}
                      {c.key && <span className="ml-2 font-sans text-quiet">key</span>}
                      {c.comment && <span className="block max-w-72 font-sans text-quiet">{c.comment}</span>}
                    </td>
                    <td className={`${CELL} font-mono text-xs`}>{c.type}</td>
                    <td className={`${CELL} text-xs text-quiet`}>{c.nullable ? "may be" : "never"}</td>
                    <td className={`${CELL} max-w-64 font-mono text-xs text-quiet [overflow-wrap:anywhere]`}>{c.generated ? `worked out${c.default ? `: ${c.default}` : ""}` : c.default}</td>
                    <td className={`${CELL} font-mono text-xs`}>
                      {c.to && (
                        <button type="button" className="text-left text-accent underline-offset-2 hover:underline" onClick={() => desk.setTabs((t) => openTable(t, { connectionId: id, database, schema: c.to!.schema ?? schema, name: c.to!.table, object: "table" }, "structure"))}>
                          {c.to.table}.{c.to.column}
                        </button>
                      )}
                    </td>
                    <td className="w-8 text-right">
                      <Menu
                        label={`More for ${c.name}`}
                        items={[
                          { text: "Copy name", onPick: () => void navigator.clipboard.writeText(c.name) },
                          ...(can ? [{ text: "Change", onPick: () => setDialog({ column: c }) }, { text: "Drop", tone: "bad" as const, onPick: () => task(connection, database, { do: "column.drop", ...at, name: c.name }, `Drop ${c.name} from ${name}?`, `${c.name} is gone`) }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Part>
        <Part title="Indexes" action={can && <Button look="quiet" className={SMALL} onClick={() => setDialog("index")}>Add an index</Button>}>
          {data.indexes.length === 0 && <None>None. Looking up rows reads the whole table.</None>}
          <ul>
            {data.indexes.map((i) => (
              <li key={i.name} className="flex items-start gap-4 border-b border-line py-1.5 hover:bg-raised">
                <span className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]" title={i.text}>
                  {i.name}
                  <span className="block text-quiet">{i.columns.join(", ")}</span>
                </span>
                <span className="shrink-0 text-xs text-quiet">{i.primary ? "key" : i.unique ? "no two the same" : ""}</span>
                <Menu label={`More for ${i.name}`} items={[{ text: "Copy statement", onPick: () => void navigator.clipboard.writeText(i.text) }, ...(can && !i.primary ? [{ text: "Drop", tone: "bad" as const, onPick: () => task(connection, database, { do: "index.drop", ...at, name: i.name }, `Drop the index ${i.name}?`, `${i.name} is gone`) }] : [])]} />
              </li>
            ))}
          </ul>
        </Part>
        <Part title="Rules" action={can && <Button look="quiet" className={SMALL} onClick={() => write(ruleStart("rule", schema, name, kind))}>Write a new one</Button>}>
          {data.rules.length === 0 && <None>None</None>}
          <ul>
            {data.rules.map((r) => (
              <li key={r.name} className="flex items-start gap-4 border-b border-line py-1.5 hover:bg-raised">
                <span className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">
                  {r.name}
                  <span className="block text-quiet">{r.text}</span>
                </span>
                <span className="shrink-0 text-xs text-quiet">{RULE[r.kind]}</span>
                {can && kind !== "sqlite" ? <Menu label={`More for ${r.name}`} items={[{ text: "Write the statement to drop it", onPick: () => write(`ALTER TABLE ${full} DROP CONSTRAINT ${quoteName(r.name, kind)};`) }]} /> : <span className="size-7" />}
              </li>
            ))}
          </ul>
        </Part>
        {tab.object === "table" && (
          <Part title="Triggers" action={can && <Button look="quiet" className={SMALL} onClick={() => write(ruleStart("trigger", schema, name, kind))}>Write a new one</Button>}>
            {data.triggers.length === 0 && <None>None</None>}
            <ul>
              {data.triggers.map((t) => (
                <li key={t.name} className="flex items-start gap-4 border-b border-line py-1.5 hover:bg-raised">
                  <span className="min-w-0 flex-1 font-mono text-xs">
                    {t.name}
                    <span className="block max-h-40 overflow-y-auto whitespace-pre-wrap text-quiet [overflow-wrap:anywhere]">{t.text}</span>
                  </span>
                  {can && <Menu label={`More for ${t.name}`} items={[{ text: "Write the statement to drop it", onPick: () => write(`DROP TRIGGER ${quoteName(t.name, kind)}${kind === "postgres" ? ` ON ${full}` : ""};`) }]} />}
                </li>
              ))}
            </ul>
          </Part>
        )}
      </div>
      {dialog === "index" && <IndexDialog {...place} columns={data.columns} onClose={() => setDialog(null)} />}
      {dialog !== null && typeof dialog === "object" && <ColumnDialog {...place} column={dialog.column} onClose={() => setDialog(null)} />}
    </div>
  );
}
