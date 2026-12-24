import type { DbKind } from "../../../shared/database.ts";
import type { Catalog, Session } from "./driver.ts";
import type { Word } from "./words.ts";

// Functions that work outside of the database they are called in: in files, in another database, in a program. A
// transaction that may only read doesn't hold them, so they are known by name.

const NAMES: Record<DbKind, string> = {
  postgres: String.raw`dblink(?:_\w+)?|(?:be_)?lo_(?:import\w*|export|creat|create|from_bytea|put|truncate\w*|unlink)|lowrite|pg_read_(?:binary_)?file\w*|pg_ls_\w+|pg_stat_file\w*|pg_file_(?:write|rename|unlink|sync|read)\w*|pg_logdir_ls\w*|http(?:_(?:get|post|put|patch|delete|head|request|collect_response)\w*)?|query_export_to_s3|table_import_from_s3|query_to_xml\w*|cursor_to_xml\w*`,
  mysql: String.raw`load_file|sys_(?:exec|eval|get|set)`,
  sqlite: String.raw`load_extension|readfile|writefile|edit|fts3_tokenizer`,
  sqlserver: String.raw`xp_\w+|sp_oa\w+|openrowset|openquery|opendatasource|fn_xe_file_target_read_file|fn_trace_gettable|fn_get_audit_file`,
};
const WHOLE = Object.fromEntries(Object.entries(NAMES).map(([kind, names]) => [kind, new RegExp(`^(?:${names})$`, "i")])) as Record<DbKind, RegExp>;
/** In the text of a view or function, also inside of its quotes: a statement put together there is run too. */
const WITHIN = Object.fromEntries(Object.entries(NAMES).map(([kind, names]) => [kind, new RegExp(String.raw`(?<![\w$])(${names})(?![\w$])${kind === "sqlserver" ? "" : String.raw`["\x60]?\s*\(`}`, "i")])) as Record<DbKind, RegExp>;

export const WHY = "It works outside of this database, where “only read” doesn't hold.";

/** The first such function a statement names, wherever it stands. */
export function outsideIn(words: readonly Word[], kind: DbKind): string | null {
  const found = words.find((w, i) => (w.is === "word" || w.is === "name") && WHOLE[kind].test(w.text) && (kind === "sqlserver" || (words[i + 1]?.is === "sign" && words[i + 1]!.text === "(")));
  return found?.text ?? null;
}

/** What a name in a statement stands for. `outside` = that it leaves the database shows already without its text. */
export interface Inside {
  name: string;
  text: string;
  outside: boolean;
}
const AT_ONCE = 500;
/** A view on a view on a view … */
const MAX_DEPTH = 6;

/** Looks through the views and functions of the user that a statement names. Gives what is wrong with it, or null. `also` = more that must not stand there. */
export async function outsideBehind(catalog: Catalog, s: Session, words: readonly Word[], also: (text: string) => string | null = () => null): Promise<string | null> {
  const { kind } = s.reads;
  const seen = new Set<string>();
  // Not only what has a `(`: in Postgres `row.name` calls a function too. A new name after AS stands for nothing.
  let names = words.filter((w, i) => (w.is === "word" || w.is === "name") && !(words[i - 1]?.is === "word" && words[i - 1]!.text === "as")).map((w) => w.text);
  for (let depth = 0; ; depth += 1) {
    const fresh = [...new Set(names)].filter((n) => n.length <= 200 && !seen.has(n));
    if (fresh.length === 0) return null;
    for (const n of fresh) seen.add(n);
    const found: Inside[] = [];
    for (let i = 0; i < fresh.length; i += AT_ONCE) found.push(...(await catalog.inside(s, fresh.slice(i, i + AT_ONCE))));
    if (found.length > 0 && depth === MAX_DEPTH) return `Uses ${found[0]!.name}, and what stands behind it is nested too deep to look at.`;
    for (const { name, text, outside } of found) {
      const what = WITHIN[kind].exec(text)?.[1];
      if (what) return `Uses ${name}, and that uses ${what}. ${WHY}`;
      const more = also(text);
      if (more) return `Uses ${name}, and that uses ${more}. ${ABOUT_SERVER}`;
      if (outside) return `Uses ${name}. ${WHY}`;
    }
    // More words than names, which costs nothing: only what is a view or a function comes back.
    names = found.flatMap(({ text }) => [...text.matchAll(/"((?:[^"]|"")+)"|`((?:[^`]|``)+)`|\[([^\]]+)\]|([\p{L}_][\p{L}\p{N}_$]*)/gu)].flatMap((m) => (m[4] !== undefined ? [m[4], m[4].toLowerCase()] : [(m[1] ?? m[2] ?? m[3]!).replaceAll('""', '"').replaceAll("``", "`")])));
  }
}

export const ABOUT_SERVER = "That tells about the server and who signs in, not about the tables.";
// Names that give away where the database is, who signs in and with what. Claude never gets to read them.
const SERVER: Record<DbKind, RegExp> = {
  postgres: /^(?:_?pg_(?!(?:typeof|size_pretty|total_relation_size|relation_size|table_size|indexes_size|database_size|class|namespace|indexes|stat_user_tables|catalog)$)\w*|inet_(?:server|client)_(?:addr|port)|current_setting|current_user|session_user|system_user|current_role|foreign_server\w*|user_mapping\w*)$/i,
  mysql: /^(?:performance_schema|processlist|current_user|session_user|system_user|innodb_\w+|(?:user|schema|table|column)_privileges|(?:global|session)_variables)$/i,
  sqlite: /^pragma_\w+$/i,
  sqlserver: /^(?:sys|sys\w+)$/i,
};
/** The first of them a statement names. */
export function serverIn(words: readonly Word[], kind: DbKind): string | null {
  const found = words.find((w, i) => {
    if (w.is === "param") return w.text.startsWith("@@");
    if (w.is !== "word" && w.is !== "name") return false;
    const next = words[i + 1]?.is === "sign" ? words[i + 1]!.text : "";
    if (SERVER[kind].test(w.text)) return true;
    if (kind === "postgres") return w.is === "word" && w.text === "user" && words[i - 1]?.text !== ".";
    return kind === "mysql" && ((/^(?:mysql|sys)$/i.test(w.text) && next === ".") || (/^user$/i.test(w.text) && next === "("));
  });
  return found?.text ?? null;
}
/** The same in the text of a view or function, also inside of its quotes. */
export function serverWithin(text: string, kind: DbKind): string | null {
  if (kind === "mysql") {
    const found = /@@\w+|\b(?:mysql|sys)`?\s*\.|\buser\s*\(/i.exec(text)?.[0];
    if (found) return found;
  }
  return text.match(/[\p{L}_][\p{L}\p{N}_$]*/gu)?.find((w) => SERVER[kind].test(w)) ?? null;
}
