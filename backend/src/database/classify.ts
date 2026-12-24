import type { DbCheck, DbKind } from "../../../shared/database.ts";
import { outsideIn, WHY } from "./outside.ts";
import type { Statement } from "./split.ts";
import type { Word } from "./words.ts";

export interface Verdict {
  does: DbCheck["does"];
  warning: string | null;
  /** Begins or ends a transaction. */
  turns: boolean;
  /** Functions it calls that aren't known to only give a value. The database is asked about them. */
  calls: string[];
  /** Uses something that works outside of the database. */
  outside: boolean;
}

/** Functions of the databases themselves that only give a value; the others are looked up. */
const PLAIN = new Set(
  `count sum avg min max coalesce nullif greatest least now current_date current_time current_timestamp localtime localtimestamp date time datetime timestamp year month day
  lower upper length char_length character_length octet_length trim ltrim rtrim btrim replace substring substr left right concat concat_ws lpad rpad repeat reverse split_part position strpos instr locate
  abs round floor ceil ceiling trunc mod power sqrt exp ln log sign random rand cast convert date_trunc date_part extract age to_char to_date to_timestamp to_number date_format date_add date_sub datediff timestampdiff str_to_date strftime julianday unixepoch from_unixtime unix_timestamp
  row_number rank dense_rank ntile lag lead first_value last_value nth_value string_agg array_agg group_concat json_agg jsonb_agg json_build_object jsonb_build_object json_object json_array json_extract json_group_array json_group_object
  unnest generate_series array_length cardinality any all some exists if ifnull iif isnull typeof md5 hex quote char ascii version format getdate sysdatetime sysutcdatetime getutcdate dateadd datename datepart eomonth len charindex patindex stuff stdev var
  row grouping filter over percentile_cont percentile_disc bool_and bool_or every gen_random_uuid uuid newid pg_typeof pg_size_pretty pg_total_relation_size pg_relation_size pg_table_size pg_database_size`.split(/\s+/),
);
/** Look like a function when `(` follows, and are none. */
const NO_CALL = new Set(
  `select from where and or not in values any all some exists as on using by union intersect except distinct when then else case with recursive materialized having limit offset top over filter within partition order group join lateral table explain
  between like ilike is null returning set into key primary unique references check default interval array row rows range varchar nvarchar char nchar character numeric decimal binary varbinary float double precision bit varying time timestamp datetime2 datetimeoffset int integer bigint smallint tinyint text index force use ignore values set
  insert update delete replace merge create alter drop table view foreign constraint add column engine only cube rollup sets grouping apply pivot unpivot for offset fetch xor div mod end`.split(/\s+/),
);

const isWord = (w: Word | undefined, ...texts: string[]) => w?.is === "word" && texts.includes(w.text);
const isSign = (w: Word | undefined, text: string) => w?.is === "sign" && w.text === text;
const has = (words: readonly Word[], ...texts: string[]) => words.some((w) => w.is === "word" && texts.includes(w.text));

const UNSURE = "It can't be told for sure whether this changes something.";

/** What a statement does, by its words alone. Whatever isn't surely known counts as a change. */
export function classify(statement: Pick<Statement, "words">, kind: DbKind): Verdict {
  const words = statement.words.filter((w) => !isSign(w, ";"));
  const calls = callsIn(words);
  const leaves = outsideIn(words, kind);
  const verdict = (does: Verdict["does"], warning: string | null = null, turns = false): Verdict => ({ does: leaves !== null && does === "reads" ? "unknown" : does, warning: leaves === null ? warning : `${warning === null || warning === UNSURE ? "" : `${warning} `}Uses ${leaves}. ${WHY}`, turns, calls, outside: leaves !== null });
  if (words.length === 0) return verdict("reads");
  if (words.some((w) => w.is === "hidden")) return verdict("unknown", "Part of this is written in a way that hides what it does.");
  if (kind === "sqlserver") return ofBatch(words, verdict);
  // Another statement behind this one, where none can be.
  const routine = isWord(words[0], "create");
  if (!routine && statement.words.slice(0, -1).some((w) => isSign(w, ";"))) return verdict("unknown", UNSURE);
  return ofOne(words, kind, verdict);
}

type Make = (does: Verdict["does"], warning?: string | null, turns?: boolean) => Verdict;

function ofOne(all: readonly Word[], kind: DbKind, make: Make): Verdict {
  let words = all;
  while (isSign(words[0], "(")) words = words.slice(1);
  const first = words[0]?.is === "word" ? words[0].text : "";
  const second = words[1];
  switch (first) {
    case "select":
    case "values":
    case "table":
    case "with": {
      if (first === "table" && kind === "sqlite") break;
      if (first === "with" && has(words, "insert", "update", "delete", "merge", "replace")) {
        // `replace(` and `FOR UPDATE` too; asking once more is no harm.
        const writes = words.some((w, i) => isWord(w, "insert", "delete", "merge") || (isWord(w, "update") && !isWord(words[i - 1], "for", "key")) || (isWord(w, "replace") && !isSign(words[i + 1], "(")));
        if (writes) return make("rows", everyRow(words, kind));
      }
      if (has(words, "into")) return kind === "postgres" ? make("structure", "Makes a new table from what it finds.") : make("unknown", kind === "mysql" ? "Writes what it finds into a file or a variable." : UNSURE);
      const locks = words.some((w, i) => isWord(w, "for") && isWord(words[i + 1], "update", "share", "no", "key") && kind !== "sqlite") || (kind === "mysql" && has(words, "lock"));
      if (locks) return make("unknown", "Holds the rows it finds, so that others have to wait.");
      return make("reads");
    }
    case "explain":
    case "describe":
    case "desc":
      return first === "explain" || kind === "mysql" ? ofPlan(words, kind, make) : make("unknown", UNSURE);
    case "show":
      return kind === "sqlite" ? make("unknown", UNSURE) : make("reads");
    case "use":
    case "help":
      return kind === "mysql" ? make("reads") : make("unknown", UNSURE);
    case "set":
    case "reset":
      return ofSetting(words, kind, make);
    case "pragma":
      return kind === "sqlite" ? ofPragma(words, make) : make("unknown", UNSURE);
    case "begin":
    case "start":
    case "commit":
    case "end":
    case "rollback":
    case "abort":
    case "savepoint":
    case "release":
      if (has(words, "prepared")) return make("unknown", UNSURE, true);
      if (first === "start" && !isWord(second, "transaction")) return make("unknown", "Starts copying between databases.");
      return make("reads", null, true);
    case "declare":
      if (kind === "postgres" && has(words, "cursor")) {
        const inner = words.slice(words.findIndex((w) => isWord(w, "for")) + 1);
        return inner.length < words.length ? ofOne(inner, kind, make) : make("unknown", UNSURE);
      }
      return make("unknown", UNSURE);
    case "fetch":
    case "move":
    case "close":
      return kind === "postgres" ? make("reads") : make("unknown", UNSURE);
    case "insert":
    case "replace":
    case "update":
    case "delete":
    case "merge":
      return make("rows", everyRow(words, kind));
    case "truncate":
      return make("rows", `Removes every row of ${nameAfter(words, isWord(second, "table") ? 2 : 1)}. It can't be undone.`);
    case "copy":
      if (has(words, "program")) return make("unknown", "Starts a program on the computer of the database.");
      return isCopyIn(words) ? make("rows") : make("unknown", "Writes a file on the computer of the database.");
    case "drop":
      return make("structure", dropped(words));
    case "alter": {
      const at = words.findIndex((w) => isWord(w, "drop"));
      const loses = at > 0 && isWord(second, "table") && !isWord(words[at + 1], "constraint", "default", "not", "index", "key", "foreign", "primary", "check", "expression", "identity");
      return make("structure", loses ? `Removes the column ${nameAfter(words, isWord(words[at + 1], "column") ? at + 2 : at + 1)} and all that stands in it.` : null);
    }
    case "create":
    case "comment":
    case "grant":
    case "revoke":
    case "rename":
    case "reindex":
    case "refresh":
    case "cluster":
    case "security":
      return make("structure");
    case "call":
      return make("unknown", "Runs a procedure; what it changes can't be seen here.");
    case "do":
      return make("unknown", "Runs a small program in the database; what it changes can't be seen here.");
    case "execute":
      return make("unknown", "Runs a statement that was prepared before; it can't be seen here.");
    case "attach":
      return make("unknown", "Opens another file next to this one, and makes it when it isn't there.");
    case "vacuum":
      return make("unknown", has(words, "into") ? "Writes a copy of the database into a file." : "Rebuilds the files of the database. That can take long and keep others waiting.");
    case "kill":
      return make("unknown", "Ends the session of somebody.");
  }
  return make("unknown", UNSURE);
}

/** EXPLAIN runs nothing, unless it is told to measure. */
function ofPlan(words: readonly Word[], kind: DbKind, make: Make): Verdict {
  const measures = has(words, "analyze", "analyse");
  if (!measures || kind === "sqlite") return make("reads");
  const starts = ["select", "values", "table", "with", "insert", "update", "delete", "replace", "merge", "execute", "create", "declare", "refresh"];
  const at = words.findIndex((w, i) => i > 0 && isWord(w, ...starts));
  if (at === -1) return make("unknown", UNSURE);
  const inner = ofOne(words.slice(at), kind, make);
  return inner.does === "reads" ? inner : make(inner.does, `Really runs it, to measure.${inner.warning === null ? "" : ` ${inner.warning}`}`);
}

const HARMLESS = new Set(["search_path", "statement_timeout", "lock_timeout", "timezone", "datestyle", "intervalstyle", "work_mem", "enable_seqscan", "enable_indexscan", "enable_hashjoin", "enable_nestloop", "enable_mergejoin", "extra_float_digits", "application_name", "client_min_messages", "jit"]);

function ofSetting(words: readonly Word[], kind: DbKind, make: Make): Verdict {
  if (kind === "postgres") {
    let at = 1;
    if (isWord(words[at], "session", "local")) at += 1;
    const name = words[at]?.text ?? "";
    return HARMLESS.has(name) || (name === "time" && isWord(words[at + 1], "zone")) ? make("reads") : make("unknown", "Changes a setting of this session.");
  }
  if (kind === "mysql" && isWord(words[0], "set")) {
    if (isWord(words[1], "names")) return make("reads");
    // Only variables of the user's own: `@a = 1, @b := 2`.
    let depth = 0;
    const own = words.every((w, i) => {
      if (isSign(w, "(")) depth += 1;
      if (isSign(w, ")")) depth -= 1;
      if (i !== 1 && !(depth === 0 && isSign(words[i - 1], ","))) return true;
      return w.is === "param" && /^@[^@]/.test(w.text);
    });
    if (own && words.length > 1) return make("reads");
  }
  return make("unknown", "Changes a setting of the database.");
}

const PRAGMAS_ASKING = new Set(["table_info", "table_xinfo", "index_list", "index_info", "index_xinfo", "foreign_key_list", "foreign_key_check", "integrity_check", "quick_check"]);
const PRAGMAS_PLAIN = new Set([...PRAGMAS_ASKING, "table_list", "database_list", "compile_options", "function_list", "collation_list", "module_list", "pragma_list", "user_version", "schema_version", "application_id", "encoding", "journal_mode", "synchronous", "page_count", "page_size", "freelist_count", "cache_size", "foreign_keys", "auto_vacuum", "data_version", "busy_timeout", "query_only", "max_page_count", "temp_store", "mmap_size"]);

function ofPragma(words: readonly Word[], make: Make): Verdict {
  const at = isSign(words[2], ".") ? 3 : 1;
  const name = words[at]?.is === "word" ? words[at].text : "";
  const gets = words.length > at + 1;
  const reads = gets ? PRAGMAS_ASKING.has(name) && isSign(words[at + 1], "(") : PRAGMAS_PLAIN.has(name);
  return reads ? make("reads") : make("unknown", "Changes a setting of the database file.");
}

/** What begins something other than reading in T-SQL. A batch needs no `;` between statements, so each word counts. */
const T_ROWS = new Set(["insert", "update", "delete", "merge", "truncate", "bulk", "writetext", "updatetext"]);
const T_STRUCTURE = new Set(["create", "alter", "drop", "grant", "revoke", "deny", "enable", "disable"]);
const T_UNKNOWN = new Set(["exec", "execute", "into", "backup", "restore", "dbcc", "kill", "shutdown", "reconfigure", "openrowset", "openquery", "opendatasource", "receive", "send", "get", "move", "add", "revert", "next", "checkpoint", "setuser", "deallocate", "open", "waitfor", "goto", "dump", "load", "readtext", "holdlock", "xlock", "updlock", "tablockx", "conversation", "signature", "waitfor"]);
const T_TURNS = new Set(["commit", "rollback", "save", "tran", "transaction"]);
const T_STARTS = new Set(["select", "with", "declare", "print", "use", "set", "if", "begin", "commit", "rollback", "save", "while"]);
const T_SETTINGS = new Set(["nocount", "rowcount", "statistics", "showplan_text", "showplan_all", "showplan_xml", "datefirst", "dateformat", "language", "lock_timeout", "arithabort", "ansi_nulls", "quoted_identifier", "ansi_warnings", "textsize", "xact_abort"]);

function ofBatch(all: readonly Word[], make: Make): Verdict {
  let words = all;
  while (isSign(words[0], "(")) words = words.slice(1);
  const turns = has(words, ...T_TURNS);
  const change = words.findIndex((w) => w.is === "word" && (T_ROWS.has(w.text) || T_STRUCTURE.has(w.text)));
  const strange = words.find((w) => w.is === "word" && (T_UNKNOWN.has(w.text) || /^(xp|sp)_/.test(w.text))) ?? words.find((w) => w.is === "name" && /^(xp|sp)_/i.test(w.text));
  if (change !== -1 && !(strange && !isWord(strange, "into", "add", "open", "next", "get", "move"))) {
    const word = words[change]!.text;
    const from = words.slice(change);
    if (T_STRUCTURE.has(word)) return make("structure", word === "drop" ? dropped(from) : ofOne(from, "sqlserver", make).warning, turns);
    return make("rows", word === "truncate" ? `Removes every row of ${nameAfter(from, 2)}.` : everyRow(words, "sqlserver"), turns);
  }
  if (strange) return make("unknown", isWord(strange, "into") ? "Makes a new table from what it finds." : isWord(strange, "exec", "execute") || /^(xp|sp)_/i.test(strange.text) ? "Runs a procedure; what it changes can't be seen here." : UNSURE, turns);
  if (words[0]?.is !== "word" || !T_STARTS.has(words[0].text)) return make("unknown", UNSURE, turns);
  const settings = words.every((w, i) => !isWord(w, "set") || words[i + 1]?.is === "param" || (words[i + 1]?.is === "word" && T_SETTINGS.has(words[i + 1]!.text)));
  return settings ? make("reads", null, turns) : make("unknown", "Changes a setting of this session.", turns);
}

/** A change without WHERE, also inside of a WITH. */
function everyRow(words: readonly Word[], kind: DbKind): string | null {
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]!;
    const isUpdate = isWord(w, "update") && !isWord(words[i - 1], "for", "key", "on", "do", "then") && !isWord(words[i + 1], "set");
    const isDelete = isWord(w, "delete") && !isWord(words[i - 1], "on", "then");
    if (!isUpdate && !isDelete) continue;
    let depth = 0;
    let where = -1;
    for (let j = i + 1; j < words.length && depth >= 0; j += 1) {
      if (isSign(words[j], "(")) depth += 1;
      else if (isSign(words[j], ")")) depth -= 1;
      else if (depth === 0 && isWord(words[j], "where") && where === -1) where = j;
      else if (depth === 0 && kind === "mysql" && isWord(words[j], "limit") && where === -1) where = 0;
    }
    if (where === -1 || isAlways(words.slice(where + 1), where)) {
      let at = i + 1;
      while (isWord(words[at], "from", "only", "low_priority", "ignore", "quick", "or", "rollback", "abort", "replace", "fail")) at += 1;
      const why = where === -1 ? "there is no WHERE" : "its WHERE is true for all";
      return `${isUpdate ? "Changes" : "Removes"} every row of ${nameAfter(words, at)}: ${why}.`;
    }
  }
  return null;
}

/** `WHERE true`, `WHERE 1 = 1` */
function isAlways(after: readonly Word[], where: number): boolean {
  if (where === 0) return false;
  const ends = (w: Word | undefined) => w === undefined || isSign(w, ")") || isWord(w, "returning");
  if (isWord(after[0], "true") || after[0]?.text === "1") if (ends(after[1])) return true;
  return after[0]?.is === "number" && isSign(after[1], "=") && after[2]?.text === after[0].text && ends(after[3]);
}

const THINGS: Record<string, string> = { table: "the table", view: "the view", database: "the database", schema: "the schema", index: "the index", role: "the login", user: "the login", login: "the login", column: "the column", function: "the function", procedure: "the procedure", trigger: "the trigger", sequence: "the sequence", type: "the type" };

function dropped(words: readonly Word[]): string {
  let at = 1;
  while (isWord(words[at], "materialized", "foreign", "temporary", "temp", "unique")) at += 1;
  const what = words[at]?.text ?? "";
  let name = at + 1;
  while (isWord(words[name], "if", "exists", "concurrently")) name += 1;
  const inIt = what === "table" || what === "database" || (what === "schema" && has(words, "cascade")) ? " and everything in it" : "";
  const users = has(words, "cascade") ? ", together with all that uses it" : "";
  return `Removes ${THINGS[what] ?? "this"} ${nameAfter(words, name)}${inIt}${users}. It can't be brought back.`;
}

function nameAfter(words: readonly Word[], at: number): string {
  let name = "";
  for (let i = at; i < words.length; i += 1) {
    const w = words[i]!;
    if (w.is !== "word" && w.is !== "name") break;
    name += w.text;
    if (!isSign(words[i + 1], ".")) break;
    name += ".";
    i += 1;
  }
  return name || "it";
}

/** COPY … FROM, and not COPY (SELECT … FROM …) TO. */
function isCopyIn(words: readonly Word[]): boolean {
  let depth = 0;
  for (const w of words) {
    if (isSign(w, "(")) depth += 1;
    else if (isSign(w, ")")) depth -= 1;
    else if (depth === 0 && isWord(w, "from")) return true;
    else if (depth === 0 && isWord(w, "to")) return false;
  }
  return false;
}

function callsIn(words: readonly Word[]): string[] {
  const calls = new Set<string>();
  words.forEach((w, i) => {
    if (!isSign(words[i + 1], "(")) return;
    // `x.count(` may be somebody's own.
    if (w.is === "name" || (w.is === "word" && !NO_CALL.has(w.text) && (!PLAIN.has(w.text) || isSign(words[i - 1], ".")))) calls.add(w.text);
  });
  return [...calls];
}
