import { AppError } from "../../lib/errors.ts";
import type { DbObjectKind } from "../../../../shared/database.ts";
import { ask, type Catalog, grouped, isYes, numberOf } from "../driver.ts";
import { split } from "../split.ts";
import { gone, tablesOf } from "./postgresCatalog.ts";

const KINDS: Record<string, DbObjectKind> = { table: "table", virtual: "table", view: "view", trigger: "trigger" };
const FILES_ONLY = new AppError("bad_request", "SQLite is one file without logins: whoever can open the file can do everything in it.");
export const quoteLite = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const sqliteCatalog: Catalog = {
  async version(s) {
    const [row] = await ask(s, "SELECT sqlite_version() AS v");
    return `SQLite ${row?.v ?? ""}`;
  },
  async databases(s) {
    const [size] = await ask(s, "SELECT page_count * page_size AS bytes, (SELECT encoding FROM pragma_encoding) AS encoding FROM pragma_page_count, pragma_page_size");
    return [{ name: "main", owner: null, bytes: numberOf(size?.bytes), encoding: size?.encoding ?? null, connections: null }];
  },
  databaseNames: async () => ({ all: ["main"], first: "main" }),
  async objects(s) {
    const rows = await ask(
      s,
      `SELECT name, type AS kind FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
      UNION ALL SELECT name, 'trigger' FROM sqlite_schema WHERE type = 'trigger' ORDER BY name LIMIT 5001`,
    );
    // Only there after ANALYZE; counting each table would take long.
    const rowsOf = new Map<string, number>();
    if ((await ask(s, "SELECT 1 AS x FROM sqlite_schema WHERE name = 'sqlite_stat1'")).length > 0) for (const r of await ask(s, "SELECT tbl, max(CAST(stat AS INTEGER)) AS n FROM sqlite_stat1 GROUP BY tbl")) rowsOf.set(r.tbl!, Number(r.n));
    return { objects: rows.slice(0, 5_000).map((r) => ({ schema: null, name: r.name!, kind: KINDS[r.kind!]!, rows: rowsOf.get(r.name!) ?? null, bytes: null })), cut: rows.length > 5_000 };
  },
  async names(s) {
    const rows = await ask(s, `SELECT t.name AS name, t.type AS kind, c.name AS col, c.type AS type FROM pragma_table_list t LEFT JOIN pragma_table_xinfo(t.name) c ON c.hidden <> 1 WHERE t.schema = 'main' AND t.type IN ('table', 'virtual', 'view') AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY t.name, c.cid LIMIT 40001`);
    return { schemas: [], tables: tablesOf(rows.slice(0, 40_000), KINDS), functions: [], cut: rows.length > 40_000 };
  },
  async table(s, _schema, name) {
    const [about] = await ask(s, "SELECT type AS kind, sql FROM sqlite_schema WHERE name = ? AND type IN ('table', 'view')", [name]);
    if (!about) throw gone(name);
    const columns = await ask(s, "SELECT * FROM pragma_table_xinfo(?) WHERE hidden <> 1 ORDER BY cid", [name]);
    const points = await ask(s, 'SELECT id, seq, "table" AS tbl, "from" AS col, "to" AS target, on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq', [name]);
    const indexes = await ask(s, "SELECT l.name AS name, l.\"unique\" AS uniq, l.origin AS origin, (SELECT sql FROM sqlite_schema WHERE name = l.name) AS sql, (SELECT json_group_array(name) FROM (SELECT name FROM pragma_index_info(l.name) ORDER BY seqno)) AS columns FROM pragma_index_list(?) l ORDER BY l.seq DESC", [name]);
    const triggers = await ask(s, "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name", [name]);
    const keys = columns.filter((c) => c.pk !== "0").sort((a, b) => Number(a.pk) - Number(b.pk)).map((c) => c.name!);
    const groups = grouped(points, (p) => p.id!);
    const targets = new Map<string, string>();
    // Without a name it points to the key of the other table.
    for (const p of points) if (p.target === null) targets.set(`${p.tbl}.${p.seq}`, (await ask(s, "SELECT name FROM pragma_table_info(?) WHERE CAST(pk AS TEXT) = ?", [p.tbl!, String(Number(p.seq) + 1)]))[0]?.name ?? "rowid");
    const target = (p: (typeof points)[number]) => p.target ?? targets.get(`${p.tbl}.${p.seq}`)!;
    return {
      schema: null,
      name,
      kind: about.kind === "view" ? "view" : "table",
      columns: columns.map((c) => {
        const to = points.find((p) => p.col === c.name);
        // A single INTEGER key is the row number: never empty, whatever the table says.
        return { name: c.name!, type: c.type ?? "", nullable: c.notnull !== "1" && c.pk === "0", default: c.dflt_value ?? null, key: c.pk !== "0", generated: c.hidden === "2" || c.hidden === "3", comment: null, to: to ? { schema: null, table: to.tbl!, column: target(to) } : null };
      }),
      indexes: indexes.map((i) => ({ name: i.name!, columns: (JSON.parse(i.columns!) as (string | null)[]).map((c) => c ?? "(expression)"), unique: isYes(i.uniq), primary: i.origin === "pk", text: i.sql ?? (i.origin === "pk" ? "made with the primary key" : "made with a unique rule") })),
      rules: [
        ...(keys.length > 0 ? [{ name: "primary key", kind: "primary" as const, text: `PRIMARY KEY (${keys.map(quoteLite).join(", ")})` }] : []),
        ...[...groups.values()].map((g) => ({
          name: g.map((p) => p.col).join(", "),
          kind: "foreign" as const,
          text: `FOREIGN KEY (${g.map((p) => quoteLite(p.col!)).join(", ")}) REFERENCES ${quoteLite(g[0]!.tbl!)} (${g.map((p) => quoteLite(target(p))).join(", ")})${g[0]!.on_delete === "NO ACTION" ? "" : ` ON DELETE ${g[0]!.on_delete}`}${g[0]!.on_update === "NO ACTION" ? "" : ` ON UPDATE ${g[0]!.on_update}`}`,
        })),
        ...indexes.filter((i) => i.origin === "u").map((i) => ({ name: i.name!, kind: "unique" as const, text: `UNIQUE (${(JSON.parse(i.columns!) as string[]).map(quoteLite).join(", ")})` })),
        ...checksOf(about.sql ?? "").map((text, i) => ({ name: `check ${i + 1}`, kind: "check" as const, text })),
      ],
      triggers: triggers.map((t) => ({ name: t.name!, text: t.sql! })),
      text: [about.sql, ...indexes.filter((i) => i.sql).map((i) => i.sql), ...triggers.map((t) => t.sql)].map((t) => `${t};`).join("\n\n"),
    };
  },
  async source(s, schema, name, kind) {
    if (kind !== "trigger") return (await sqliteCatalog.table(s, schema, name)).text;
    const [row] = await ask(s, "SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?", [name]);
    if (!row?.sql) throw gone(name);
    return `${row.sql};`;
  },
  logins: async () => {
    throw FILES_ONLY;
  },
  sessions: async () => [],
  async explain(s, sql) {
    const rows = await ask(s, `EXPLAIN QUERY PLAN ${sql}`);
    const depth = new Map<string, number>();
    return rows
      .map((r) => {
        const at = (depth.get(r.parent!) ?? -1) + 1;
        depth.set(r.id!, at);
        return `${"  ".repeat(at)}${r.detail}`;
      })
      .join("\n");
  },
  // Its own functions change nothing, and there are no others.
  doing: async () => [],
  async inside(s, names) {
    const rows = await ask(s, "SELECT name, sql FROM (SELECT * FROM sqlite_schema UNION ALL SELECT * FROM sqlite_temp_schema) WHERE type = 'view' AND lower(name) IN (SELECT lower(value) FROM json_each(?))", [JSON.stringify(names)]);
    return rows.map((r) => ({ name: r.name!, text: r.sql ?? "", outside: false }));
  },
};

/** SQLite keeps CHECK only in the text of the table. */
function checksOf(sql: string): string[] {
  const words = split(sql, { kind: "sqlite" })[0]?.words ?? [];
  const found: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    if (words[i]!.is !== "word" || words[i]!.text !== "check" || words[i + 1]?.text !== "(") continue;
    let depth = 0;
    let j = i + 1;
    for (; j < words.length; j += 1) {
      if (words[j]!.is === "sign" && words[j]!.text === "(") depth += 1;
      if (words[j]!.is === "sign" && words[j]!.text === ")" && --depth === 0) break;
    }
    found.push(sql.slice(words[i]!.at, words[j]?.end));
  }
  return found;
}
