import type { DbKind } from "../../../../shared/database.ts";

/** What one variable can say all at once: `postgres://user:pass@host:5432/name`. */
export interface Address {
  kind: DbKind | null;
  host: string | null;
  port: number | null;
  user: string | null;
  password: string | null;
  database: string | null;
}

const KINDS: [RegExp, DbKind | null][] = [
  [/^(postgres|postgresql|postgis|psql|pgsql|timescaledb|cockroachdb)$/, "postgres"],
  [/^(mysql2?|mariadb)$/, "mysql"],
  [/^(sqlserver|mssql)$/, "sqlserver"],
  [/^tcp$/, null],
];

/** Null = no address of a database. */
export function readAddress(text: string): Address | null {
  const value = text.trim();
  // `jdbc:postgresql://`, `postgresql+asyncpg://`
  const web = /^(?:jdbc:)?([a-z0-9]+)(?:\+[a-z0-9_]+)?:\/\/(.+)$/is.exec(value);
  if (web) {
    const kind = KINDS.find(([sign]) => sign.test(web[1]!.toLowerCase()));
    return kind === undefined ? null : fromUrl(kind[1], web[2]!);
  }
  // Go: `user:pass@tcp(host:3306)/name`
  const go = /^([^:@]*)(?::(.*))?@tcp\(([^)]+)\)\/([^?]*)/s.exec(value);
  if (go) return { kind: "mysql", user: go[1] || null, password: go[2] || null, ...hostAndPort(go[3]!), database: go[4] || null };
  // `Server=tcp:host,1433;Database=name;User Id=…` and `host=… port=… dbname=…`
  if (/^\s*(server|data source|host|user id|uid|username|user|dbname|database|initial catalog)\s*=/i.test(value)) return fromPairs(null, pairs(value, value.includes(";") ? ";" : " "));
  return null;
}

function fromUrl(kind: DbKind | null, rest: string): Address {
  if (kind === "sqlserver" && rest.includes(";")) {
    const [place, ...props] = rest.split(";");
    const more = fromPairs(kind, pairs(props.join(";"), ";"));
    return { ...more, ...(place ? hostAndPort(place) : {}) };
  }
  // A password can hold any sign, also ones that should have been written another way: the last @ ends it.
  const query = /\?([^?@]*)$/.exec(rest);
  const main = query ? rest.slice(0, query.index) : rest;
  const at = main.lastIndexOf("@");
  const [, place = "", database = ""] = /^([^/]*)\/?(.*)$/s.exec(main.slice(at + 1))!;
  const who = at < 0 ? "" : main.slice(0, at);
  const colon = who.indexOf(":");
  const asked = new URLSearchParams(query?.[1] ?? "");
  return {
    kind,
    ...hostAndPort(place.split(",")[0]!),
    user: decoded(colon < 0 ? who : who.slice(0, colon)) || asked.get("user"),
    password: (colon < 0 ? "" : decoded(who.slice(colon + 1))) || asked.get("password"),
    database: decoded(database) || null,
  };
}

function fromPairs(kind: DbKind | null, p: Map<string, string>): Address {
  const one = (...names: string[]) => names.map((n) => p.get(n)).find((v) => v !== undefined && v !== "") ?? null;
  const place = one("server", "data source", "host", "address", "addr", "servername");
  const at = place === null ? { host: null, port: null } : hostAndPort(place.replace(/^tcp:/i, "").replace(/,\s*(\d+)$/, ":$1"));
  return { kind, host: at.host, port: portOf(one("port", "portnumber")) ?? at.port, user: one("user id", "uid", "username", "user"), password: one("password", "pwd"), database: one("database", "initial catalog", "dbname", "databasename") };
}

function pairs(text: string, between: ";" | " "): Map<string, string> {
  const found = new Map<string, string>();
  const one = between === ";" ? /\s*([\w ]+?)\s*=\s*(?:\{([^}]*)\}|"([^"]*)"|'([^']*)'|([^;]*))(?:;|$)/g : /\s*(\w+)\s*=\s*(?:'((?:\\.|[^'\\])*)'|(\S*))/g;
  for (const [, name, ...values] of text.matchAll(one)) found.set(name!.toLowerCase(), (values.find((v) => v !== undefined) ?? "").trim());
  return found;
}

/** `host:5432`, `[::1]:5432`, or only a host. */
export function hostAndPort(text: string): { host: string | null; port: number | null } {
  const value = text.trim();
  const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(value) ?? /^([^:]*)(?::(\d+))?$/.exec(value);
  return m ? { host: m[1] || null, port: portOf(m[2] ?? null) } : { host: value, port: null };
}

export function portOf(text: string | null): number | null {
  const n = text !== null && /^\s*\d{1,5}\s*$/.test(text) ? Number(text) : 0;
  return n > 0 && n < 65_536 ? n : null;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A single % that stands for itself.
    return text;
  }
}
