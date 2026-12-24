import { isIP } from "node:net";
import type { DbFields, DbKind } from "../../../../shared/database.ts";
import { hostAndPort, portOf, readAddress } from "../kube/address.ts";
import { likeOf } from "../kube/variables.ts";
import type { EnvValue } from "./envFile.ts";

/** A database as a file tells of it. Holds the password: it stays where it is read. */
export interface Said {
  /** The variable it is from; of several, the first. */
  name: string;
  kind: DbKind;
  /** False = the file does not say the kind. */
  sure: boolean;
  /** Null = not said. */
  host: string | null;
  port: number | null;
  user: string | null;
  password: string | null;
  database: string | null;
  /** SQLite: as it is written. */
  file: string | null;
  encrypt: DbFields["encrypt"] | null;
  /** Something in it is set elsewhere. */
  part: boolean;
}

const MAX_FOUND = 100;
const ROLES = {
  HOSTNAME: "host", HOST: "host", SERVER: "host", ENDPOINT: "host", ADDRESS: "host", ADDR: "host",
  PORT: "port",
  USERNAME: "user", USER_NAME: "user", USER: "user", LOGIN: "user", UID: "user",
  PASSWORD: "password", PASSWD: "password", PASS: "password", PWD: "password", PW: "password",
  DBNAME: "database", DATABASE: "database", NAME: "database", DB: "database",
  ENGINE: "kind", DRIVER: "kind", CONNECTION: "kind", DIALECT: "kind", CLIENT: "kind", TYPE: "kind", BACKEND: "kind", VENDOR: "kind",
  SSLMODE: "ssl", SSL_MODE: "ssl", SSL: "ssl", ENCRYPT: "ssl",
  FILENAME: "file", FILE: "file", PATH: "file", STORAGE: "file",
} as const;
type Role = (typeof ROLES)[keyof typeof ROLES];
const ALL = Object.keys(ROLES).join("|");
/** `DB_HOST`, `ORDERS_DB_HOST`, `DB_HOST_READ`; `PGHOST` without the line. The shortest beginning counts. */
const PART = new RegExp(`^(?:((?:[A-Z0-9]+_)*?[A-Z0-9]+)_|(PG|DB|MYSQL|SQL|MSSQL)|)(${ALL})(?:_(\\d+|RO|RW|READ|WRITE|READER|WRITER|REPLICA|PRIMARY|MASTER|DEV|TEST|QA|STAGING|PROD|PRODUCTION|LOCAL))?$`);

const KIND_WORDS: [RegExp, DbKind][] = [
  [/postg|pgsql|psql|(^|_)pg/i, "postgres"],
  [/mysql|maria/i, "mysql"],
  [/mssql|sqlsrv|sql_?server|(^|_)sa($|_)/i, "sqlserver"],
  [/sqlite/i, "sqlite"],
];
const kindIn = (text: string): DbKind | null => KIND_WORDS.find(([sign]) => sign.test(text))?.[1] ?? null;
const kindOfPort = (port: number | null): DbKind | null => (port === null ? null : /^543\d$/.test(String(port)) ? "postgres" : /^330\d$/.test(String(port)) ? "mysql" : /^143\d$/.test(String(port)) ? "sqlserver" : null);

/** Only what looks like a computer: a text that was read wrong could hold the password. */
const isHost = (host: string) => isIP(host) !== 0 || /^[a-z0-9_](?:[a-z0-9._-]{0,250}[a-z0-9_])?(?:\\[a-z0-9_$]+)?$/i.test(host) || /^\/[\w./-]{1,200}$/.test(host);
const isName = (name: string | null) => name === null || (name.length <= 200 && !/[\u0000-\u001f]/.test(name));

/** All databases these variables tell of. */
export function databasesIn(vars: ReadonlyMap<string, EnvValue>): Said[] {
  const found: Said[] = [];
  const used = new Set<string>();
  for (const [name, value] of vars) {
    const said = inAddress(name, value);
    if (said === undefined) continue;
    used.add(name);
    if (said) found.push(said);
  }
  found.push(...inParts(vars, used));
  return found.filter((s) => (s.host === null || isHost(s.host)) && isName(s.user) && isName(s.database) && isName(s.file)).slice(0, MAX_FOUND);
}

/** Undefined = no address. Null = one of something else, or one that can't be read. */
function inAddress(name: string, { text, part }: EnvValue): Said | null | undefined {
  const value = text.trim();
  if (value === "" || value.length > 5_000) return undefined;
  const lite = /^(?:jdbc:)?(?:(?:sqlite3?|spatialite)(?:\+\w+)?:|file:(?=.*\.(?:db|db3|sqlite|sqlite3)(?:\?|$)))(.*)$/is.exec(value);
  if (lite) {
    const file = lite[1]!.replace(/\?.*$/s, "");
    return /^\/*(:memory:)?$/.test(file) ? null : { ...EMPTY, name, kind: "sqlite", file, part };
  }
  const web = /^(?:jdbc:)?[a-z0-9]+(?:\+[a-z0-9_]+)?:\/\//i.test(value);
  const [main, query] = web ? cutQuery(value) : [value, ""];
  const at = readAddress(main);
  // `DB_PORT=tcp://…` is written by Docker itself.
  if (at === null || (web && at.kind === null)) return web ? null : undefined;
  const asked = (key: string) => {
    const m = new RegExp(`(?:^|&)${key}=([^&]*)`, "i").exec(query);
    return m ? decoded(m[1]!) || null : null;
  };
  if (!web && at.kind === null) {
    // `username=…` alone is said in many places.
    if (at.host === null || (at.database === null && likeOf(name) === null)) return undefined;
  }
  const kind = at.kind ?? kindIn(name) ?? kindOfPort(at.port) ?? (/^\s*(server|data source)\s*=/i.test(value) ? "sqlserver" : "postgres");
  const host = at.host ?? asked("host");
  if (host !== null && !isHost(host)) return null;
  const password = at.password ?? asked("password");
  return { name, kind, sure: true, host, port: at.port, user: at.user ?? asked("user"), password: passwordOf(password, part), database: at.database, file: null, encrypt: encryptIn(value), part };
}
const EMPTY: Omit<Said, "name" | "kind"> = { sure: true, host: null, port: null, user: null, password: null, database: null, file: null, encrypt: null, part: false };

/**
 * What follows the ?, when it is a list of settings. A password there may hold an @, and one before the host a ?,
 * so neither sign alone tells where the host is.
 */
function cutQuery(value: string): [string, string] {
  for (let i = value.indexOf("?"); i >= 0; i = value.indexOf("?", i + 1)) {
    const [main, query] = [value.slice(0, i), value.slice(i + 1)];
    if (/^[\w.-]+=/.test(query) && (main.includes("@") || !query.includes("@") || /(?:^|&)(?:user|password)=/i.test(query))) return [main, query];
  }
  return [value.replace(/\?$/, ""), ""];
}
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Kept locked by another tool, or half: then it is none. */
const passwordOf = (text: string | null, part: boolean) => (text === null || text === "" || part || text.startsWith("encrypted:") || text.length > 2_000 ? null : text);

function encryptIn(value: string): Said["encrypt"] {
  const m = /[?&;\s](?:ssl-?_?mode|sslaccept|ssl|encrypt|tls)\s*=\s*([^&;\s]+)/i.exec(value);
  return m ? encryptOf(m[1]!) : null;
}
function encryptOf(word: string): Said["encrypt"] {
  if (/^(disabled?|false|0|no|off|optional)$/i.test(word)) return "no";
  if (/^(verify.*|strict)$/i.test(word)) return "checked";
  return /^(prefer(red)?|allow)$/i.test(word) ? null : "yes";
}

/** `DB_HOST`, `DB_PORT`, … that begin the same belong together. */
function inParts(vars: ReadonlyMap<string, EnvValue>, used: ReadonlySet<string>): Said[] {
  const groups = new Map<string, { prefix: string; end: string; roles: Map<Role, EnvValue & { name: string }> }>();
  for (const [name, value] of vars) {
    const m = PART.exec(name.toUpperCase().replace(/[.-]/g, "_"));
    if (!m || used.has(name) || value.text === "") continue;
    const prefix = m[1] ?? m[2] ?? "";
    // `DATABASE_NAME`, `DB` alone and `SQL_HOST` tell of a database, `SMTP_HOST` and `REDIS_HOST` do not.
    if (likeOf(`${prefix}_HOST`) === null) continue;
    const key = `${prefix} ${m[4] ?? ""}`;
    const group = groups.get(key) ?? { prefix, end: m[4] ?? "", roles: new Map() };
    const role = ROLES[m[3] as keyof typeof ROLES];
    if (!group.roles.has(role)) group.roles.set(role, { ...value, name });
    groups.set(key, group);
  }
  for (const { prefix, end, roles } of groups.values()) {
    // `DB_HOST_READ` beside `DB_USER` and `DB_PASSWORD`: what it doesn't say itself is the same as there.
    const base = end === "" ? undefined : groups.get(`${prefix} `);
    for (const [role, value] of base?.roles ?? []) if (!roles.has(role)) roles.set(role, value);
    // `MYSQL_DB_NAME` beside `MYSQL_HOST`.
    const outer = /^(.+)_(?:DB|DATABASE)$/.exec(prefix)?.[1];
    const other = outer === undefined || roles.size > 1 ? undefined : groups.get(`${outer} ${end}`);
    const name = roles.get("database");
    if (other && name && !other.roles.has("database")) {
      other.roles.set("database", name);
      roles.clear();
    }
  }
  const found: Said[] = [];
  for (const { prefix, roles } of groups.values()) {
    if (roles.size === 0) continue;
    const text = (role: Role) => roles.get(role)?.text.trim() || null;
    const engine = text("kind");
    const engineKind = engine === null ? null : kindIn(engine);
    // Of another kind, like Oracle. A word like "default" says nothing.
    if (engine !== null && engineKind === null && /oracle|mongo|redis|cassandra|dynamo|snowflake|clickhouse|bigquery|db2|firebird/i.test(engine)) continue;
    const place = text("host") === null ? { host: null, port: null } : hostAndPort(text("host")!);
    const port = portOf(text("port")) ?? place.port;
    const named = engineKind ?? kindIn(prefix) ?? (place.host === null && /\.(?:db|db3|sqlite|sqlite3)$/i.test(text("file") ?? "") ? "sqlite" : null);
    const kind = named ?? kindOfPort(port);
    const names = [...roles.values()];
    const first = (roles.get("host") ?? roles.get("database") ?? roles.get("file") ?? names[0]!).name;
    const part = names.some((v) => v.part);
    if (kind === "sqlite") {
      const file = text("file") ?? text("database");
      if (file !== null && file !== ":memory:") found.push({ ...EMPTY, name: first, kind, file, part });
      continue;
    }
    // Without a host only when it says enough else, like `POSTGRES_USER` and `POSTGRES_DB` for a container.
    const [database, user] = [text("database"), text("user")];
    if (place.host === null && !(named === null ? database && user : (database ?? user))) continue;
    if (place.host !== null && !isHost(place.host)) continue;
    // The boss of the database has a password of its own there.
    const boss = user === null && named === "mysql" ? vars.get(`${prefix}_ROOT_PASSWORD`) : undefined;
    const word = roles.get("password") ?? boss;
    found.push({
      name: first,
      kind: kind ?? "postgres",
      sure: kind !== null,
      host: place.host,
      port,
      user: user ?? (boss ? "root" : null),
      password: passwordOf(word?.text ?? null, word?.part === true),
      database,
      file: null,
      encrypt: text("ssl") === null ? null : encryptOf(text("ssl")!),
      part,
    });
  }
  // SQL Server's container only gets the password of `sa`.
  const sa = vars.get("MSSQL_SA_PASSWORD") ?? vars.get("SA_PASSWORD");
  if (sa && sa.text !== "" && !found.some((s) => s.kind === "sqlserver")) found.push({ ...EMPTY, name: vars.has("MSSQL_SA_PASSWORD") ? "MSSQL_SA_PASSWORD" : "SA_PASSWORD", kind: "sqlserver", user: "sa", password: passwordOf(sa.text, sa.part), part: sa.part });
  return found;
}
