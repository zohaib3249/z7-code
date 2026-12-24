import type { DbObjectKind } from "../../../../shared/database.ts";
import { AppError } from "../../lib/errors.ts";
import { ask, type Catalog, isYes, listOf, numberOf } from "../driver.ts";

const MAX_OBJECTS = 5_000;
const MAX_COLUMNS = 40_000;
const NOT_SYSTEM = "n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'";
const inThese = (schemas: readonly string[]) => `n.nspname IN (${schemas.map((_, i) => `$${i + 1}`).join(", ")})`;
const KINDS: Record<string, DbObjectKind> = { r: "table", p: "table", f: "table", v: "view", m: "materialized", S: "sequence" };

export const quotePg = (name: string) => `"${name.replaceAll('"', '""')}"`;
const full = (schema: string | null, name: string) => `${quotePg(schema ?? "public")}.${quotePg(name)}`;
/** The table itself, found by a name that is given as a value. */
const TABLE = "(SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2)";

export const postgresCatalog: Catalog = {
  async version(s) {
    const [row] = await ask(s, "SELECT current_setting('server_version') AS v");
    return `PostgreSQL ${row?.v?.split(" ")[0] ?? ""}`.trim();
  },
  async databases(s) {
    const rows = await ask(
      s,
      `SELECT d.datname AS name, pg_get_userbyid(d.datdba) AS owner, pg_encoding_to_char(d.encoding) AS encoding,
        CASE WHEN has_database_privilege(d.oid, 'CONNECT') THEN pg_database_size(d.oid) END AS bytes,
        (SELECT count(*) FROM pg_catalog.pg_stat_activity a WHERE a.datid = d.oid) AS connections
      FROM pg_catalog.pg_database d WHERE NOT d.datistemplate AND d.datallowconn ORDER BY d.datname`,
    );
    return rows.map((r) => ({ name: r.name!, owner: r.owner ?? null, bytes: numberOf(r.bytes), encoding: r.encoding ?? null, connections: numberOf(r.connections) }));
  },
  async databaseNames(s) {
    const rows = await ask(s, "SELECT datname AS name, datname = current_database() AS here FROM pg_catalog.pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname");
    return { all: rows.map((r) => r.name!), first: rows.find((r) => isYes(r.here))?.name ?? rows[0]?.name ?? null };
  },
  async schemaNames(s) {
    // Tables of an extension don't count: a `public` with only those is empty to the user.
    const rows = await ask(
      s,
      `SELECT n.nspname AS name, array_position(current_schemas(false), n.nspname) AS own,
        EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace = n.oid AND c.relkind IN ('r','p','f','v','m')
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')) AS used
      FROM pg_catalog.pg_namespace n WHERE ${NOT_SYSTEM} ORDER BY n.nspname`,
    );
    const used = rows.filter((r) => isYes(r.used));
    const own = used.filter((r) => r.own !== null && r.own !== undefined).sort((a, b) => Number(a.own) - Number(b.own));
    const usual = (r: (typeof rows)[number]) => r.name === "public";
    const [{ database } = { database: "" }] = await ask(s, "SELECT current_database() AS database");
    return { database: database ?? "", all: rows.map((r) => r.name!), first: (used.find(usual) ?? own[0] ?? used[0] ?? rows.find(usual) ?? rows[0])?.name ?? null };
  },
  async objects(s, schemas) {
    if (schemas.length === 0) return { objects: [], cut: false };
    const OWN = inThese(schemas);
    const rows = await ask(
      s,
      `SELECT * FROM (
        SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS kind, CASE WHEN c.relkind IN ('r','m') AND c.reltuples >= 0 THEN c.reltuples::bigint END AS rows,
          CASE WHEN c.relkind IN ('r','m','p') THEN pg_total_relation_size(c.oid) END AS bytes
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p','f','v','m','S') AND ${OWN} AND NOT c.relispartition
        UNION ALL
        SELECT DISTINCT n.nspname, p.proname, CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, NULL::bigint, NULL::bigint
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE ${OWN} AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        UNION ALL
        SELECT n.nspname, t.typname, 'type', NULL, NULL FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        WHERE ${OWN} AND (t.typtype IN ('e','d','r') OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c')))
        UNION ALL
        SELECT n.nspname, g.tgname || ' on ' || c.relname, 'trigger', NULL, NULL FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class c ON c.oid = g.tgrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE NOT g.tgisinternal AND ${OWN}
      ) o ORDER BY schema, name LIMIT ${MAX_OBJECTS + 1}`,
      schemas,
    );
    return {
      objects: rows.slice(0, MAX_OBJECTS).map((r) => ({ schema: r.schema!, name: r.name!, kind: KINDS[r.kind!] ?? (r.kind as DbObjectKind), rows: numberOf(r.rows), bytes: numberOf(r.bytes) })),
      cut: rows.length > MAX_OBJECTS,
    };
  },
  async names(s, schemas) {
    if (schemas.length === 0) return { schemas: [], tables: [], functions: [], cut: false };
    const OWN = inThese(schemas);
    const rows = await ask(
      s,
      `SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS kind, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relkind IN ('r','p','f','v','m') AND ${OWN} AND NOT c.relispartition ORDER BY n.nspname, c.relname, a.attnum LIMIT ${MAX_COLUMNS + 1}`,
      schemas,
    );
    const functions = await ask(s, `SELECT DISTINCT p.proname AS name FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE ${OWN} ORDER BY 1 LIMIT 2000`, schemas);
    return { schemas: [...schemas], tables: tablesOf(rows.slice(0, MAX_COLUMNS), KINDS), functions: functions.map((r) => r.name!), cut: rows.length > MAX_COLUMNS };
  },
  async table(s, schemaOr, name) {
    const schema = schemaOr ?? "public";
    const at = [schema, name];
    const [about] = await ask(s, "SELECT c.relkind::text AS kind, CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid, true) END AS view, CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END AS parts FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2", at);
    if (!about) throw gone(name);
    const columns = await ask(
      s,
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS "default",
        COALESCE(a.attnum = ANY(k.conkey), false) AS key, a.attgenerated <> '' AS generated, a.attidentity::text AS identity, col_description(a.attrelid, a.attnum) AS comment,
        fn.nspname AS to_schema, fc.relname AS to_table, fa.attname AS to_column
      FROM pg_catalog.pg_attribute a
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      LEFT JOIN pg_catalog.pg_constraint k ON k.conrelid = a.attrelid AND k.contype = 'p'
      LEFT JOIN LATERAL (SELECT f.confrelid, f.confkey[array_position(f.conkey, a.attnum)] AS num FROM pg_catalog.pg_constraint f WHERE f.conrelid = a.attrelid AND f.contype = 'f' AND a.attnum = ANY(f.conkey) ORDER BY cardinality(f.conkey) LIMIT 1) f ON true
      LEFT JOIN pg_catalog.pg_class fc ON fc.oid = f.confrelid LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
      LEFT JOIN pg_catalog.pg_attribute fa ON fa.attrelid = f.confrelid AND fa.attnum = f.num
      WHERE a.attrelid = ${TABLE} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
      at,
    );
    const indexes = await ask(
      s,
      `SELECT ic.relname AS name, i.indisunique AS uniq, i.indisprimary AS prim, pg_get_indexdef(i.indexrelid) AS text,
        (SELECT json_agg(pg_get_indexdef(i.indexrelid, n, true) ORDER BY n) FROM generate_series(1, i.indnkeyatts) n) AS columns
      FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid WHERE i.indrelid = ${TABLE} ORDER BY i.indisprimary DESC, ic.relname`,
      at,
    );
    const rules = await ask(s, `SELECT conname AS name, contype::text AS kind, pg_get_constraintdef(oid, true) AS text FROM pg_catalog.pg_constraint WHERE conrelid = ${TABLE} AND contype IN ('p','u','f','c') ORDER BY contype DESC, conname`, at);
    const triggers = await ask(s, `SELECT tgname AS name, pg_get_triggerdef(oid, true) AS text FROM pg_catalog.pg_trigger WHERE tgrelid = ${TABLE} AND NOT tgisinternal ORDER BY tgname`, at);
    const kind = KINDS[about.kind!] ?? "table";
    const table = {
      schema,
      name,
      kind,
      columns: columns.map((r) => ({
        name: r.name!,
        type: r.type!,
        nullable: isYes(r.nullable),
        default: isYes(r.generated) ? null : r.identity ? `generated ${r.identity === "a" ? "always" : "by default"} as identity` : (r.default ?? null),
        key: isYes(r.key),
        generated: isYes(r.generated) || r.identity === "a",
        comment: r.comment ?? null,
        to: r.to_table ? { schema: r.to_schema ?? null, table: r.to_table, column: r.to_column! } : null,
      })),
      indexes: indexes.map((r) => ({ name: r.name!, columns: listOf(r.columns).map(unquote), unique: isYes(r.uniq), primary: isYes(r.prim), text: r.text! })),
      rules: rules.map((r) => ({ name: r.name!, kind: ({ p: "primary", u: "unique", f: "foreign", c: "check" } as const)[r.kind as "p"], text: r.text! })),
      triggers: triggers.map((r) => ({ name: r.name!, text: r.text! })),
    };
    if (about.view) return { ...table, text: `CREATE ${kind === "materialized" ? "MATERIALIZED VIEW" : "VIEW"} ${full(schema, name)} AS\n${about.view}` };
    const lines = [
      ...columns.map((r) => {
        const value = isYes(r.generated) ? ` GENERATED ALWAYS AS (${r.default}) STORED` : r.identity ? ` GENERATED ${r.identity === "a" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY` : r.default ? ` DEFAULT ${r.default}` : "";
        return `  ${quotePg(r.name!)} ${r.type}${value}${isYes(r.nullable) ? "" : " NOT NULL"}`;
      }),
      ...table.rules.map((r) => `  CONSTRAINT ${quotePg(r.name)} ${r.text}`),
    ];
    const made = new Set(table.rules.map((r) => r.name));
    const more = [
      ...table.indexes.filter((i) => !made.has(i.name)).map((i) => `${i.text};`),
      ...table.triggers.map((t) => `${t.text};`),
      ...table.columns.filter((c) => c.comment !== null).map((c) => `COMMENT ON COLUMN ${full(schema, name)}.${quotePg(c.name)} IS '${c.comment!.replaceAll("'", "''")}';`),
    ];
    return { ...table, text: [`CREATE TABLE ${full(schema, name)} (\n${lines.join(",\n")}\n)${about.parts ? ` PARTITION BY ${about.parts}` : ""};`, ...more].join("\n\n") };
  },
  async source(s, schemaOr, name, kind) {
    const schema = schemaOr ?? "public";
    const one = async (sql: string, params = [schema, name]) => {
      const rows = await ask(s, sql, params);
      if (rows.length === 0 || !rows[0]!.text) throw gone(name);
      return rows.map((r) => r.text).join("\n\n");
    };
    switch (kind) {
      case "function":
      case "procedure":
        return one("SELECT CASE WHEN p.prokind = 'a' THEN '-- ' || p.proname || ' is an aggregate; its parts are functions of their own.' ELSE pg_get_functiondef(p.oid) || ';' END AS text FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = $2");
      case "trigger":
        return one("SELECT pg_get_triggerdef(g.oid, true) || ';' AS text FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class c ON c.oid = g.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND g.tgname || ' on ' || c.relname = $2");
      case "sequence":
        return one("SELECT format('CREATE SEQUENCE %I.%I AS %s START %s INCREMENT %s MINVALUE %s MAXVALUE %s%s;', schemaname, sequencename, data_type, start_value, increment_by, min_value, max_value, CASE WHEN cycle THEN ' CYCLE' ELSE '' END) AS text FROM pg_catalog.pg_sequences WHERE schemaname = $1 AND sequencename = $2");
      case "type":
        return one(`SELECT CASE t.typtype
            WHEN 'e' THEN format('CREATE TYPE %I.%I AS ENUM (%s);', n.nspname, t.typname, (SELECT string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid))
            WHEN 'd' THEN format('CREATE DOMAIN %I.%I AS %s%s;', n.nspname, t.typname, format_type(t.typbasetype, t.typtypmod), COALESCE(' ' || (SELECT string_agg(pg_get_constraintdef(c.oid), ' ') FROM pg_catalog.pg_constraint c WHERE c.contypid = t.oid), ''))
            WHEN 'c' THEN format('CREATE TYPE %I.%I AS (%s);', n.nspname, t.typname, (SELECT string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)), ', ' ORDER BY a.attnum) FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped))
            ELSE format('-- the range type %I.%I', n.nspname, t.typname) END AS text
          FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND t.typname = $2`);
      default:
        return (await postgresCatalog.table(s, schema, name)).text;
    }
  },
  async logins(s) {
    const logins = await ask(
      s,
      `SELECT r.rolname AS name, r.rolcanlogin AS login, r.rolsuper AS admin, r.rolcreatedb AS makes_db, r.rolcreaterole AS makes_roles, r.rolvaliduntil::text AS until,
        (SELECT json_agg(g.rolname ORDER BY g.rolname) FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS groups,
        (SELECT count(*) FROM pg_catalog.pg_stat_activity a WHERE a.usesysid = r.oid) AS connections
      FROM pg_catalog.pg_roles r WHERE r.rolname NOT LIKE 'pg\\_%' ORDER BY r.rolname`,
    );
    const grants = await ask(
      s,
      `SELECT login, "on", json_agg(DISTINCT may ORDER BY may) AS may FROM (
        SELECT COALESCE(NULLIF(pg_get_userbyid(x.grantee), 'unknown (OID=0)'), 'public') AS login, n.nspname || '.' || c.relname AS "on", x.privilege_type AS may, c.relowner AS owner, x.grantee
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) x WHERE c.relkind IN ('r','p','v','m','f') AND ${NOT_SYSTEM}
        UNION ALL
        SELECT COALESCE(NULLIF(pg_get_userbyid(x.grantee), 'unknown (OID=0)'), 'public'), 'schema ' || n.nspname, x.privilege_type, n.nspowner, x.grantee FROM pg_catalog.pg_namespace n, aclexplode(n.nspacl) x WHERE ${NOT_SYSTEM}
        UNION ALL
        SELECT COALESCE(NULLIF(pg_get_userbyid(x.grantee), 'unknown (OID=0)'), 'public'), 'database ' || d.datname, x.privilege_type, d.datdba, x.grantee FROM pg_catalog.pg_database d, aclexplode(d.datacl) x WHERE d.datname = current_database()
      ) g WHERE grantee <> owner GROUP BY login, "on" ORDER BY login, "on" LIMIT 5000`,
    );
    return {
      logins: logins.map((r) => ({ name: r.name!, canLogin: isYes(r.login), admin: isYes(r.admin), makesDatabases: isYes(r.makes_db), makesLogins: isYes(r.makes_roles), memberOf: listOf(r.groups), until: r.until === "infinity" ? null : (r.until ?? null), connections: Number(r.connections ?? 0) })),
      grants: grants.map((r) => ({ login: r.login!, on: r.on!, may: listOf(r.may) })),
    };
  },
  async sessions(s, own) {
    const rows = await ask(
      s,
      `SELECT pid::text AS id, usename AS login, datname AS database, host(client_addr) AS "from", application_name AS app, COALESCE(state, 'unknown') AS state,
        COALESCE(CASE WHEN state = 'active' THEN query_start ELSE state_change END, backend_start)::text AS since, NULLIF(query, '') AS sql, array_to_json(pg_blocking_pids(pid)) AS waits
      FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend' ORDER BY state = 'active' DESC, since`,
    );
    return rows.map((r) => ({ id: r.id!, login: r.login ?? "", database: r.database ?? null, from: r.from ?? null, app: r.app || null, state: r.state!, since: r.since ?? null, sql: r.sql ?? null, waitsFor: (JSON.parse(r.waits ?? "[]") as number[]).map(String), own: own.has(r.id!) }));
  },
  async explain(s, sql) {
    const [answer] = await s.run(`EXPLAIN ${sql}`, { whole: true });
    return (answer?.rows ?? []).map((r) => String(r[0])).join("\n");
  },
  async doing(s, functions) {
    // `provolatile`: the function itself says that its value only depends on what it is given and what stands in the tables.
    const rows = await ask(s, "SELECT DISTINCT proname AS name FROM pg_catalog.pg_proc WHERE proname = ANY(SELECT json_array_elements_text($1::json)) AND (provolatile = 'v' OR prokind = 'p')", [JSON.stringify(functions)]);
    return rows.map((r) => r.name!);
  },
  async inside(s, names) {
    // Of a function in C its name there. `query` and `program`: what a foreign table is may be anything.
    const rows = await ask(
      s,
      `WITH w AS (SELECT json_array_elements_text($1::json) AS name)
      SELECT c.relname AS name, pg_get_viewdef(c.oid) AS text, 'f' AS outside FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind = 'v' AND c.relname IN (SELECT name FROM w) AND ${NOT_SYSTEM}
      UNION ALL SELECT c.relname, '', 't' FROM pg_catalog.pg_foreign_table f JOIN pg_catalog.pg_class c ON c.oid = f.ftrelid WHERE c.relname IN (SELECT name FROM w) AND EXISTS (SELECT 1 FROM unnest(f.ftoptions) o WHERE o ~* '^(program|query|sql_query)=')
      UNION ALL SELECT p.proname, CASE WHEN l.lanname IN ('c', 'internal') THEN p.prosrc || '()' ELSE pg_get_functiondef(p.oid) END, CASE WHEN l.lanpltrusted OR l.lanname IN ('c', 'internal') THEN 'f' ELSE 't' END
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE p.prokind IN ('f', 'p') AND p.proname IN (SELECT name FROM w) AND ${NOT_SYSTEM}`,
      [JSON.stringify(names)],
    );
    return rows.map((r) => ({ name: r.name!, text: r.text ?? "", outside: isYes(r.outside) }));
  },
};

export const gone = (name: string) => new AppError("not_found", `“${name}” is not there any more. Load the list again.`);
const unquote = (name: string) => (/^".*"$/.test(name) ? name.slice(1, -1).replaceAll('""', '"') : name);

/** Rows of table and column to tables with columns. */
export function tablesOf(rows: readonly { schema?: string | null; name?: string | null; kind?: string | null; col?: string | null; type?: string | null }[], kinds: Record<string, DbObjectKind>) {
  const tables: { schema: string | null; name: string; kind: DbObjectKind; columns: { name: string; type: string }[] }[] = [];
  for (const r of rows) {
    const last = tables.at(-1);
    const table = last && last.name === r.name && last.schema === (r.schema ?? null) ? last : { schema: r.schema ?? null, name: r.name!, kind: kinds[r.kind!] ?? "table", columns: [] };
    if (table !== last) tables.push(table);
    if (r.col) table.columns.push({ name: r.col, type: r.type ?? "" });
  }
  return tables;
}
