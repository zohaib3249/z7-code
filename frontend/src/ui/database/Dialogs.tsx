import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { DbColumn, DbConnection, DbKind, DbLogin, DbTask } from "../../../../shared/database.ts";
import { quoteName } from "../../logic/database/sql.ts";
import { Button, Dialog, IconButton, TextField } from "../bits.tsx";
import { Select } from "../Select.tsx";
import { manage } from "./Approve.tsx";
import { SMALL, useBench, useCatalog } from "./desk.tsx";

/** Runs a task after the user saw its statement and said yes. */
export function useTask() {
  const { desk, ask, say } = useBench();
  return (connection: DbConnection, database: string | null, task: DbTask, title: string, done: string, onDone?: () => void, note?: string) =>
    ask(
      manage(connection, database, task, {
        title,
        note,
        onDone: () => {
          say(done);
          // What a login may do is nothing the lists hold.
          if (!/^(login|grant|revoke|session)/.test(task.do)) desk.catalog.changed(connection.id, task.do.startsWith("database.") ? undefined : database);
          onDone?.();
        },
      }, (p) => desk.client.request("db.manage", p)),
    );
}

const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => (
  <label className="flex min-w-0 flex-col gap-1.5 text-sm text-quiet">
    {label}
    {children}
    {hint && <span className="text-xs">{hint}</span>}
  </label>
);
const Check = ({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) => (
  <label className="flex min-h-7 items-center gap-2 text-sm pointer-coarse:min-h-10">
    <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

/** A form that ends in the statement: "Go on" shows it. */
export function Form({ title, can, onGo, onClose, children, wide = false }: { title: string; can: boolean; onGo: () => void; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (can) onGo();
  };
  return (
    <Dialog title={title} onClose={onClose} className={`max-h-[90dvh] ${wide ? "w-[min(52rem,94vw)]!" : ""}`}>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{children}</div>
        <footer className="flex justify-end gap-2 border-t border-line p-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" look="main" disabled={!can}>
            Show the statement
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

const mono = { spellCheck: false, autoComplete: "off", className: "font-mono text-sm!" } as const;

/** One new name. */
export function NameDialog({ title, label = "Name", value = "", hint, onGo, onClose }: { title: string; label?: string; value?: string; hint?: string; onGo: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(value);
  return (
    <Form title={title} can={name.trim() !== "" && name !== value} onGo={() => onGo(name.trim())} onClose={onClose}>
      <Field label={label} hint={hint}>
        <TextField autoFocus onFocus={(e) => e.target.select()} value={name} onChange={(e) => setName(e.target.value)} {...mono} />
      </Field>
    </Form>
  );
}

const TYPES: Record<DbKind, string[]> = {
  postgres: ["bigint", "integer", "text", "varchar(255)", "boolean", "numeric(12,2)", "timestamptz", "date", "uuid", "jsonb", "double precision", "bytea"],
  mysql: ["bigint", "int", "varchar(255)", "text", "tinyint(1)", "decimal(12,2)", "datetime", "timestamp", "date", "json", "double", "blob"],
  sqlite: ["INTEGER", "TEXT", "REAL", "NUMERIC", "BLOB"],
  sqlserver: ["bigint", "int", "nvarchar(255)", "nvarchar(max)", "bit", "decimal(12,2)", "datetime2", "datetimeoffset", "date", "uniqueidentifier", "float", "varbinary(max)"],
};
/** For the key of a new table: the database counts by itself, so a row can be added without one. */
const KEYS: Record<DbKind, string> = { postgres: "bigserial", mysql: "bigint auto_increment", sqlite: "INTEGER", sqlserver: "bigint identity(1,1)" };
/** Any type can be written; the usual ones are offered. */
const TypeField = ({ kind, value, onChange, ...rest }: { kind: DbKind; value: string; onChange: (v: string) => void; className?: string; "aria-label"?: string }) => (
  <>
    <input list={`types-${kind}`} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" {...rest} className={`field font-mono text-sm! ${rest.className ?? ""}`} />
    <datalist id={`types-${kind}`}>
      {TYPES[kind].map((t) => (
        <option key={t} value={t} />
      ))}
    </datalist>
  </>
);

export function TableDialog({ connection, database, schemas, schema: first, onClose }: { connection: DbConnection; database: string | null; schemas: readonly string[]; schema: string | null; onClose: () => void }) {
  const task = useTask();
  const { kind } = connection.fields;
  const [name, setName] = useState("");
  const [schema, setSchema] = useState(first ?? schemas.find((s) => s === "public" || s === "dbo") ?? schemas[0] ?? null);
  const blank = { name: "", type: TYPES[kind][kind === "sqlite" ? 1 : 2]!, nullable: true, default: "", key: false };
  const [columns, setColumns] = useState([{ ...blank, name: "id", type: KEYS[kind], nullable: false, key: true }, blank]);
  const set = (i: number, p: Partial<typeof blank>) => setColumns(columns.map((c, n) => (n === i ? { ...c, ...p } : c)));
  const good = columns.filter((c) => c.name.trim() !== "");
  return (
    <Form
      wide
      title="New table"
      can={name.trim() !== "" && good.length > 0 && good.every((c) => c.type.trim() !== "")}
      onGo={() => task(connection, database, { do: "table.create", schema, name: name.trim(), columns: good.map((c) => ({ ...c, name: c.name.trim(), type: c.type.trim(), nullable: c.nullable && !c.key, default: c.default.trim() || null })) }, `Make the table ${name.trim()}?`, `${name.trim()} is there`, onClose)}
      onClose={onClose}
    >
      <div className="flex flex-wrap gap-3">
        <div className="min-w-48 flex-1 [&>label>*]:w-full">
          <Field label="Name">
            <TextField autoFocus value={name} onChange={(e) => setName(e.target.value)} {...mono} />
          </Field>
        </div>
        {schemas.length > 0 && (
          <Field label="Schema">
            <Select aria-label="Schema" className="min-w-36" value={schema ?? ""} options={schemas.map((s) => ({ value: s, label: s }))} onPick={setSchema} />
          </Field>
        )}
      </div>
      <div className="-mx-4 overflow-x-auto px-4">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead>
            <tr className="text-xs text-quiet [&>th]:pb-1.5 [&>th]:font-normal">
              <th>Column</th>
              <th>Type</th>
              <th>Default</th>
              <th className="text-center">Key</th>
              <th className="text-center">May be empty</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {columns.map((c, i) => (
              <tr key={i} className="[&>td]:py-1 [&>td]:pr-2">
                <td>
                  <input aria-label={`Name of column ${i + 1}`} value={c.name} onChange={(e) => set(i, { name: e.target.value })} spellCheck={false} autoComplete="off" className="field w-full font-mono text-sm!" />
                </td>
                <td>
                  <TypeField aria-label={`Type of column ${i + 1}`} kind={kind} value={c.type} onChange={(type) => set(i, { type })} className="w-full" />
                </td>
                <td>
                  <input aria-label={`Default of column ${i + 1}`} value={c.default} onChange={(e) => set(i, { default: e.target.value })} spellCheck={false} autoComplete="off" className="field w-full font-mono text-sm!" />
                </td>
                <td className="text-center leading-none">
                  <input type="checkbox" aria-label={`Column ${i + 1} is the key`} checked={c.key} onChange={(e) => set(i, { key: e.target.checked })} />
                </td>
                <td className="text-center leading-none">
                  <input type="checkbox" aria-label={`Column ${i + 1} may be empty`} checked={c.nullable && !c.key} disabled={c.key} onChange={(e) => set(i, { nullable: e.target.checked })} />
                </td>
                <td>
                  <IconButton icon="close" label={`Remove column ${i + 1}`} disabled={columns.length === 1} onClick={() => setColumns(columns.filter((_, n) => n !== i))} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button className={`${SMALL} self-start`} onClick={() => setColumns([...columns, blank])}>
        Add a column
      </Button>
    </Form>
  );
}

interface Place { connection: DbConnection; database: string | null; schema: string | null; table: string }

/** `column` null = a new one. */
export function ColumnDialog({ connection, database, schema, table, column, onClose }: Place & { column: DbColumn | null; onClose: () => void }) {
  const task = useTask();
  const { kind } = connection.fields;
  const [name, setName] = useState(column?.name ?? "");
  const [type, setType] = useState(column?.type ?? TYPES[kind][kind === "sqlite" ? 1 : 2]!);
  const [nullable, setNullable] = useState(column?.nullable ?? true);
  const [usual, setUsual] = useState(column?.default ?? "");
  const changed = column && { ...(name.trim() !== column.name && { to: name.trim() }), ...(type.trim() !== column.type && { type: type.trim() }), ...(nullable !== column.nullable && { nullable }), ...(usual !== (column.default ?? "") && { default: usual.trim() || null }) };
  const go = () => {
    const at = { schema, table };
    if (!column) return task(connection, database, { do: "column.add", ...at, name: name.trim(), type: type.trim(), nullable, default: usual.trim() || null }, `Add a column to ${table}?`, `${name.trim()} was added`, onClose);
    task(connection, database, { do: "column.change", ...at, name: column.name, ...changed }, `Change ${column.name} of ${table}?`, `${name.trim()} was changed`, onClose);
  };
  return (
    <Form title={column ? `Change ${column.name}` : `New column in ${table}`} can={name.trim() !== "" && type.trim() !== "" && (!changed || Object.keys(changed).length > 0)} onGo={go} onClose={onClose}>
      <Field label="Name">
        <TextField autoFocus value={name} onChange={(e) => setName(e.target.value)} {...mono} />
      </Field>
      <Field label="Type">
        <TypeField kind={kind} value={type} onChange={setType} />
      </Field>
      <Field label="Default" hint="As SQL: a text in 'quotes', now(), 0. Empty = none.">
        <TextField value={usual} onChange={(e) => setUsual(e.target.value)} {...mono} />
      </Field>
      <Check label="May be empty (NULL)" on={nullable} onChange={setNullable} />
      {!column && !nullable && usual.trim() === "" && <p className="text-sm text-ask">When the table has rows, this needs a default for them.</p>}
    </Form>
  );
}

export function IndexDialog({ connection, database, schema, table, columns, onClose }: Place & { columns: readonly DbColumn[]; onClose: () => void }) {
  const task = useTask();
  const [picked, setPicked] = useState<string[]>([]);
  const [typed, setTyped] = useState<string | null>(null);
  const [unique, setUnique] = useState(false);
  const name = typed ?? (picked.length > 0 ? `${table}_${picked.join("_")}_idx`.slice(0, 60) : "");
  return (
    <Form title={`New index on ${table}`} can={picked.length > 0 && name.trim() !== ""} onGo={() => task(connection, database, { do: "index.create", schema, table, name: name.trim(), columns: picked, unique }, `Make an index on ${table}?`, `${name.trim()} is there`, onClose, "On a big table this can take a while, and writing to it may wait.")} onClose={onClose}>
      <fieldset className="flex flex-col">
        <legend className="mb-1 text-sm text-quiet">Columns, in the order you pick them</legend>
        <div className="max-h-56 overflow-y-auto">
          {columns.map((c) => (
            <label key={c.name} className="flex min-h-7 items-center gap-2 font-mono text-xs pointer-coarse:min-h-10">
              <input type="checkbox" checked={picked.includes(c.name)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.name] : picked.filter((p) => p !== c.name))} />
              {c.name}
              {picked.includes(c.name) && picked.length > 1 && <span className="text-quiet">{picked.indexOf(c.name) + 1}</span>}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Name">
        <TextField value={name} onChange={(e) => setTyped(e.target.value)} {...mono} />
      </Field>
      <Check label="No two rows may have the same" on={unique} onChange={setUnique} />
    </Form>
  );
}

export function DatabaseDialog({ connection, logins, onClose }: { connection: DbConnection; logins: readonly string[]; onClose: () => void }) {
  const task = useTask();
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  return (
    <Form title="New database" can={name.trim() !== ""} onGo={() => task(connection, null, { do: "database.create", name: name.trim(), owner: owner || null }, `Make the database ${name.trim()}?`, `${name.trim()} is there`, onClose)} onClose={onClose}>
      <Field label="Name">
        <TextField autoFocus value={name} onChange={(e) => setName(e.target.value)} {...mono} />
      </Field>
      {connection.fields.kind !== "mysql" && (
        <Field label="Belongs to">
          <Select aria-label="Belongs to" value={owner} options={[{ value: "", label: "The one you sign in with" }, ...logins.map((l) => ({ value: l, label: l }))]} onPick={setOwner} />
        </Field>
      )}
    </Form>
  );
}

/** `login` null = a new one. */
export function LoginDialog({ connection, login, all, onDone, onClose }: { connection: DbConnection; login: DbLogin | null; all: readonly DbLogin[]; onDone: () => void; onClose: () => void }) {
  const task = useTask();
  const { kind } = connection.fields;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [canLogin, setCanLogin] = useState(login?.canLogin ?? true);
  const [makesDatabases, setMakesDatabases] = useState(login?.makesDatabases ?? false);
  const [makesLogins, setMakesLogins] = useState(login?.makesLogins ?? false);
  const [memberOf, setMemberOf] = useState<string[]>(login?.memberOf ?? []);
  const groups = all.filter((l) => l.name !== login?.name && (!l.canLogin || memberOf.includes(l.name)));
  const same = login && password === "" && canLogin === login.canLogin && makesDatabases === login.makesDatabases && makesLogins === login.makesLogins && memberOf.join("\n") === login.memberOf.join("\n");
  const go = () => {
    const done = () => (onDone(), onClose());
    if (!login) return task(connection, null, { do: "login.create", name: name.trim(), password: password || null, canLogin, makesDatabases, makesLogins, memberOf }, `Make the login ${name.trim()}?`, `${name.trim()} is there`, done);
    task(connection, null, { do: "login.change", name: login.name, ...(password !== "" && { password }), ...(canLogin !== login.canLogin && { canLogin }), ...(makesDatabases !== login.makesDatabases && { makesDatabases }), ...(makesLogins !== login.makesLogins && { makesLogins }), ...(memberOf.join("\n") !== login.memberOf.join("\n") && { memberOf }) }, `Change ${login.name}?`, `${login.name} was changed`, done);
  };
  return (
    <Form title={login ? `Change ${login.name}` : "New login"} can={login ? !same : name.trim() !== ""} onGo={go} onClose={onClose}>
      {!login && (
        <Field label="Name">
          <TextField autoFocus value={name} onChange={(e) => setName(e.target.value)} {...mono} />
        </Field>
      )}
      <Field label={login ? "New password" : "Password"} hint={login ? "Empty = it stays as it is." : "It is not kept here. Give it to the person or program that signs in."}>
        <TextField type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <div>
        <Check label="May sign in" on={canLogin} onChange={setCanLogin} />
        <Check label="May make databases" on={makesDatabases} onChange={setMakesDatabases} />
        <Check label="May make logins" on={makesLogins} onChange={setMakesLogins} />
      </div>
      {groups.length > 0 && kind !== "sqlite" && (
        <fieldset>
          <legend className="mb-1 text-sm text-quiet">Has all rights of</legend>
          <div className="max-h-44 overflow-y-auto">
            {groups.map((g) => (
              <Check key={g.name} label={g.name} on={memberOf.includes(g.name)} onChange={(on) => setMemberOf(on ? [...memberOf, g.name] : memberOf.filter((m) => m !== g.name))} />
            ))}
          </div>
        </fieldset>
      )}
    </Form>
  );
}

const RIGHTS: Record<"database" | "schema" | "table", Record<Exclude<DbKind, "sqlite">, string[]>> = {
  database: { postgres: ["CONNECT", "CREATE", "TEMPORARY"], mysql: ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "ALTER", "DROP", "INDEX", "EXECUTE"], sqlserver: ["CONNECT", "SELECT", "INSERT", "UPDATE", "DELETE", "EXECUTE"] },
  schema: { postgres: ["USAGE", "CREATE"], mysql: [], sqlserver: ["SELECT", "INSERT", "UPDATE", "DELETE", "EXECUTE"] },
  table: { postgres: ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"], mysql: ["SELECT", "INSERT", "UPDATE", "DELETE", "ALTER", "INDEX"], sqlserver: ["SELECT", "INSERT", "UPDATE", "DELETE", "REFERENCES"] },
};
export function GrantDialog({ connection, login, databases, onDone, onClose }: { connection: DbConnection; login: string; databases: readonly string[]; onDone: () => void; onClose: () => void }) {
  const task = useTask();
  const catalog = useCatalog();
  const kind = connection.fields.kind as Exclude<DbKind, "sqlite">;
  const own = connection.fields.database;
  const [database, setDatabase] = useState((own?.from === "typed" && databases.find((d) => d === own.value)) || (databases[0] ?? ""));
  const [on, setOn] = useState<"database" | "schema" | "table">("table");
  const objects = catalog.objectsOf(connection.id, database).data;
  const wants = database !== "" && on !== "database";
  useEffect(() => void (wants && catalog.loadObjects(connection.id, database)), [catalog, connection.id, database, wants]);
  const [picked, setPicked] = useState("");
  const [may, setMay] = useState<string[]>(["SELECT"]);
  const rights = RIGHTS[on][kind];
  const tables = (objects?.objects ?? []).filter((o) => o.kind === "table" || o.kind === "view").map((o) => ({ value: JSON.stringify([o.schema, o.name]), label: o.schema ? `${o.schema}.${o.name}` : o.name }));
  const good = may.filter((m) => rights.includes(m));
  const target = on === "database" ? { kind: on, schema: null, name: database } : on === "schema" ? { kind: on, schema: null, name: picked } : picked ? { kind: on, schema: (JSON.parse(picked) as [string | null, string])[0], name: (JSON.parse(picked) as [string | null, string])[1] } : null;
  return (
    <Form title={`Give ${login} rights`} can={target !== null && target.name !== "" && good.length > 0} onGo={() => task(connection, database, { do: "grant", login, on: target!, may: good }, `Give ${login} these rights?`, `${login} has them now`, () => (onDone(), onClose()))} onClose={onClose}>
      <Field label="Database">
        <Select aria-label="Database" value={database} options={databases.map((d) => ({ value: d, label: d }))} onPick={(d) => (setDatabase(d), setPicked(""))} />
      </Field>
      <div className="flex flex-col gap-1.5 text-sm text-quiet">
        On
        <div className="segments self-start">
          {(["database", ...(kind === "mysql" ? [] : ["schema" as const]), "table"] as const).map((o) => (
            <button key={o} type="button" aria-pressed={on === o} onClick={() => (setOn(o), setPicked(""))}>
              {{ database: "The database", schema: "A schema", table: "One table" }[o]}
            </button>
          ))}
        </div>
      </div>
      {on !== "database" && (
        <Field label={on === "schema" ? "Schema" : "Table"}>
          <Select aria-label={on === "schema" ? "Schema" : "Table"} value={picked} disabled={!objects} options={[...(picked ? [] : [{ value: "", label: objects ? "Pick one" : "Loading…" }]), ...(on === "schema" ? (objects?.schemas ?? []).map((s) => ({ value: s, label: s })) : tables)]} onPick={setPicked} />
        </Field>
      )}
      <fieldset>
        <legend className="mb-1 text-sm text-quiet">What it may do</legend>
        <div className="grid grid-cols-2 sm:grid-cols-3">
          {rights.map((r) => (
            <Check key={r} label={r} on={may.includes(r)} onChange={(yes) => setMay(yes ? [...may, r] : may.filter((m) => m !== r))} />
          ))}
        </div>
      </fieldset>
    </Form>
  );
}

/** A start for what has no form: the user writes the rest. */
export function ruleStart(what: "rule" | "trigger", schema: string | null, table: string, kind: DbKind): string {
  const name = `${schema ? `${quoteName(schema, kind)}.` : ""}${quoteName(table, kind)}`;
  if (what === "rule") return kind === "sqlite" ? `-- SQLite can't add a rule to a table that is there.\n-- Make a new table with it, copy the rows, then rename it.` : `ALTER TABLE ${name}\n  ADD CONSTRAINT ${quoteName(`${table}_check`, kind)} CHECK (amount > 0);\n\n-- or, to point to another table:\n-- ALTER TABLE ${name}\n--   ADD CONSTRAINT ${quoteName(`${table}_other_fk`, kind)} FOREIGN KEY (other_id) REFERENCES other (id);`;
  if (kind === "postgres") return `CREATE TRIGGER ${quoteName(`${table}_changed`, kind)}\n  BEFORE UPDATE ON ${name}\n  FOR EACH ROW EXECUTE FUNCTION my_function();`;
  if (kind === "sqlserver") return `CREATE TRIGGER ${quoteName(`${table}_changed`, kind)} ON ${name}\nAFTER UPDATE AS\nBEGIN\n  SET NOCOUNT ON;\n  -- what to do\nEND`;
  return `CREATE TRIGGER ${quoteName(`${table}_changed`, kind)}\nAFTER UPDATE ON ${name}\nFOR EACH ROW\nBEGIN\n  -- what to do\nEND;`;
}
