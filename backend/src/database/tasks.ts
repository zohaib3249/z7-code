import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import type { DbTable, DbTask } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import { fullName, literal, quote } from "./names.ts";
import { type Reads, wordsOf } from "./words.ts";

export interface Step {
  sql: string;
  /** For the user: the same without the password. */
  shown: string;
}
export interface Plan {
  steps: Step[];
  /** Can be undone together when one fails. */
  together: boolean;
  /** Can't be done while connected to this database. */
  outside: string | null;
}

const STARS = "'••••••'";
const no = (text: string) => new AppError("bad_request", text);
const NO_LOGINS = no("SQLite is one file without logins and databases inside: whoever can open the file can do everything in it.");

/** The statements for one thing to manage. `now` = as it is: the table for `column.change`, the roles for `login.change`. */
export function planOf(task: DbTask, reads: Reads, { table = null, roles = [] }: { table?: DbTable | null; roles?: readonly string[] } = {}): Plan {
  const { kind } = reads;
  const q = (name: string) => quote(kind, name);
  const full = (schema: string | null, name: string) => fullName(kind, kind === "mysql" || kind === "sqlite" ? null : schema, name);
  const steps: Step[] = [];
  const add = (sql: string, shown = sql) => steps.push({ sql, shown });
  // MySQL ends a transaction by itself before each of these.
  let together = kind !== "mysql";
  let outside: string | null = null;
  const by = {
    /** Login names of MySQL have the computer they come from in them. */
    login: (name: string) => (kind === "mysql" ? myLogin(name, reads) : q(name)),
  };

  switch (task.do) {
    case "database.create":
      if (kind === "sqlite") throw no("A SQLite database is a file. Make a new connection to another file instead.");
      together = false;
      add(`CREATE DATABASE ${q(task.name)}${kind === "postgres" && task.owner ? ` OWNER ${q(task.owner)}` : ""}`);
      if (kind === "sqlserver" && task.owner) add(`ALTER AUTHORIZATION ON DATABASE::${q(task.name)} TO ${q(task.owner)}`);
      break;
    case "database.rename":
      if (kind === "sqlite") throw NO_LOGINS;
      if (kind === "mysql") throw no("MySQL can't rename a database. Make a new one, move the tables into it, then remove the old one.");
      together = false;
      outside = task.name;
      add(kind === "postgres" ? `ALTER DATABASE ${q(task.name)} RENAME TO ${q(task.to)}` : `ALTER DATABASE ${q(task.name)} MODIFY NAME = ${q(task.to)}`);
      break;
    case "database.drop":
      if (kind === "sqlite") throw no("A SQLite database is a file. To remove it, delete the file.");
      together = false;
      outside = task.name;
      add(`DROP DATABASE ${q(task.name)}`);
      break;
    case "schema.create":
      if (kind === "sqlite" || kind === "mysql") throw no(kind === "mysql" ? "In MySQL a schema and a database are the same. Make a database instead." : "SQLite has no schemas.");
      add(`CREATE SCHEMA ${q(task.name)}`);
      break;
    case "schema.drop":
      if (kind === "sqlite" || kind === "mysql") throw no(kind === "mysql" ? "In MySQL a schema and a database are the same. Remove the database instead." : "SQLite has no schemas.");
      // Without CASCADE: one with tables in it stays.
      add(`DROP SCHEMA ${q(task.name)}`);
      break;

    case "login.create": {
      if (kind === "sqlite") throw NO_LOGINS;
      const who = by.login(task.name);
      if (kind === "postgres") {
        const can = [task.canLogin ? "LOGIN" : "NOLOGIN", ...(task.makesDatabases ? ["CREATEDB"] : []), ...(task.makesLogins ? ["CREATEROLE"] : [])].join(" ");
        add(...secret(`CREATE ROLE ${who} WITH ${can}`, task.password, " PASSWORD ", scram));
        for (const group of task.memberOf) add(`GRANT ${q(group)} TO ${who}`);
      } else if (kind === "mysql") {
        if (task.canLogin && !task.password) throw no("A login of MySQL needs a password. Fill it in.");
        add(...secret(`CREATE USER ${who}`, task.password, " IDENTIFIED BY ", (p) => literal(reads, p), task.canLogin ? "" : " ACCOUNT LOCK"));
        if (task.makesDatabases) add(`GRANT CREATE, DROP ON *.* TO ${who}`);
        if (task.makesLogins) add(`GRANT CREATE USER ON *.* TO ${who}`);
        for (const role of task.memberOf) add(`GRANT ${by.login(role)} TO ${who}`);
        if (task.memberOf.length > 0) add(`SET DEFAULT ROLE ALL TO ${who}`);
      } else {
        if (!task.password) throw no("A login of SQL Server needs a password. Fill it in.");
        add(...secret(`CREATE LOGIN ${who}`, task.password, " WITH PASSWORD = ", (p) => `N${literal({ kind }, p).replace(/^N/, "")}`));
        if (!task.canLogin) add(`ALTER LOGIN ${who} DISABLE`);
        if (task.makesDatabases) add(`ALTER SERVER ROLE [dbcreator] ADD MEMBER ${who}`);
        if (task.makesLogins) add(`ALTER SERVER ROLE [securityadmin] ADD MEMBER ${who}`);
        for (const role of task.memberOf) add(`ALTER SERVER ROLE ${q(role)} ADD MEMBER ${who}`);
        // To be let into this database too.
        add(`CREATE USER ${who} FOR LOGIN ${who}`);
      }
      break;
    }
    case "login.change": {
      if (kind === "sqlite") throw NO_LOGINS;
      const who = by.login(task.name);
      const role = (name: string) => (kind === "mysql" ? by.login(name) : q(name));
      const regroup = () => {
        if (!task.memberOf) return;
        for (const r of roles) if (!task.memberOf.includes(r)) add(`REVOKE ${role(r)} FROM ${who}`);
        for (const r of task.memberOf) if (!roles.includes(r)) add(`GRANT ${role(r)} TO ${who}`);
      };
      if (kind === "postgres") {
        const can = [...flag(task.canLogin, "LOGIN"), ...flag(task.makesDatabases, "CREATEDB"), ...flag(task.makesLogins, "CREATEROLE")].join(" ");
        if (can) add(`ALTER ROLE ${who} WITH ${can}`);
        if (task.password) add(...secret(`ALTER ROLE ${who}`, task.password, " PASSWORD ", scram));
        regroup();
      } else if (kind === "mysql") {
        if (task.password) add(...secret(`ALTER USER ${who}`, task.password, " IDENTIFIED BY ", (p) => literal(reads, p)));
        if (task.canLogin !== undefined) add(`ALTER USER ${who} ACCOUNT ${task.canLogin ? "UNLOCK" : "LOCK"}`);
        if (task.makesDatabases !== undefined) add(task.makesDatabases ? `GRANT CREATE, DROP ON *.* TO ${who}` : `REVOKE CREATE, DROP ON *.* FROM ${who}`);
        if (task.makesLogins !== undefined) add(task.makesLogins ? `GRANT CREATE USER ON *.* TO ${who}` : `REVOKE CREATE USER ON *.* FROM ${who}`);
        regroup();
        if (task.memberOf?.length) add(`SET DEFAULT ROLE ALL TO ${who}`);
      } else {
        if (task.password) add(...secret(`ALTER LOGIN ${who}`, task.password, " WITH PASSWORD = ", (p) => `N${literal({ kind }, p).replace(/^N/, "")}`));
        if (task.canLogin !== undefined) add(`ALTER LOGIN ${who} ${task.canLogin ? "ENABLE" : "DISABLE"}`);
        const member = (role: string, is: boolean) => add(`ALTER SERVER ROLE ${q(role)} ${is ? "ADD" : "DROP"} MEMBER ${who}`);
        if (task.makesDatabases !== undefined) member("dbcreator", task.makesDatabases);
        if (task.makesLogins !== undefined) member("securityadmin", task.makesLogins);
        for (const role of roles) if (task.memberOf && !task.memberOf.includes(role)) member(role, false);
        for (const role of task.memberOf ?? []) if (!roles.includes(role)) member(role, true);
      }
      if (steps.length === 0) throw no("Nothing is different. Change something first.");
      break;
    }
    case "login.drop":
      if (kind === "sqlite") throw NO_LOGINS;
      add(kind === "postgres" ? `DROP ROLE ${by.login(task.name)}` : kind === "mysql" ? `DROP USER ${by.login(task.name)}` : `DROP LOGIN ${by.login(task.name)}`);
      break;
    case "grant":
    case "revoke": {
      if (kind === "sqlite") throw NO_LOGINS;
      if (task.may.length === 0 || task.may.some((m) => !/^[A-Z][A-Z ]{1,40}$/.test(m.toUpperCase()))) throw no("Choose at least one right.");
      const may = task.may.map((m) => m.toUpperCase()).join(", ");
      const { on } = task;
      const where =
        kind === "mysql"
          ? on.kind === "table"
            ? `${on.schema === null ? "" : `${q(on.schema)}.`}${q(on.name)}`
            : `${q(on.name)}.*`
          : kind === "sqlserver"
            ? on.kind === "table" ? `OBJECT::${full(on.schema ?? "dbo", on.name)}` : `${on.kind.toUpperCase()}::${q(on.name)}`
            : on.kind === "table" ? `TABLE ${full(on.schema, on.name)}` : `${on.kind.toUpperCase()} ${q(on.name)}`;
      const login = kind === "postgres" && task.login === "public" ? "PUBLIC" : by.login(task.login);
      add(task.do === "grant" ? `GRANT ${may} ON ${where} TO ${login}` : `REVOKE ${may} ON ${where} FROM ${login}`);
      break;
    }

    case "table.create": {
      if (task.columns.length === 0) throw no("A table needs at least one column. Add one.");
      const keys = task.columns.filter((c) => c.key);
      const lines = task.columns.map((c) => `  ${q(c.name)} ${column(c.type, c.nullable && !c.key, c.default, reads)}`);
      if (keys.length > 0) lines.push(`  PRIMARY KEY (${keys.map((c) => q(c.name)).join(", ")})`);
      add(`CREATE TABLE ${full(task.schema, task.name)} (\n${lines.join(",\n")}\n)`);
      break;
    }
    case "table.rename":
      if (kind === "sqlserver") add(`EXEC sp_rename ${literal(reads, full(task.schema ?? "dbo", task.name))}, ${literal(reads, checked(task.to, reads))}`);
      else add(kind === "mysql" ? `RENAME TABLE ${full(null, task.name)} TO ${q(task.to)}` : `ALTER TABLE ${full(task.schema, task.name)} RENAME TO ${q(task.to)}`);
      break;
    case "table.empty":
      add(kind === "sqlite" ? `DELETE FROM ${full(null, task.name)}` : `TRUNCATE TABLE ${full(task.schema, task.name)}`);
      break;
    case "table.drop":
      add(`DROP TABLE ${full(task.schema, task.name)}`);
      break;
    case "column.add":
      add(`ALTER TABLE ${full(task.schema, task.table)} ADD ${kind === "sqlserver" ? "" : "COLUMN "}${q(task.name)} ${column(task.type, task.nullable, task.default, reads)}`);
      break;
    case "column.drop":
      add(`ALTER TABLE ${full(task.schema, task.table)} DROP COLUMN ${q(task.name)}`);
      break;
    case "column.change": {
      const at = full(task.schema, task.table);
      const now = table?.columns.find((c) => c.name === task.name);
      const other = task.type !== undefined || task.nullable !== undefined || task.default !== undefined;
      if (kind === "sqlite" && other) throw no("SQLite can only rename a column. For another type or default, make a new table and copy the rows into it.");
      if (other && !now) throw no("This column is not there any more. Load the table again.");
      if (kind === "postgres") {
        const one = `ALTER TABLE ${at} ALTER COLUMN ${q(task.name)}`;
        if (task.type !== undefined) add(`${one} TYPE ${typed(task.type, reads)} USING ${q(task.name)}::${typed(task.type, reads)}`);
        if (task.nullable !== undefined) add(`${one} ${task.nullable ? "DROP" : "SET"} NOT NULL`);
        if (task.default !== undefined) add(task.default === null ? `${one} DROP DEFAULT` : `${one} SET DEFAULT ${expression(task.default, reads)}`);
      } else if (kind === "mysql" && other) {
        // It takes the whole column again; what isn't said would be lost.
        if (now!.generated) throw no("This column is worked out from others. Change it with a statement of your own in a query.");
        const auto = now!.default === "auto_increment";
        const value = task.default !== undefined ? task.default : auto || now!.default === null ? null : /^(?:current_timestamp|now|null)|\(/i.test(now!.default) ? now!.default : literal(reads, now!.default);
        add(`ALTER TABLE ${at} MODIFY COLUMN ${q(task.name)} ${column(task.type ?? now!.type, task.nullable ?? now!.nullable, value, reads)}${auto && task.default === undefined ? " AUTO_INCREMENT" : ""}${now!.comment ? ` COMMENT ${literal(reads, now!.comment)}` : ""}`);
      } else if (kind === "sqlserver" && other) {
        if (task.type !== undefined || task.nullable !== undefined) add(`ALTER TABLE ${at} ALTER COLUMN ${q(task.name)} ${typed(task.type ?? now!.type, reads)} ${(task.nullable ?? now!.nullable) ? "NULL" : "NOT NULL"}`);
        if (task.default !== undefined) {
          if (now!.default !== null) throw no("This column has a default already. Remove that rule of the table first, then set the new one.");
          if (task.default !== null) add(`ALTER TABLE ${at} ADD DEFAULT ${expression(task.default, reads)} FOR ${q(task.name)}`);
        }
      }
      if (task.to !== undefined && task.to !== task.name) {
        if (kind === "sqlserver") add(`EXEC sp_rename ${literal(reads, `${at}.${q(task.name)}`)}, ${literal(reads, checked(task.to, reads))}, 'COLUMN'`);
        else add(`ALTER TABLE ${at} RENAME COLUMN ${q(task.name)} TO ${q(task.to)}`);
      }
      if (steps.length === 0) throw no("Nothing is different. Change something first.");
      break;
    }
    case "index.create":
      if (task.columns.length === 0) throw no("Choose at least one column for the index.");
      add(`CREATE ${task.unique ? "UNIQUE " : ""}INDEX ${q(task.name)} ON ${full(task.schema, task.table)} (${task.columns.map(q).join(", ")})`);
      break;
    case "index.drop":
      add(kind === "postgres" ? `DROP INDEX ${full(task.schema, task.name)}` : kind === "sqlite" ? `DROP INDEX ${q(task.name)}` : `DROP INDEX ${q(task.name)} ON ${full(task.schema, task.table)}`);
      break;
    case "session.stop": {
      if (kind === "sqlite") throw no("SQLite has no sessions: every program opens the file by itself.");
      if (!/^\d{1,18}$/.test(task.id)) throw no("This session is not there any more. Load the list again.");
      together = false;
      if (kind === "postgres") add(`SELECT ${task.whole ? "pg_terminate_backend" : "pg_cancel_backend"}(${task.id})`);
      else if (kind === "mysql") add(`KILL ${task.whole ? "CONNECTION" : "QUERY"} ${task.id}`);
      else if (task.whole) add(`KILL ${task.id}`);
      else throw no("SQL Server can only end a whole session, not one statement of it.");
      break;
    }
  }
  return { steps, together, outside };
}

const flag = (value: boolean | undefined, word: string): string[] => (value === undefined ? [] : [value ? word : `NO${word}`]);
function secret(before: string, password: string | null | undefined, word: string, as: (password: string) => string, after = ""): [sql: string, shown: string] {
  if (!password) return [before + after, before + after];
  return [before + word + as(password) + after, before + word + STARS + after];
}
const checked = (name: string, reads: Reads) => (quote(reads.kind, name), name);

/** What Postgres would keep itself, so the password is never in a statement and in no log of the database. */
export function scram(password: string): string {
  const salt = randomBytes(16);
  const rounds = 4096;
  const salted = pbkdf2Sync(password.normalize("NFKC"), salt, rounds, 32, "sha256");
  const key = (name: string) => createHmac("sha256", salted).update(name).digest();
  const stored = createHash("sha256").update(key("Client Key")).digest("base64");
  return `'SCRAM-SHA-256$${rounds}:${salt.toString("base64")}$${stored}:${key("Server Key").toString("base64")}'`;
}

function myLogin(name: string, reads: Reads): string {
  const at = name.lastIndexOf("@");
  const [user, host] = at === -1 ? [name, "%"] : [name.slice(0, at), name.slice(at + 1)];
  if (user.length > 100 || host.length > 255) throw no("This name is too long. Write a shorter one.");
  return `${literal(reads, user)}@${literal(reads, host)}`;
}

function column(type: string, nullable: boolean, value: string | null, reads: Reads): string {
  return `${typed(type, reads)}${nullable ? "" : " NOT NULL"}${value === null || value.trim() === "" ? "" : ` DEFAULT ${expression(value, reads)}`}`;
}

/** A type as the user wrote it: words, numbers and lists in brackets, nothing that could begin something else. */
function typed(type: string, reads: Reads): string {
  const words = whole(type, reads);
  if (words.length === 0) throw no("A column has no type. Fill it in, like integer or text.");
  let depth = 0;
  for (const w of words) {
    if (w.text === "(") depth += 1;
    else if (w.text === ")") depth -= 1;
    else if ((w.text === "," || w.is === "text") && depth > 0) continue;
    else if (w.is === "name" || (w.is === "word" && !/^(?:default|check|references|constraint|collate|primary|unique|as|generated)$/.test(w.text)) || (w.is === "number") || /^[.[\]]$/.test(w.text)) continue;
    else throw no(`“${type}” is no type of a column. Write only the type, like varchar(200).`);
  }
  return type.trim();
}
/** One value or call, as the user wrote it. */
function expression(value: string, reads: Reads): string {
  const words = whole(value, reads);
  let depth = 0;
  for (const w of words) {
    if (w.is === "sign" && w.text === "(") depth += 1;
    if (w.is === "sign" && w.text === ")") depth -= 1;
    if (depth < 0 || w.is === "hidden" || w.is === "param" || (w.is === "sign" && (w.text === ";" || (w.text === "," && depth === 0)))) throw no(`“${value}” can't be a default. Write one value, like 0 or 'new'.`);
  }
  // Something behind it would go on in the statement: `0 NOT NULL REFERENCES …`.
  if (depth !== 0) throw no(`A bracket is missing in “${value}”.`);
  return value.trim();
}
/** The words, when nothing else is in the text: no comment that would swallow what comes behind, no quote left open. */
function whole(text: string, reads: Reads) {
  const words = [...wordsOf(text, reads)];
  let from = 0;
  let open = false;
  for (const w of words) {
    if (text.slice(from, w.at).trim() !== "") open = true;
    if (w.is === "text" || w.is === "name") {
      const raw = text.slice(w.at, w.end);
      // Read again with something behind it: it has to end at the same place.
      const again = wordsOf(`${raw} x`, reads).next().value;
      if (again?.end !== raw.length) open = true;
    }
    from = w.end;
  }
  if (open || text.slice(from).trim() !== "" || text.length > 2_000) throw no(`“${text.slice(0, 80)}” can't be used here. Write it without comments, and close every quote.`);
  return words;
}
