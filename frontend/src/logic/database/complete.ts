import type { DbKind, DbNames, DbTable } from "../../../../shared/database.ts";
import { quoteName, statements, tableName, tokens, type Token } from "./sql.ts";

export interface Offer {
  label: string;
  insert: string;
  kind: "table" | "view" | "column" | "join" | "function" | "keyword" | "schema";
  /** Small, beside it. */
  detail: string;
  /** Lower comes first. */
  rank: number;
  /** What typing is compared with, when it is not the label. */
  find?: string;
  /** The cursor goes one back, between the brackets. */
  inside?: boolean;
}

/** A table that is used, under the name it has in the statement. */
export interface Used {
  alias: string;
  schema: string | null;
  /** Null = made in the statement itself. */
  name: string | null;
  columns: { name: string; type: string }[];
}

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
const isName = (t: Token | undefined): t is Token & { type: "word" | "quoted" } => t !== undefined && (t.type === "quoted" || (t.type === "word" && !STOPS.has(t.value)));
const nameOf = (t: Token) => (t.type === "quoted" ? t.value : t.text);

/** Words that can't be the other name of a table. */
const STOPS = new Set("SELECT FROM JOIN INNER LEFT RIGHT FULL CROSS OUTER NATURAL LATERAL ON USING WHERE GROUP ORDER HAVING LIMIT OFFSET FETCH UNION INTERSECT EXCEPT SET VALUES RETURNING INTO UPDATE DELETE INSERT AS AND OR NOT IN IS WITH WINDOW FOR WHEN THEN ELSE END CASE BY ASC DESC DISTINCT TOP DEFAULT EXISTS BETWEEN LIKE ILIKE NULL TABLE".split(" "));
const TABLE_AFTER = new Set(["FROM", "JOIN", "INTO", "UPDATE", "TABLE", "TRUNCATE", "DESCRIBE", "REFERENCES", "USING"]);
/** Between two tables in a FROM. */
const GOES_ON = new Set(["JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER", "NATURAL", "LATERAL", "ONLY"]);
const CLAUSES = new Set(["SELECT", "FROM", "JOIN", "ON", "WHERE", "GROUP", "ORDER", "HAVING", "SET", "VALUES", "INTO", "UPDATE", "LIMIT", "OFFSET", "RETURNING", "USING", "TABLE", "WITH", "UNION", "INTERSECT", "EXCEPT", "DELETE", "INSERT", "CREATE", "ALTER", "DROP", "TRUNCATE", "REFERENCES", "TOP", "BY"]);

/** "o.from" is a column; in "o. from orders" the name is still to be written. */
const afterDot = (all: Token[], i: number) => all[i - 1]?.text === "." && all[i - 1]!.to === all[i]!.from;

/** The place of the ")" for every "(". */
function pairs(all: Token[]): Map<number, number> {
  const out = new Map<number, number>();
  const open: number[] = [];
  all.forEach((t, i) => {
    if (t.text === "(") open.push(i);
    else if (t.text === ")" && open.length > 0) out.set(open.pop()!, i);
  });
  for (const i of open) out.set(i, all.length);
  return out;
}

/** What a SELECT gives back, by name. `from` and `to` are places in the list of tokens. */
function selected(all: Token[], from: number, to: number, names: DbNames, made: Used[], close: Map<number, number>): Used["columns"] {
  let i = from;
  while (i < to && all[i]!.value !== "SELECT") i = all[i]!.text === "(" ? close.get(i)! + 1 : i + 1;
  i++;
  if (all[i]?.value === "DISTINCT" || all[i]?.value === "ALL") i++;
  const inside = usedIn(all, from, to, names, made, close);
  const out: Used["columns"] = [];
  let part: Token[] = [];
  const end = () => {
    const last = part.at(-1);
    if (last?.text === "*") {
      const of = part.at(-3);
      for (const u of inside) if (of === undefined || same(u.alias, nameOf(of))) out.push(...u.columns);
    } else if (isName(last)) {
      const known = part.length === 1 || part.at(-2)?.text === "." ? inside.flatMap((u) => u.columns).find((c) => same(c.name, nameOf(last))) : undefined;
      out.push({ name: nameOf(last), type: known?.type ?? "" });
    }
    part = [];
  };
  for (; i < to; i++) {
    const t = all[i]!;
    if (t.text === "(") {
      part.push(t);
      i = close.get(i)!;
      if (i < to) part.push(all[i]!);
    } else if (t.text === ",") end();
    else if (t.type === "word" && (t.value === "FROM" || t.value === "UNION" || t.value === "WHERE")) break;
    else part.push(t);
  }
  end();
  return out;
}

/** The tables of one SELECT, UPDATE or DELETE, not those of the ones inside it. */
function usedIn(all: Token[], from: number, to: number, names: DbNames, made: Used[], close: Map<number, number>, not?: { from: number; to: number }): Used[] {
  const out: Used[] = [];
  let wants = false;
  for (let i = from; i < to; i++) {
    const t = all[i]!;
    if (t.type === "word" && TABLE_AFTER.has(t.value) && !afterDot(all, i)) {
      wants = true;
      continue;
    }
    if (t.type === "word" && GOES_ON.has(t.value)) continue;
    if (t.type === "word" && STOPS.has(t.value)) {
      wants = false;
      continue;
    }
    if (t.text === "(") {
      const end = close.get(i)!;
      const next = all[end + 1]?.value === "AS" ? end + 2 : end + 1;
      const alias = all[next];
      if (wants && isName(alias) && next < to) {
        out.push({ alias: nameOf(alias), schema: null, name: null, columns: selected(all, i + 1, end, names, made, close) });
        i = next;
        wants = false;
      } else i = end;
      continue;
    }
    if (t.text === ",") {
      // "FROM a, b": a comma goes on, unless ON or SET came between.
      wants = out.length > 0 && inFrom(all, from, i, close);
      continue;
    }
    if (!wants || !isName(t)) continue;
    const parts: Token[] = [t];
    while (all[i + 1]?.text === "." && isName(all[i + 2]) && i + 2 < to) parts.push(all[(i += 2)]!);
    // The name that is being written now is not one to take columns from.
    const last = parts.at(-1)!;
    wants = false;
    const writing = not !== undefined && last.from < not.to && last.to >= not.to;
    const next = all[i + 1]?.value === "AS" ? i + 2 : i + 1;
    const alias = next < to && isName(all[next]) ? nameOf(all[next]!) : null;
    if (alias !== null) i = next;
    if (writing && alias === null) continue;
    const name = nameOf(last);
    const schema = parts.length > 1 ? nameOf(parts.at(-2)!) : null;
    const cte = schema === null ? made.find((m) => same(m.alias, name)) : undefined;
    const table = cte ? undefined : findTable(names, schema, name);
    out.push({ alias: alias ?? name, schema: table?.schema ?? schema, name: cte ? null : (table?.name ?? name), columns: cte?.columns ?? table?.columns ?? [] });
  }
  return out;
}

const inFrom = (all: Token[], from: number, to: number, close: Map<number, number>) => {
  let last = "";
  for (let i = from; i < to; i++) {
    if (all[i]!.text === "(") i = close.get(i)!;
    else if (all[i]!.type === "word" && CLAUSES.has(all[i]!.value)) last = all[i]!.value;
  }
  return last === "FROM" || last === "JOIN";
};

export function findTable(names: DbNames, schema: string | null, name: string): DbNames["tables"][number] | undefined {
  const found = names.tables.filter((t) => same(t.name, name) && (schema === null || same(t.schema, schema)));
  return found.find((t) => t.schema === null || t.schema === "public" || t.schema === "dbo") ?? found[0];
}

export interface Place {
  /** What is being written, to be replaced. */
  from: number;
  to: number;
  wants: "table" | "column" | "keyword" | "join" | "start" | "nothing" | { of: string; schema: string | null };
  clause: string;
  used: Used[];
  /** Names made with WITH. */
  made: Used[];
  /** The one that was joined last and has no ON yet. */
  joined: Used | null;
  /** Keywords are written small when the others in the statement are. */
  small: boolean;
}

/** What can stand at the cursor, by what stands before it. */
export function placeAt(text: string, offset: number, kind: DbKind, names: DbNames): Place {
  const whole = tokens(text, kind);
  const nothing: Place = { from: offset, to: offset, wants: "nothing", clause: "", used: [], made: [], joined: null, small: false };
  const inside = whole.find((t) => t.from < offset && t.to >= offset);
  if (inside && (inside.type === "string" || inside.type === "number") && (inside.to > offset || inside.type === "number" || !/['"$]$/.test(inside.text) || inside.text.length === 1)) return nothing;
  if (inside?.type === "comment" && (inside.to > offset || !inside.text.endsWith("*/"))) return nothing;
  const now = statements(text, kind).find((s, i, all) => offset >= s.from && (offset <= s.to || (offset < (all[i + 1]?.from ?? Infinity) && !text.slice(s.to, offset).includes(";"))));
  const all = now ? whole.filter((t) => t.type !== "comment" && t.from >= now.from && t.to <= Math.max(now.to, offset)) : [];
  const writing = inside && (inside.type === "word" || inside.type === "quoted") ? inside : null;
  const range = writing ? { from: writing.from, to: Math.max(offset, writing.type === "quoted" ? writing.to : offset) } : { from: offset, to: offset };
  const words = all.filter((t) => t.type === "word" && t !== writing && STOPS.has(t.value));
  const small = words.length > 0 ? words.every((t) => t.text === t.text.toLowerCase()) : writing !== null && writing.text === writing.text.toLowerCase() && writing.text !== writing.text.toUpperCase();
  const before = all.filter((t) => t.to <= range.from);
  const place: Place = { ...nothing, ...range, wants: "start", small };
  if (before.length === 0) return place;

  const close = pairs(all);
  const at = before.length;
  // WITH a AS (…), b AS (…): each knows those before it.
  const made: Used[] = [];
  all.forEach((t, i) => {
    if (t.text !== "(" || all[i - 1]?.value !== "AS" || !isName(all[i - 2]) || !(all[i - 3]?.text === "," || all[i - 3]?.value === "WITH" || all[i - 3]?.value === "RECURSIVE")) return;
    if (i < at && close.get(i)! >= at) return; // the one the cursor is in
    made.push({ alias: nameOf(all[i - 2]!), schema: null, name: null, columns: selected(all, i + 1, close.get(i)!, names, made, close) });
  });
  place.made = made;

  // From the brackets the cursor is in outwards: each SELECT sees its own tables and those around it.
  const open = [...close].filter(([from, to]) => from < at && to >= at).map(([from, to]) => ({ from: from + 1, to })).reverse();
  const isQuery = (from: number) => ["SELECT", "WITH"].includes(all[from]?.value ?? "");
  const around = [...open.filter((o) => isQuery(o.from)), { from: 0, to: all.length }];
  const used = around.flatMap((o) => usedIn(all, o.from, o.to, names, made, close, writing ? range : undefined));
  place.used = used.filter((u, i) => used.findIndex((v) => same(v.alias, u.alias)) === i);

  const last: Token = before.at(-1)!;
  if (last.text === ".") {
    const of = before.at(-2);
    if (!of || (of.type !== "word" && of.type !== "quoted")) return nothing;
    return { ...place, wants: { of: nameOf(of), schema: before.at(-3)?.text === "." && before.at(-4) ? nameOf(before.at(-4)!) : null } };
  }

  // The part the cursor is in: the last such word on its own level.
  const own = around[0]!;
  let clause = "";
  let clauseAt = own.from;
  for (let i = own.from; i < at; i++) {
    if (all[i]!.text === "(" && close.get(i)! < at) i = close.get(i)!;
    else if (all[i]!.type === "word" && CLAUSES.has(all[i]!.value) && !afterDot(all, i)) {
      clause = all[i]!.value === "BY" ? (all[i - 1]?.value ?? "BY") : all[i]!.value;
      clauseAt = i;
    }
  }
  place.clause = clause;
  if (last.type === "word" && last.value === "AS") return { ...nothing, ...range };
  if (last.type === "word" && (TABLE_AFTER.has(last.value) || last.value === "ONLY") && !(last.value === "USING" && clause === "USING" && before.some((t) => t.value === "JOIN"))) return { ...place, wants: "table" };
  const sinceClause = before.slice(clauseAt + 1);
  if (clause === "FROM" && last.text === ",") return { ...place, wants: "table" };
  // INSERT INTO orders (…
  if (clause === "INTO" && open[0] && !isQuery(open[0].from)) return { ...place, wants: "column" };
  if (["FROM", "JOIN", "INTO", "UPDATE"].includes(clause)) {
    // Right behind a table its short name is written: "o" and Return must not become ORDER BY.
    const isShort = range.to - range.from === 1 && isName(last) && (TABLE_AFTER.has(before.at(-2)?.value ?? "") || [",", "."].includes(before.at(-2)?.text ?? ""));
    if (isShort && clause !== "INTO") return { ...place, wants: "nothing" };
    const joined = clause === "JOIN" && sinceClause.length > 0 ? (place.used.find((u) => same(u.alias, nameOf(last))) ?? null) : null;
    return { ...place, wants: "keyword", joined };
  }
  if (clause === "ON" && last.value === "ON") {
    const joins = before.slice(0, -1).at(-1);
    return { ...place, wants: "join", joined: joins ? (place.used.find((u) => same(u.alias, nameOf(joins))) ?? null) : null };
  }
  if (["LIMIT", "OFFSET", "CREATE", "ALTER", "DROP", "DELETE", "INSERT", "TABLE", "WITH", "UNION"].includes(clause)) return { ...place, wants: "keyword" };
  if (clause === "VALUES") return { ...place, wants: last.text === "(" || last.text === "," ? "column" : "keyword" };
  // After a whole expression comes a word, not another column.
  const ended = isName(last) || last.type === "string" || last.type === "number" || last.text === ")" || last.text === "*" || last.value === "NULL" || last.value === "END";
  return { ...place, wants: clause === "" ? "start" : ended && !["SELECT", "DISTINCT", "BY"].includes(last.value) && !(last.text === "*" && sinceClause.length > 1 && sinceClause.at(-2)?.text !== "." && sinceClause.at(-2)?.text !== ",") ? "keyword" : "column" };
}

const START = "SELECT,INSERT INTO,UPDATE,DELETE FROM,WITH,CREATE TABLE,CREATE INDEX,CREATE VIEW,ALTER TABLE,DROP TABLE,EXPLAIN,BEGIN,COMMIT,ROLLBACK,GRANT,REVOKE".split(",");
const AFTER: Record<string, string> = {
  SELECT: "FROM,AS",
  FROM: "WHERE,JOIN,LEFT JOIN,INNER JOIN,RIGHT JOIN,FULL JOIN,CROSS JOIN,GROUP BY,ORDER BY,LIMIT,AS,UNION ALL,UNION,HAVING",
  JOIN: "ON,USING,AS,LEFT JOIN,JOIN,WHERE",
  ON: "AND,OR,JOIN,LEFT JOIN,WHERE,GROUP BY,ORDER BY,LIMIT,IS NULL,IS NOT NULL",
  WHERE: "AND,OR,IN,NOT IN,LIKE,BETWEEN,IS NULL,IS NOT NULL,GROUP BY,ORDER BY,LIMIT,NOT,EXISTS,UNION ALL,RETURNING",
  GROUP: "HAVING,ORDER BY,LIMIT",
  ORDER: "ASC,DESC,LIMIT,NULLS LAST,NULLS FIRST,OFFSET",
  HAVING: "AND,OR,ORDER BY,LIMIT",
  UPDATE: "SET,AS",
  SET: "WHERE,FROM,RETURNING",
  INTO: "VALUES,SELECT,DEFAULT VALUES",
  VALUES: "RETURNING,ON CONFLICT",
  DELETE: "FROM",
  INSERT: "INTO",
  LIMIT: "OFFSET",
  CREATE: "TABLE,INDEX,UNIQUE INDEX,VIEW,MATERIALIZED VIEW,SCHEMA,FUNCTION,TRIGGER,OR REPLACE,IF NOT EXISTS",
  ALTER: "TABLE,ADD COLUMN,DROP COLUMN,RENAME TO,RENAME COLUMN,ADD CONSTRAINT,ALTER COLUMN,TYPE,SET NOT NULL,DROP NOT NULL,SET DEFAULT",
  DROP: "TABLE,INDEX,VIEW,SCHEMA,IF EXISTS,CASCADE",
  TABLE: "ADD COLUMN,DROP COLUMN,RENAME TO,RENAME COLUMN,ALTER COLUMN,ADD CONSTRAINT,IF EXISTS,IF NOT EXISTS",
  UNION: "SELECT,ALL",
  WITH: "AS,RECURSIVE,SELECT",
};
const IN_VALUE = "DISTINCT,CASE,WHEN,THEN,ELSE,END,NOT,NULL,TRUE,FALSE,EXISTS,AND,OR,IN,LIKE,BETWEEN,IS NULL,IS NOT NULL,INTERVAL,SELECT,DEFAULT".split(",");
const EVERYWHERE = "count,sum,avg,min,max,coalesce,nullif,cast,lower,upper,length,trim,replace,round,abs,row_number,rank,lag,lead";
const FUNCTIONS: Record<DbKind, string> = {
  postgres: `${EVERYWHERE},now,date_trunc,to_char,to_date,to_timestamp,age,extract,array_agg,string_agg,json_agg,jsonb_agg,jsonb_build_object,jsonb_array_elements,row_to_json,unnest,generate_series,concat,concat_ws,left,right,split_part,regexp_replace,substring,position,greatest,least,random,gen_random_uuid,pg_size_pretty,pg_total_relation_size,first_value,last_value,bool_or,bool_and`,
  mysql: `${EVERYWHERE},now,curdate,date_format,date_add,date_sub,datediff,timestampdiff,str_to_date,unix_timestamp,from_unixtime,year,month,day,concat,concat_ws,group_concat,ifnull,if,substring,substring_index,left,right,locate,json_extract,json_unquote,json_object,json_arrayagg,greatest,least,rand,uuid,last_insert_id,first_value,last_value`,
  sqlite: `${EVERYWHERE},date,time,datetime,julianday,strftime,ifnull,iif,substr,instr,printf,group_concat,total,random,hex,quote,typeof,changes,last_insert_rowid,json_extract,json_each,json_group_array,json_object,first_value,last_value`,
  sqlserver: `${EVERYWHERE.replace("length", "len")},getdate,sysdatetime,dateadd,datediff,datepart,datename,format,convert,try_convert,try_cast,isnull,iif,concat,concat_ws,string_agg,substring,charindex,patindex,left,right,stuff,newid,scope_identity,json_value,json_query,openjson,first_value,last_value`,
};

/** How two tables belong together: what the database says, else a column named after the other table. */
export function joinsOf(to: Used, others: readonly Used[], known: (schema: string | null, name: string) => DbTable | null, kind: DbKind): { text: string; sure: boolean }[] {
  const out: { text: string; sure: boolean }[] = [];
  const q = (n: string) => quoteName(n, kind);
  const links = (a: Used, b: Used) => {
    if (a.name === null || b.name === null) return;
    for (const c of known(a.schema, a.name)?.columns ?? []) if (c.to && same(c.to.table, b.name) && (c.to.schema === null || b.schema === null || same(c.to.schema, b.schema))) out.push({ text: `${q(a.alias)}.${q(c.name)} = ${q(b.alias)}.${q(c.to.column)}`, sure: true });
  };
  for (const other of others) {
    if (other === to) continue;
    links(to, other);
    links(other, to);
  }
  if (out.length > 0) return out;
  const named = (a: Used, b: Used) => {
    const id = b.columns.find((c) => same(c.name, "id"));
    const from = a.columns.find((c) => {
      const stem = /^(.+)_?id$/i.exec(c.name)?.[1]?.replace(/_$/, "").toLowerCase();
      const table = (b.name ?? b.alias).toLowerCase();
      return stem && (table === stem || table === `${stem}s` || table === `${stem}es` || table === stem.replace(/y$/, "ies"));
    });
    if (id && from) out.push({ text: `${q(a.alias)}.${q(from.name)} = ${q(b.alias)}.${q(id.name)}`, sure: false });
  };
  for (const other of others) {
    if (other === to) continue;
    named(to, other);
    named(other, to);
  }
  return out;
}

export function offers(place: Place, kind: DbKind, names: DbNames, known: (schema: string | null, name: string) => DbTable | null): Offer[] {
  const out: Offer[] = [];
  const { wants, used, clause } = place;
  const word = (w: string) => (place.small ? w.toLowerCase() : w);
  const keywords = (list: readonly string[], rank: number) => {
    for (const w of list) if (!(kind === "sqlserver" && w === "LIMIT") && !out.some((o) => o.find === w)) out.push({ label: word(w), insert: `${word(w)} `, kind: "keyword", detail: "", rank, find: w });
  };
  const tables = (rank: number, schema: string | null = null) => {
    // Those that belong to a table that is there already come first.
    const near = new Set(used.flatMap((u) => (u.name === null ? [] : (known(u.schema, u.name)?.columns ?? []).flatMap((c) => (c.to ? [c.to.table.toLowerCase()] : [])))));
    if (schema === null) for (const m of place.made) out.push({ label: m.alias, insert: quoteName(m.alias, kind), kind: "table", detail: "from WITH", rank });
    for (const t of names.tables) {
      if (schema !== null && !same(t.schema, schema)) continue;
      const usual = t.schema === null || t.schema === "public" || t.schema === "dbo";
      out.push({ label: t.name, insert: schema === null ? tableName(t.schema, t.name, kind) : quoteName(t.name, kind), kind: t.kind === "table" ? "table" : "view", detail: t.schema ?? "", rank: near.has(t.name.toLowerCase()) ? rank - 0.5 : usual || schema !== null ? rank : rank + 0.5 });
    }
    if (schema === null && names.schemas.length > 1) for (const s of names.schemas) out.push({ label: s, insert: `${quoteName(s, kind)}.`, kind: "schema", detail: "schema", rank: rank + 0.6 });
  };
  const columns = (list: readonly Used[], rank: number, prefix: boolean) => {
    for (const u of list)
      for (const c of u.columns) {
        // The same name in two tables needs to say which.
        const twice = prefix && list.some((o) => o !== u && o.columns.some((d) => same(d.name, c.name)));
        const name = quoteName(c.name, kind);
        out.push({ label: twice ? `${u.alias}.${c.name}` : c.name, insert: twice ? `${quoteName(u.alias, kind)}.${name}` : name, kind: "column", detail: [c.type, list.length > 1 && !twice ? u.alias : ""].filter(Boolean).join("  "), rank, find: c.name });
      }
  };
  const functions = (rank: number) => {
    for (const f of new Set([...FUNCTIONS[kind].split(","), ...names.functions])) out.push({ label: f, insert: `${f}()`, kind: "function", detail: "", rank, inside: true });
  };

  if (wants === "nothing") return out;
  if (typeof wants === "object") {
    const of = used.find((u) => same(u.alias, wants.of)) ?? used.find((u) => same(u.name, wants.of));
    if (of && of.columns.length > 0 && wants.schema === null) columns([of], 1, false);
    else {
      const table = findTable(names, wants.schema, wants.of);
      if (names.schemas.some((s) => same(s, wants.of)) || names.tables.some((t) => same(t.schema, wants.of))) tables(1, wants.of);
      else if (table) columns([{ alias: table.name, ...table }], 1, false);
    }
    return out;
  }
  if (wants === "start") keywords(START, 1);
  else if (wants === "table") tables(1);
  else if (wants === "keyword") {
    if (place.joined) for (const j of joinsOf(place.joined, used, known, kind)) out.push({ label: `${word("ON")} ${j.text}`, insert: `${word("ON")} ${j.text}`, kind: "join", detail: j.sure ? "" : "by its name", rank: 0, find: `ON ${j.text}` });
    keywords((AFTER[clause] ?? "").split(",").filter(Boolean), 1);
    if (clause !== "FROM" && clause !== "JOIN") keywords(IN_VALUE, 3);
  } else {
    if (wants === "join" && place.joined) for (const j of joinsOf(place.joined, used, known, kind)) out.push({ label: j.text, insert: j.text, kind: "join", detail: j.sure ? "" : "by its name", rank: 0 });
    const list = clause === "INTO" || clause === "SET" ? used.slice(0, 1) : used;
    columns(list, 1, clause !== "INTO" && clause !== "SET");
    if (clause === "INTO") return out;
    const all = list.flatMap((u) => u.columns.map((c) => (list.length > 1 ? `${quoteName(u.alias, kind)}.` : "") + quoteName(c.name, kind)));
    if (clause === "SELECT" && all.length > 0) out.push({ label: "every column by name", insert: all.join(", "), kind: "column", detail: String(all.length), rank: 2.5, find: "* every column" });
    if (list.length > 1 || clause === "ON") for (const u of list) out.push({ label: u.alias, insert: `${quoteName(u.alias, kind)}.`, kind: "table", detail: u.name && !same(u.name, u.alias) ? u.name : "", rank: 1.5 });
    functions(2);
    keywords(IN_VALUE, 3);
    keywords((AFTER[clause] ?? "").split(",").filter(Boolean), 4);
  }
  return out;
}
