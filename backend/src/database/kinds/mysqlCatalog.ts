import type { DbObjectKind } from "../../../../shared/database.ts";
import { AppError } from "../../lib/errors.ts";
import { ask, type Catalog, firstOf, grouped, isYes, listOf, numberOf, type Row, type Session } from "../driver.ts";
import { gone, tablesOf } from "./postgresCatalog.ts";

const KINDS: Record<string, DbObjectKind> = { "BASE TABLE": "table", VIEW: "view", "SYSTEM VIEW": "view", PROCEDURE: "procedure", FUNCTION: "function", TRIGGER: "trigger" };
const quoteMy = (name: string) => `\`${name.replaceAll("`", "``")}\``;
/** MySQL 8 gives these names in capitals. */
const low = (rows: Row[]): Row[] => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v])));
const get = async (s: Session, sql: string, params: string[] = []) => low(await ask(s, sql, params));

export const mysqlCatalog: Catalog = {
  async version(s) {
    const [row] = await get(s, "SELECT VERSION() AS v");
    const v = row?.v ?? "";
    return /mariadb/i.test(v) ? `MariaDB ${/\d+\.\d+\.\d+/.exec(v)?.[0] ?? v}` : `MySQL ${v.split("-")[0]}`;
  },
  async databases(s) {
    const rows = await get(
      s,
      `SELECT d.schema_name AS name, d.default_character_set_name AS encoding,
        (SELECT SUM(t.data_length + t.index_length) FROM information_schema.tables t WHERE t.table_schema = d.schema_name) AS bytes,
        (SELECT COUNT(*) FROM information_schema.processlist p WHERE p.db = d.schema_name) AS connections
      FROM information_schema.schemata d WHERE d.schema_name NOT IN ('information_schema', 'performance_schema') ORDER BY d.schema_name`,
    );
    return rows.map((r) => ({ name: r.name!, owner: null, bytes: numberOf(r.bytes), encoding: r.encoding ?? null, connections: numberOf(r.connections) }));
  },
  async databaseNames(s) {
    const rows = await get(s, "SELECT schema_name AS name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema', 'performance_schema') ORDER BY schema_name");
    const [here] = await get(s, "SELECT DATABASE() AS name");
    const all = rows.map((r) => r.name!);
    return { all, first: here?.name ?? firstOf(all, null, ["mysql", "sys"]) };
  },
  async objects(s) {
    const rows = await get(
      s,
      `SELECT table_name AS name, table_type AS kind, table_rows AS n, data_length + index_length AS bytes FROM information_schema.tables WHERE table_schema = DATABASE()
      UNION ALL SELECT routine_name, routine_type, NULL, NULL FROM information_schema.routines WHERE routine_schema = DATABASE()
      UNION ALL SELECT trigger_name, 'TRIGGER', NULL, NULL FROM information_schema.triggers WHERE trigger_schema = DATABASE()
      ORDER BY name LIMIT 5001`,
    );
    return { objects: rows.slice(0, 5_000).map((r) => ({ schema: null, name: r.name!, kind: KINDS[r.kind!] ?? "table", rows: numberOf(r.n), bytes: numberOf(r.bytes) })), cut: rows.length > 5_000 };
  },
  async names(s) {
    const rows = await get(s, "SELECT t.table_name AS name, t.table_type AS kind, c.column_name AS col, c.column_type AS type FROM information_schema.tables t LEFT JOIN information_schema.columns c ON c.table_schema = t.table_schema AND c.table_name = t.table_name WHERE t.table_schema = DATABASE() ORDER BY t.table_name, c.ordinal_position LIMIT 40001");
    const functions = await get(s, "SELECT routine_name AS name FROM information_schema.routines WHERE routine_schema = DATABASE() ORDER BY routine_name LIMIT 2000");
    return { schemas: [], tables: tablesOf(rows.slice(0, 40_000), KINDS), functions: functions.map((r) => r.name!), cut: rows.length > 40_000 };
  },
  async table(s, _schema, name) {
    const [about] = await get(s, "SELECT table_type AS kind FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?", [name]);
    if (!about) throw gone(name);
    const isView = KINDS[about.kind!] === "view";
    const columns = await get(s, "SELECT column_name AS name, column_type AS type, is_nullable AS nullable, column_default AS dflt, column_key AS ckey, extra, column_comment AS comment FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position", [name]);
    const points = await get(
      s,
      `SELECT k.constraint_name AS name, k.column_name AS col, k.referenced_table_schema AS to_schema, k.referenced_table_name AS to_table, k.referenced_column_name AS to_column, r.delete_rule AS on_delete, r.update_rule AS on_update, DATABASE() AS here
      FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name AND r.table_name = k.table_name
      WHERE k.table_schema = DATABASE() AND k.table_name = ? AND k.referenced_table_name IS NOT NULL ORDER BY k.constraint_name, k.ordinal_position`,
      [name],
    );
    const parts = await get(s, "SELECT index_name AS name, non_unique AS more, column_name AS col, sub_part AS part, index_type AS type FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ORDER BY index_name = 'PRIMARY' DESC, index_name, seq_in_index", [name]);
    // Not there before MySQL 8.0.16.
    const checks = await get(s, "SELECT c.constraint_name AS name, c.check_clause AS text FROM information_schema.check_constraints c JOIN information_schema.table_constraints t ON t.constraint_schema = c.constraint_schema AND t.constraint_name = c.constraint_name WHERE t.table_schema = DATABASE() AND t.table_name = ?", [name]).catch(() => [] as Row[]);
    const triggers = await get(s, "SELECT trigger_name AS name, action_timing AS at, event_manipulation AS what, action_statement AS text FROM information_schema.triggers WHERE event_object_schema = DATABASE() AND event_object_table = ? ORDER BY trigger_name", [name]);
    const list = (names: (string | null | undefined)[]) => names.map((n) => quoteMy(n ?? "?")).join(", ");
    const indexes = [...grouped(parts, (p) => p.name!)].map(([index, of]) => {
      const cols = of.map((p) => (p.col === null ? "(expression)" : p.part ? `${p.col} (first ${p.part})` : p.col!));
      return { name: index, columns: cols, unique: of[0]!.more === "0", primary: index === "PRIMARY", text: `${of[0]!.more === "0" ? "UNIQUE " : ""}${of[0]!.type} (${cols.join(", ")})` };
    });
    const [made] = await s.run(`SHOW CREATE TABLE ${quoteMy(name)}`, { whole: true });
    return {
      schema: null,
      name,
      kind: isView ? "view" : "table",
      columns: columns.map((c) => {
        const to = points.find((p) => p.col === c.name);
        const auto = /auto_increment/i.test(c.extra ?? "");
        return { name: c.name!, type: c.type!, nullable: isYes(c.nullable), default: auto ? "auto_increment" : (c.dflt ?? null), key: c.ckey === "PRI", generated: /(?:virtual|stored) generated/i.test(c.extra ?? ""), comment: c.comment || null, to: to ? { schema: to.to_schema === to.here ? null : to.to_schema!, table: to.to_table!, column: to.to_column! } : null };
      }),
      indexes,
      rules: [
        ...indexes.filter((i) => i.unique).map((i) => ({ name: i.name, kind: i.primary ? ("primary" as const) : ("unique" as const), text: `${i.primary ? "PRIMARY KEY" : "UNIQUE"} (${i.columns.join(", ")})` })),
        ...[...grouped(points, (p) => p.name!)].map(([rule, of]) => ({ name: rule, kind: "foreign" as const, text: `FOREIGN KEY (${list(of.map((p) => p.col))}) REFERENCES ${quoteMy(of[0]!.to_table!)} (${list(of.map((p) => p.to_column))}) ON DELETE ${of[0]!.on_delete} ON UPDATE ${of[0]!.on_update}` })),
        ...checks.map((c) => ({ name: c.name!, kind: "check" as const, text: `CHECK (${c.text})` })),
      ],
      triggers: triggers.map((t) => ({ name: t.name!, text: `${t.at} ${t.what}\n${t.text}` })),
      text: `${made?.rows[0]?.[1] ?? ""};`,
    };
  },
  async source(s, schema, name, kind) {
    if (kind === "table" || kind === "view") return (await mysqlCatalog.table(s, schema, name)).text;
    const what = kind === "procedure" ? "PROCEDURE" : kind === "function" ? "FUNCTION" : "TRIGGER";
    const [made] = await s.run(`SHOW CREATE ${what} ${quoteMy(name)}`, { whole: true });
    const text = made?.rows[0]?.[2];
    if (typeof text !== "string") throw new AppError("bad_request", "This login may not see how it is made. Ask somebody who manages the database, or connect with another login.");
    return `DELIMITER $$\n${text}$$\nDELIMITER ;`;
  },
  async logins(s) {
    const users = await get(s, "SELECT * FROM mysql.user ORDER BY User, Host").catch(() => {
      throw new AppError("bad_request", "This login may not see the other logins. Connect with one that manages the database.");
    });
    const busy = new Map((await get(s, "SELECT user AS name, COUNT(*) AS n FROM information_schema.processlist GROUP BY user")).map((r) => [r.name, Number(r.n)]));
    // From MySQL 8 on; MariaDB keeps them elsewhere.
    const roles = await get(s, "SELECT CONCAT(TO_USER, '@', TO_HOST) AS who, JSON_ARRAYAGG(CONCAT(FROM_USER, '@', FROM_HOST)) AS roles FROM mysql.role_edges GROUP BY who").catch(() => [] as Row[]);
    const logins = users.map((u) => {
      const name = `${u.user}@${u.host}`;
      return { name, canLogin: u.account_locked !== "Y", admin: u.super_priv === "Y", makesDatabases: u.create_priv === "Y", makesLogins: u.create_user_priv === "Y", memberOf: listOf(roles.find((r) => r.who === name)?.roles), until: null, connections: busy.get(u.user) ?? 0 };
    });
    const plain = (column: string) => `REPLACE(${column}, '''', '')`;
    const grants = await get(
      s,
      `SELECT ${plain("grantee")} AS login, CONCAT(table_schema, '.', table_name) AS place, JSON_ARRAYAGG(privilege_type) AS may FROM information_schema.table_privileges GROUP BY grantee, table_schema, table_name
      UNION ALL SELECT ${plain("grantee")}, CONCAT('database ', table_schema), JSON_ARRAYAGG(privilege_type) FROM information_schema.schema_privileges GROUP BY grantee, table_schema
      UNION ALL SELECT ${plain("grantee")}, 'everything', JSON_ARRAYAGG(privilege_type) FROM information_schema.user_privileges WHERE privilege_type <> 'USAGE' GROUP BY grantee
      LIMIT 5000`,
    );
    return { logins, grants: grants.map((g) => ({ login: g.login!, on: g.place!, may: listOf(g.may).sort() })) };
  },
  async sessions(s, own) {
    const rows = await get(s, "SELECT id, user AS login, db, host, command, time AS secs, state, info FROM information_schema.processlist WHERE command <> 'Daemon' ORDER BY command = 'Sleep', time DESC");
    const waits = await get(s, "SELECT waiting_pid AS id, blocking_pid AS by_id FROM sys.innodb_lock_waits").catch(() => [] as Row[]);
    return rows.map((r) => ({ id: r.id!, login: r.login ?? "", database: r.db ?? null, from: r.host ?? null, app: null, state: r.command === "Sleep" ? "idle" : r.state || (r.command ?? "").toLowerCase(), since: new Date(Date.now() - Number(r.secs ?? 0) * 1000).toISOString(), sql: r.info ?? null, waitsFor: waits.filter((w) => w.id === r.id).map((w) => w.by_id!), own: own.has(r.id!) }));
  },
  async explain(s, sql) {
    const tree = await s.run(`EXPLAIN FORMAT=TREE ${sql}`, { whole: true }).catch(() => null);
    const text = tree?.[0]?.rows[0]?.[0];
    if (typeof text === "string" && text !== "" && !text.includes("<not executable")) return text;
    const [rows] = await s.run(`EXPLAIN ${sql}`, { whole: true });
    return (rows?.rows ?? []).map((r) => r.map((v, i) => `${rows!.columns![i]!.name}: ${v ?? "-"}`).join(", ")).join("\n");
  },
  async doing(s, functions) {
    if (functions.length === 0) return [];
    const marks = functions.map(() => "?").join(", ");
    const own = await get(s, `SELECT DISTINCT LOWER(routine_name) AS name FROM information_schema.routines WHERE routine_type = 'FUNCTION' AND LOWER(routine_name) IN (${marks}) AND NOT (is_deterministic = 'YES' AND sql_data_access IN ('NO SQL', 'READS SQL DATA'))`, functions.map((f) => f.toLowerCase()));
    // From a plug-in: a program of its own. And the few of MySQL that do something to others.
    const plugged = await get(s, "SELECT LOWER(name) AS name FROM mysql.func").catch(() => [] as Row[]);
    const strong = new Set(["get_lock", "release_lock", "release_all_locks", "load_file", "master_pos_wait", "source_pos_wait", "wait_for_executed_gtid_set", "sleep", "benchmark", ...plugged.map((r) => r.name!)]);
    return [...own.map((r) => r.name!), ...functions.filter((f) => strong.has(f.toLowerCase()) || /^(?:asynchronous_|group_replication_|ps_|sys_|audit_|keyring_|mysql_firewall)/i.test(f))];
  },
  async inside(s, names) {
    const [marks, low] = [names.map(() => "?").join(", "), names.map((n) => n.toLowerCase())];
    const own = "NOT IN ('sys', 'mysql', 'information_schema', 'performance_schema')";
    const views = await get(s, `SELECT table_name AS name, view_definition AS text FROM information_schema.views WHERE table_schema ${own} AND LOWER(table_name) IN (${marks})`, low);
    const functions = await get(s, `SELECT routine_name AS name, routine_definition AS text FROM information_schema.routines WHERE routine_schema ${own} AND LOWER(routine_name) IN (${marks})`, low);
    return [...views, ...functions].map((r) => ({ name: r.name!, text: r.text ?? "", outside: false }));
  },
};
