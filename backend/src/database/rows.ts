import type { DbEdit, DbFilter, DbKind, DbTable } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import { fullName, isBytes, literal, param, quote } from "./names.ts";
import type { Reads } from "./words.ts";

const COUNT_TO = 100_000;
const no = (text: string) => new AppError("bad_request", text);
/** No `=` in Postgres for these. */
const NO_EQUAL = /^(?:json|xml|point|box|line|lseg|path|polygon|circle)$/i;

/** The columns that find exactly one row: the primary key, or something unique that is never empty. */
export function keyOf(table: DbTable): string[] {
  if (table.kind !== "table") return [];
  const primary = table.columns.filter((c) => c.key).map((c) => c.name);
  if (primary.length > 0) return primary;
  const sure = (name: string) => table.columns.some((c) => c.name === name && !c.nullable);
  return table.indexes.find((i) => i.unique && i.columns.length > 0 && i.columns.every(sure) && !/\bwhere\b/i.test(i.text))?.columns ?? [];
}

/** Puts values into a statement as parameters, and never as text. */
class Values {
  readonly list: (string | null)[] = [];
  private readonly kind: DbKind;
  private readonly table: DbTable;
  constructor(kind: DbKind, table: DbTable) {
    this.kind = kind;
    this.table = table;
  }
  column(name: string) {
    const column = this.table.columns.find((c) => c.name === name);
    if (!column) throw no(`There is no column “${name.slice(0, 100)}” in this table any more. Load the table again.`);
    return column;
  }
  add(type: string, value: string | null): string {
    const p = param(this.kind, this.list.length + 1, type, value);
    this.list.push(p.value);
    return p.sql;
  }
  equal(name: string, value: string | null): string {
    const { type } = this.column(name);
    const q = quote(this.kind, name);
    if (value === null) return `${q} IS NULL`;
    // A column without a type keeps a number as a number, and that is never equal to a text.
    if (this.kind === "sqlite" && (type === "" || (isBytes(type) && !value.startsWith("0x")))) return `CAST(${q} AS TEXT) = ${this.add("", value)}`;
    if (this.kind === "postgres" && NO_EQUAL.test(type)) return `${q}::text = ${this.add("", value)}`;
    return `${q} = ${this.add(type, value)}`;
  }
}

export interface Look {
  filters: readonly DbFilter[];
  sort: readonly { column: string; down: boolean }[];
  from: number;
  limit: number;
}

export function pageOf(kind: DbKind, table: DbTable, look: Look): { sql: string; count: string; params: (string | null)[]; key: string[] } {
  const values = new Values(kind, table);
  const q = (name: string) => quote(kind, name);
  const key = keyOf(table);
  const where = whereOf(kind, values, look.filters);
  const at = fullName(kind, kind === "mysql" || kind === "sqlite" ? null : table.schema, table.name);
  const sorted = look.sort.map((s) => (values.column(s.column), `${q(s.column)}${s.down ? " DESC" : ""}`));
  // The key at the end, or rows with the same value could change places between two pages.
  const order = [...sorted, ...key.filter((k) => !look.sort.some((s) => s.column === k)).map(q)];
  const from = Math.max(0, Math.floor(look.from));
  const limit = Math.max(1, Math.floor(look.limit)) + 1;
  const end = kind === "sqlserver" ? ` ORDER BY ${order.join(", ") || "(SELECT NULL)"} OFFSET ${from} ROWS FETCH NEXT ${limit} ROWS ONLY` : `${order.length === 0 ? "" : ` ORDER BY ${order.join(", ")}`} LIMIT ${limit} OFFSET ${from}`;
  const inner = kind === "sqlserver" ? `SELECT TOP ${COUNT_TO + 1} 1 AS x FROM ${at}${where}` : `SELECT 1 AS x FROM ${at}${where} LIMIT ${COUNT_TO + 1}`;
  return { sql: `SELECT * FROM ${at}${where}${end}`, count: `SELECT COUNT(*) AS n FROM (${inner}) c`, params: values.list, key };
}
/** Counting stops there: an exact number of millions of rows costs the database more than it tells. */
export const isCounted = (n: number) => n <= COUNT_TO;

function whereOf(kind: DbKind, values: Values, filters: readonly DbFilter[]): string {
  const parts = filters.map((f) => {
    const { type } = values.column(f.column);
    const q = quote(kind, f.column);
    const text = kind === "postgres" ? `${q}::text` : kind === "sqlserver" ? `CAST(${q} AS nvarchar(max))` : kind === "mysql" ? `CAST(${q} AS CHAR)` : `CAST(${q} AS TEXT)`;
    const like = (before: string) => `${text} ${kind === "postgres" ? "ILIKE" : "LIKE"} ${values.add("", `${before}${f.value.replace(/[|%_[]/g, "|$&")}%`)} ESCAPE '|'`;
    switch (f.is) {
      case "null":
        return `${q} IS NULL`;
      case "not null":
        return `${q} IS NOT NULL`;
      case "contains":
        return like("%");
      case "starts":
        return like("");
      case "=":
        return values.equal(f.column, f.value);
      case "!=":
        // Rows without a value are different too.
        return `(${values.equal(f.column, f.value).replace(" = ", " <> ")} OR ${q} IS NULL)`;
      case "<":
      case ">":
      case "<=":
      case ">=":
        return `${q} ${f.is} ${values.add(type, f.value)}`;
      default:
        throw no("The page sent something the server could not read. Reload the page and try again.");
    }
  });
  return parts.length === 0 ? "" : ` WHERE ${parts.join(" AND ")}`;
}

export function cellQuery(kind: DbKind, table: DbTable, key: Record<string, string | null>, column: string): { sql: string; params: (string | null)[] } {
  const values = new Values(kind, table);
  values.column(column);
  const at = fullName(kind, kind === "mysql" || kind === "sqlite" ? null : table.schema, table.name);
  return { sql: `SELECT ${quote(kind, column)} FROM ${at}${rowOf(values, table, key)}`, params: values.list };
}
function rowOf(values: Values, table: DbTable, key: Record<string, string | null>): string {
  const names = keyOf(table);
  if (names.length === 0) throw no("This table has no key, so one row can't be told from another. Give it a primary key first, or change it with a statement of your own.");
  if (names.some((n) => !(n in key)) || Object.keys(key).length !== names.length) throw no("The key of this table is another one now. Load the table again.");
  return ` WHERE ${names.map((n) => values.equal(n, key[n]!)).join(" AND ")}`;
}

export interface EditStep {
  sql: string;
  params: (string | null)[];
  /** The same with its values in it, to read. */
  shown: string;
  one: boolean;
  /** Reads the row as it is now and holds it, to compare it with what the user saw. Null = nothing to compare. */
  look: { sql: string; params: (string | null)[]; was: { name: string; value: string | null }[] } | null;
  /** Columns whose old value wasn't given, so that nobody would notice a change of them. */
  blind: string[];
}

/** One statement for each change made in the grid. */
export function editsOf(reads: Reads, table: DbTable, edits: readonly DbEdit[]): EditStep[] {
  const { kind } = reads;
  if (table.kind !== "table") throw no("Only the rows of a table can be changed here, not those of a view.");
  if (edits.length === 0) throw no("Nothing is different. Change something first.");
  if (edits.length > 1_000) throw no("These are more than 1,000 changes. Save them in parts.");
  const at = fullName(kind, kind === "mysql" || kind === "sqlite" ? null : table.schema, table.name);
  return edits.map((edit) => {
    const values = new Values(kind, table);
    let sql: string;
    if (edit.do === "insert") {
      const set = Object.entries(edit.set);
      for (const [name] of set) if (values.column(name).generated) throw no(`“${name}” is filled in by the database. Leave it empty.`);
      if (set.length === 0) sql = kind === "mysql" ? `INSERT INTO ${at} () VALUES ()` : `INSERT INTO ${at} DEFAULT VALUES`;
      else sql = `INSERT INTO ${at} (${set.map(([n]) => quote(kind, n)).join(", ")}) VALUES (${set.map(([n, v]) => values.add(values.column(n).type, v)).join(", ")})`;
    } else if (edit.do === "update") {
      const set = Object.entries(edit.set);
      if (set.length === 0) throw no("Nothing is different. Change something first.");
      const to = set.map(([n, v]) => `${quote(kind, n)} = ${values.add(values.column(n).type, v)}`).join(", ");
      sql = `UPDATE ${at} SET ${to}${rowOf(values, table, edit.key)}`;
    } else if (edit.do === "delete") sql = `DELETE FROM ${at}${rowOf(values, table, edit.key)}`;
    else throw no("The page sent something the server could not read. Reload the page and try again.");
    const was = edit.do === "insert" ? [] : Object.entries(edit.was ?? {}).map(([name, value]) => (values.column(name), { name, value }));
    const touched = edit.do === "insert" ? [] : edit.do === "update" ? Object.keys(edit.set) : table.columns.map((c) => c.name);
    const known = new Set([...was.map((w) => w.name), ...(edit.do === "insert" ? [] : Object.keys(edit.key))]);
    return { sql, params: values.list, shown: filled(sql, values.list, reads), one: edit.do !== "insert", look: edit.do === "insert" || was.length === 0 ? null : lookAt(kind, table, at, edit.key, was), blind: touched.filter((name) => !known.has(name)) };
  });
}

/** The database writes the values as it did for the page, so any type can be compared, as text. */
function lookAt(kind: DbKind, table: DbTable, at: string, key: Record<string, string | null>, was: { name: string; value: string | null }[]): EditStep["look"] {
  const values = new Values(kind, table);
  const where = rowOf(values, table, key);
  const held = kind === "postgres" || kind === "mysql" ? " FOR UPDATE" : "";
  return { sql: `SELECT ${was.map((w) => quote(kind, w.name)).join(", ")} FROM ${at}${kind === "sqlserver" ? " WITH (UPDLOCK, HOLDLOCK)" : ""}${where}${held}`, params: values.list, was };
}

/** Only for reading: what runs has the values apart. */
function filled(sql: string, params: readonly (string | null)[], reads: Reads): string {
  let n = 0;
  const { kind } = reads;
  // Our own statement: a mark never stands inside a name but where the user's names have one, and those are in quotes.
  const parts = sql.split(/("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[(?:[^\]]|\]\])*\])/);
  return parts
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(kind === "postgres" ? /\$\d+/g : kind === "sqlserver" ? /@p\d+/g : /\?/g, () => {
            const value = params[n]!;
            n += 1;
            return literal(reads, value !== null && value.length > 300 ? `${value.slice(0, 300)}… (${value.length} letters)` : value);
          }),
    )
    .join("");
}
