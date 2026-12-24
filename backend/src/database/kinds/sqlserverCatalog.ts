import type { DbObjectKind } from "../../../../shared/database.ts";
import { ask, type Catalog, firstOf, grouped, isYes, listOf, numberOf } from "../driver.ts";
import { gone, tablesOf } from "./postgresCatalog.ts";

const KINDS: Record<string, DbObjectKind> = { U: "table", V: "view", P: "procedure", FN: "function", IF: "function", TF: "function", SO: "sequence", TR: "trigger", TT: "type" };
const quoteMs = (name: string) => `[${name.replaceAll("]", "]]")}]`;
const TYPE = `CASE WHEN t.name IN ('varchar', 'char', 'varbinary', 'binary') THEN t.name + '(' + CASE c.max_length WHEN -1 THEN 'max' ELSE CAST(c.max_length AS varchar(10)) END + ')'
  WHEN t.name IN ('nvarchar', 'nchar') THEN t.name + '(' + CASE c.max_length WHEN -1 THEN 'max' ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')'
  WHEN t.name IN ('decimal', 'numeric') THEN t.name + '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')'
  WHEN t.name IN ('datetime2', 'datetimeoffset', 'time') THEN t.name + '(' + CAST(c.scale AS varchar(10)) + ')' ELSE t.name END`;
const inThese = (schemas: readonly string[]) => `SCHEMA_NAME(o.schema_id) IN (${schemas.map((_, i) => `@p${i + 1}`).join(", ")})`;
const HERE = "o.object_id = OBJECT_ID(QUOTENAME(@p1) + '.' + QUOTENAME(@p2))";

export const sqlserverCatalog: Catalog = {
  async version(s) {
    const [row] = await ask(s, "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(100)) AS v, CAST(SERVERPROPERTY('Edition') AS nvarchar(200)) AS e");
    return `SQL Server ${row?.v ?? ""}${row?.e ? ` (${row.e})` : ""}`;
  },
  async databases(s) {
    const rows = await ask(
      s,
      `SELECT d.name AS name, SUSER_SNAME(d.owner_sid) AS owner, d.collation_name AS encoding, (SELECT COUNT(*) FROM sys.dm_exec_sessions x WHERE x.database_id = d.database_id AND x.is_user_process = 1) AS connections,
        (SELECT SUM(CAST(f.size AS bigint)) * 8192 FROM sys.master_files f WHERE f.database_id = d.database_id) AS bytes FROM sys.databases d WHERE d.state = 0 ORDER BY d.name`,
    ).catch(() => ask(s, "SELECT name, NULL AS owner, collation_name AS encoding, NULL AS connections, NULL AS bytes FROM sys.databases ORDER BY name"));
    return rows.map((r) => ({ name: r.name!, owner: r.owner ?? null, bytes: numberOf(r.bytes), encoding: r.encoding ?? null, connections: numberOf(r.connections) }));
  },
  async databaseNames(s) {
    const all = (await ask(s, "SELECT name FROM sys.databases WHERE state = 0 ORDER BY name")).map((r) => r.name!);
    const [here] = await ask(s, "SELECT DB_NAME() AS name");
    return { all, first: firstOf(all, here?.name, ["master", "tempdb", "model", "msdb"]) };
  },
  async schemaNames(s) {
    const rows = await ask(s, "SELECT s.name AS name, CASE WHEN s.name = SCHEMA_NAME() THEN 1 ELSE 0 END AS own, CASE WHEN EXISTS (SELECT 1 FROM sys.objects o WHERE o.schema_id = s.schema_id AND o.type IN ('U', 'V') AND o.is_ms_shipped = 0) THEN 1 ELSE 0 END AS used FROM sys.schemas s WHERE s.schema_id < 16384 AND s.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest') ORDER BY s.name");
    const [here] = await ask(s, "SELECT DB_NAME() AS name");
    const used = rows.filter((r) => isYes(r.used));
    const usual = (r: (typeof rows)[number]) => r.name === "dbo";
    return { database: here?.name ?? "", all: rows.map((r) => r.name!), first: (used.find(usual) ?? used.find((r) => isYes(r.own)) ?? used[0] ?? rows.find(usual) ?? rows[0])?.name ?? null };
  },
  async objects(s, schemas) {
    if (schemas.length === 0) return { objects: [], cut: false };
    const rows = await ask(
      s,
      `SELECT TOP 5001 SCHEMA_NAME(o.schema_id) AS sch, o.name AS name, RTRIM(o.type) AS kind, p.n AS n, p.bytes AS bytes FROM sys.objects o
      LEFT JOIN (SELECT object_id, SUM(CASE WHEN index_id < 2 THEN row_count ELSE 0 END) AS n, SUM(reserved_page_count) * 8192 AS bytes FROM sys.dm_db_partition_stats GROUP BY object_id) p ON p.object_id = o.object_id AND o.type = 'U'
      WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'SO', 'TR') AND ${inThese(schemas)} ORDER BY sch, o.name`,
      schemas,
    ).catch(() => ask(s, `SELECT TOP 5001 SCHEMA_NAME(o.schema_id) AS sch, o.name AS name, RTRIM(o.type) AS kind, NULL AS n, NULL AS bytes FROM sys.objects o WHERE o.is_ms_shipped = 0 AND o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF', 'SO', 'TR') AND ${inThese(schemas)} ORDER BY sch, o.name`, schemas));
    return { objects: rows.slice(0, 5_000).map((r) => ({ schema: r.sch!, name: r.name!, kind: KINDS[r.kind!] ?? "table", rows: numberOf(r.n), bytes: numberOf(r.bytes) })), cut: rows.length > 5_000 };
  },
  async names(s, schemas) {
    if (schemas.length === 0) return { schemas: [], tables: [], functions: [], cut: false };
    const rows = await ask(s, `SELECT TOP 40001 SCHEMA_NAME(o.schema_id) AS [schema], o.name AS name, RTRIM(o.type) AS kind, c.name AS col, ${TYPE} AS type FROM sys.objects o JOIN sys.columns c ON c.object_id = o.object_id JOIN sys.types t ON t.user_type_id = c.user_type_id WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0 AND ${inThese(schemas)} ORDER BY 1, o.name, c.column_id`, schemas);
    const functions = await ask(s, `SELECT TOP 2000 o.name AS name FROM sys.objects o WHERE o.type IN ('FN', 'IF', 'TF') AND o.is_ms_shipped = 0 AND ${inThese(schemas)} ORDER BY o.name`, schemas);
    return { schemas: [...schemas], tables: tablesOf(rows.slice(0, 40_000), KINDS), functions: functions.map((r) => r.name!), cut: rows.length > 40_000 };
  },
  async table(s, schemaOr, name) {
    const schema = schemaOr ?? "dbo";
    const at = [schema, name];
    const [about] = await ask(s, `SELECT RTRIM(o.type) AS kind, OBJECT_DEFINITION(o.object_id) AS text FROM sys.objects o WHERE ${HERE}`, at);
    if (!about) throw gone(name);
    const columns = await ask(
      s,
      `SELECT c.name AS name, ${TYPE} AS type, c.is_nullable AS nullable, d.definition AS dflt, c.is_identity AS ident, c.is_computed AS computed, cc.definition AS formula, CAST(e.value AS nvarchar(4000)) AS comment,
        CASE WHEN EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns k ON k.object_id = i.object_id AND k.index_id = i.index_id WHERE i.is_primary_key = 1 AND i.object_id = c.object_id AND k.column_id = c.column_id) THEN 1 ELSE 0 END AS pk,
        SCHEMA_NAME(ro.schema_id) AS to_schema, ro.name AS to_table, rc.name AS to_column
      FROM sys.objects o JOIN sys.columns c ON c.object_id = o.object_id JOIN sys.types t ON t.user_type_id = c.user_type_id
      LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
      LEFT JOIN sys.extended_properties e ON e.class = 1 AND e.major_id = c.object_id AND e.minor_id = c.column_id AND e.name = 'MS_Description'
      OUTER APPLY (SELECT TOP 1 f.referenced_object_id, f.referenced_column_id FROM sys.foreign_key_columns f WHERE f.parent_object_id = c.object_id AND f.parent_column_id = c.column_id) f
      LEFT JOIN sys.objects ro ON ro.object_id = f.referenced_object_id LEFT JOIN sys.columns rc ON rc.object_id = f.referenced_object_id AND rc.column_id = f.referenced_column_id
      WHERE ${HERE} ORDER BY c.column_id`,
      at,
    );
    const parts = await ask(s, `SELECT i.name AS name, i.is_unique AS uniq, i.is_primary_key AS pk, i.is_unique_constraint AS rule_, i.type_desc AS type, i.filter_definition AS filter, c.name AS col FROM sys.objects o JOIN sys.indexes i ON i.object_id = o.object_id JOIN sys.index_columns k ON k.object_id = i.object_id AND k.index_id = i.index_id AND k.is_included_column = 0 JOIN sys.columns c ON c.object_id = k.object_id AND c.column_id = k.column_id WHERE ${HERE} ORDER BY i.is_primary_key DESC, i.name, k.key_ordinal`, at);
    const points = await ask(s, `SELECT f.name AS name, c.name AS col, SCHEMA_NAME(ro.schema_id) AS to_schema, ro.name AS to_table, rc.name AS to_column, f.delete_referential_action_desc AS on_delete FROM sys.objects o JOIN sys.foreign_keys f ON f.parent_object_id = o.object_id JOIN sys.foreign_key_columns k ON k.constraint_object_id = f.object_id JOIN sys.columns c ON c.object_id = k.parent_object_id AND c.column_id = k.parent_column_id JOIN sys.objects ro ON ro.object_id = k.referenced_object_id JOIN sys.columns rc ON rc.object_id = k.referenced_object_id AND rc.column_id = k.referenced_column_id WHERE ${HERE} ORDER BY f.name, k.constraint_column_id`, at);
    const checks = await ask(s, `SELECT k.name AS name, k.definition AS text FROM sys.objects o JOIN sys.check_constraints k ON k.parent_object_id = o.object_id WHERE ${HERE}`, at);
    const triggers = await ask(s, `SELECT t.name AS name, OBJECT_DEFINITION(t.object_id) AS text FROM sys.objects o JOIN sys.triggers t ON t.parent_id = o.object_id WHERE ${HERE}`, at);
    const list = (names: (string | null | undefined)[]) => names.map((n) => quoteMs(n ?? "?")).join(", ");
    const indexes = [...grouped(parts, (p) => p.name!)].map(([index, of]) => ({ name: index, columns: of.map((p) => p.col!), unique: isYes(of[0]!.uniq), primary: isYes(of[0]!.pk), rule: isYes(of[0]!.rule_), text: `${isYes(of[0]!.uniq) ? "UNIQUE " : ""}${of[0]!.type} (${list(of.map((p) => p.col))})${of[0]!.filter ? ` WHERE ${of[0]!.filter}` : ""}` }));
    const rules = [
      ...indexes.filter((i) => i.primary || i.rule).map((i) => ({ name: i.name, kind: i.primary ? ("primary" as const) : ("unique" as const), text: `${i.primary ? "PRIMARY KEY" : "UNIQUE"} (${list(i.columns)})` })),
      ...[...grouped(points, (p) => p.name!)].map(([rule, of]) => ({ name: rule, kind: "foreign" as const, text: `FOREIGN KEY (${list(of.map((p) => p.col))}) REFERENCES ${quoteMs(of[0]!.to_schema!)}.${quoteMs(of[0]!.to_table!)} (${list(of.map((p) => p.to_column))})${of[0]!.on_delete === "NO_ACTION" ? "" : ` ON DELETE ${of[0]!.on_delete!.replace("_", " ")}`}` })),
      ...checks.map((c) => ({ name: c.name!, kind: "check" as const, text: `CHECK ${c.text}` })),
    ];
    const full = `${quoteMs(schema)}.${quoteMs(name)}`;
    const lines = [
      ...columns.map((c) => `  ${quoteMs(c.name!)} ${isYes(c.computed) ? `AS ${c.formula}` : `${c.type}${isYes(c.ident) ? " IDENTITY" : ""}${c.dflt ? ` DEFAULT ${c.dflt}` : ""} ${isYes(c.nullable) ? "NULL" : "NOT NULL"}`}`),
      ...rules.map((r) => `  CONSTRAINT ${quoteMs(r.name)} ${r.text}`),
    ];
    const more = indexes.filter((i) => !i.primary && !i.rule).map((i) => `CREATE ${i.unique ? "UNIQUE " : ""}INDEX ${quoteMs(i.name)} ON ${full} ${i.text.slice(i.text.indexOf("("))};`);
    return {
      schema,
      name,
      kind: KINDS[about.kind!] ?? "table",
      columns: columns.map((c) => ({ name: c.name!, type: c.type!, nullable: isYes(c.nullable), default: isYes(c.ident) ? "identity" : (c.dflt ?? null), key: isYes(c.pk), generated: isYes(c.computed) || isYes(c.ident), comment: c.comment ?? null, to: c.to_table ? { schema: c.to_schema ?? null, table: c.to_table, column: c.to_column! } : null })),
      indexes: indexes.map(({ rule: _, ...i }) => i),
      rules,
      triggers: triggers.map((t) => ({ name: t.name!, text: t.text ?? "" })),
      text: about.text ?? [`CREATE TABLE ${full} (\n${lines.join(",\n")}\n);`, ...more].join("\n\n"),
    };
  },
  async source(s, schema, name, kind) {
    if (kind === "table" || kind === "view") return (await sqlserverCatalog.table(s, schema, name)).text;
    const [row] = await ask(s, `SELECT COALESCE(OBJECT_DEFINITION(o.object_id), '-- ' + o.name + ' is encrypted, or this login may not see how it is made.') AS text FROM sys.objects o WHERE ${HERE}`, [schema ?? "dbo", name]);
    if (!row?.text) throw gone(name);
    return row.text;
  },
  async logins(s) {
    const logins = await ask(
      s,
      `SELECT p.name AS name, CASE WHEN p.is_disabled = 0 AND p.type <> 'R' THEN 1 ELSE 0 END AS can_login, IS_SRVROLEMEMBER('sysadmin', p.name) AS admin, IS_SRVROLEMEMBER('dbcreator', p.name) AS makes_db, IS_SRVROLEMEMBER('securityadmin', p.name) AS makes_logins,
        (SELECT r.name AS n FROM sys.server_role_members m JOIN sys.server_principals r ON r.principal_id = m.role_principal_id WHERE m.member_principal_id = p.principal_id FOR JSON PATH) AS groups,
        (SELECT COUNT(*) FROM sys.dm_exec_sessions x WHERE x.login_name = p.name AND x.is_user_process = 1) AS connections
      FROM sys.server_principals p WHERE p.type IN ('S', 'U', 'G') AND p.name NOT LIKE '##%' AND p.name NOT LIKE 'NT %' ORDER BY p.name`,
    );
    const grants = await ask(
      s,
      `SELECT USER_NAME(p.grantee_principal_id) AS login, CASE p.class WHEN 0 THEN 'database ' + DB_NAME() WHEN 3 THEN 'schema ' + SCHEMA_NAME(p.major_id) ELSE COALESCE(OBJECT_SCHEMA_NAME(p.major_id) + '.' + OBJECT_NAME(p.major_id), '?') END AS place, p.permission_name AS may
      FROM sys.database_permissions p WHERE p.state IN ('G', 'W') AND p.class IN (0, 1, 3) AND (p.class <> 1 OR p.major_id > 0) AND p.permission_name <> 'CONNECT' ORDER BY 1, 2, 3`,
    );
    return {
      logins: logins.map((r) => ({ name: r.name!, canLogin: isYes(r.can_login), admin: isYes(r.admin), makesDatabases: isYes(r.makes_db), makesLogins: isYes(r.makes_logins), memberOf: r.groups ? (JSON.parse(r.groups) as { n: string }[]).map((g) => g.n) : [], until: null, connections: Number(r.connections ?? 0) })),
      grants: [...grouped(grants, (g) => `${g.login}\n${g.place}`).values()].map((g) => ({ login: g[0]!.login!, on: g[0]!.place!, may: g.map((r) => r.may!) })),
    };
  },
  async sessions(s, own) {
    const rows = await ask(
      s,
      `SELECT CAST(x.session_id AS varchar(20)) AS id, x.login_name AS login, DB_NAME(x.database_id) AS db, x.host_name AS host, x.program_name AS app, x.status AS state, CONVERT(varchar(30), COALESCE(r.start_time, x.last_request_end_time), 126) AS since, t.text AS sql, CAST(NULLIF(r.blocking_session_id, 0) AS varchar(20)) AS waits
      FROM sys.dm_exec_sessions x LEFT JOIN sys.dm_exec_requests r ON r.session_id = x.session_id LEFT JOIN sys.dm_exec_connections c ON c.session_id = x.session_id OUTER APPLY sys.dm_exec_sql_text(COALESCE(r.sql_handle, c.most_recent_sql_handle)) t
      WHERE x.is_user_process = 1 ORDER BY r.start_time DESC`,
    );
    return rows.map((r) => ({ id: r.id!, login: r.login ?? "", database: r.db ?? null, from: r.host ?? null, app: r.app ?? null, state: r.state === "sleeping" ? "idle" : (r.state ?? ""), since: r.since ?? null, sql: r.sql ?? null, waitsFor: listOf(r.waits ? JSON.stringify([r.waits]) : null), own: own.has(r.id!) }));
  },
  async explain(s, sql) {
    await s.run("SET SHOWPLAN_TEXT ON", { whole: true });
    try {
      const answers = await s.run(sql, { whole: true });
      return answers.slice(1).flatMap((a) => a.rows.map((r) => String(r[0]))).join("\n") || answers.flatMap((a) => a.rows.map((r) => String(r[0]))).join("\n");
    } finally {
      await s.run("SET SHOWPLAN_TEXT OFF", { whole: true });
    }
  },
  // A function of SQL Server can't change tables; what can (xp_, OPENQUERY) is known by name.
  doing: async () => [],
  async inside(s, names) {
    // A synonym can stand for something on another server.
    const marks = names.map((_, i) => `@p${i + 1}`).join(", ");
    const rows = await ask(
      s,
      `SELECT o.name AS name, m.definition AS text, 0 AS outside FROM sys.sql_modules m JOIN sys.objects o ON o.object_id = m.object_id WHERE o.is_ms_shipped = 0 AND o.type IN ('V', 'FN', 'IF', 'TF') AND o.name IN (${marks})
      UNION ALL SELECT y.name, y.base_object_name, CASE WHEN PARSENAME(y.base_object_name, 4) IS NULL THEN 0 ELSE 1 END FROM sys.synonyms y WHERE y.name IN (${marks})`,
      names,
    );
    return rows.map((r) => ({ name: r.name!, text: r.text ?? "", outside: isYes(r.outside) }));
  },
};
