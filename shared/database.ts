// Methods and types of the Databases page. Types only; `team.ts` adds them to its map.
// All of them are only for the page (`registry.onlyPage`): an agent never reaches a database through this.

export type DbKind = "postgres" | "mysql" | "sqlite" | "sqlserver";

/** What a statement may do. `read` = the database itself is told to refuse changes; `ask` = each change is shown first. */
export type DbMay = "read" | "ask" | "change";

/** Shown as a coloured word everywhere the connection is used, so nobody takes one for another. */
export type DbStage = "local" | "dev" | "qa" | "prod";

/** One value that is typed in, or read from a pod or secret each time it connects (then nothing of it is kept here). */
export type DbValue =
  | { from: "typed"; value: string }
  | { from: "pod"; /** The name of the variable in the pod. */ name: string };

/** How to get to it. */
export type DbWay =
  | { by: "direct" }
  | {
      by: "kube";
      context: string;
      namespace: string;
      /** A pod gets a new name with each deploy, so the workload or service is kept, and a running pod of it is picked. */
      target: { kind: "service" | "deployment" | "statefulset" | "pod"; name: string };
      container: string | null;
      /** `auto` = found out from what the pod says. `forward` = the database runs in that pod or service. `through` = the pod can reach it somewhere else, like RDS. */
      how: "auto" | "forward" | "through";
    };

export interface DbFields {
  name: string;
  kind: DbKind;
  stage: DbStage;
  may: DbMay;
  way: DbWay;
  /** SQLite: full path. */
  file: string | null;
  host: DbValue | null;
  port: DbValue | null;
  user: DbValue | null;
  /** `typed` with value null = there is one in the Keychain, unchanged. */
  password: DbValue | { from: "typed"; value: null } | null;
  /** Null = the one it starts with. */
  database: DbValue | null;
  /** `auto` = encrypted when the database can do that, else without. `checked` = its certificate has to be right too. */
  encrypt: "auto" | "no" | "yes" | "checked";
  /** Kubernetes: while it is connected, other programs on this computer reach it too, at a port of its own. */
  openPort?: boolean;
  /** What the tree shows; `db.show` keeps it, a form never sends it. */
  shown?: DbShown;
  /** Claude may read rows here. `db.claudeMay` keeps it, a form never sends it. On prod it is asked for each conversation instead. */
  claude?: true;
}
/** `only` = what the user picked; without it the usual one is shown. `made` = made in the app since then, shown too. */
export interface DbShownNames { only?: string[]; made?: string[] }
export interface DbShown { databases?: DbShownNames; /** By the name of the database. */ schemas?: Record<string, DbShownNames> }

/**
 * A database the app found on this computer or in a `.env` file. It never holds a password, only whether there is one:
 * `{ from: "found" }` with its id makes the server read it again where it was.
 */
export interface DbFound {
  id: string;
  kind: DbKind;
  /** Null = not known. */
  host: string | null;
  port: number | null;
  user: string | null;
  database: string | null;
  /** SQLite: full path. */
  file: string | null;
  encrypt: DbFields["encrypt"] | null;
  /** `container` = Docker may know it; it is only asked when the user says so. */
  password: "found" | "container" | null;
  /** "ecom-be/.env, DATABASE_URL". `path` = the whole path, when it is a file. */
  from: { text: string; path: string | null; example: boolean }[];
  /** `docker` = a name that is only known inside Docker. `tunnel` = a program here leads to another computer. */
  place: "here" | "docker" | "tunnel" | "away";
  /** It answered just now. Null = not looked at. */
  running: boolean | null;
  /** The name of the connection it already has. */
  added: string | null;
  /** In plain words, what to know before it is used. */
  notes: string[];
}
/** What the page sends: the fields, or a password it never saw. */
export type DbGiven = Omit<DbFields, "password"> & { password: DbFields["password"] | { from: "found"; id: string } };

export interface DbStep {
  id: "cluster" | "pod" | "values" | "helper" | "port" | "login";
  state: "now" | "done" | "failed";
}

export interface DbConnection {
  id: string;
  /** Never holds the password. */
  fields: DbFields;
  hasPassword: boolean;
  state: "off" | "connecting" | "on" | "failed";
  /** In plain words, when it failed. */
  problem: string | null;
  /** "PostgreSQL 16.4" */
  version: string | null;
  at: string | null;
  /** Kubernetes: how far it is. Empty for the others. */
  steps: DbStep[];
  /** What it stopped at last, until it connects again; also after a restart. Without secrets and addresses. */
  failed: { at: string; step: DbStep["id"] | null; message: string } | null;
  /** On this computer, for other programs, while it is connected. */
  port: number | null;
  /** It waits for a yes to this before it connects: `db.connect` with `yes`. */
  asks: string | null;
  /** In plain words, what to know about it while it is connected. */
  notes: string[];
}

/** More about one, for its own page. What isn't known is null; a password is never in it. */
export interface DbAbout {
  /** As it was read or typed, from the last time it was tried. */
  host: string | null;
  port: number | null;
  user: string | null;
  database: string | null;
  pod: string | null;
  container: string | null;
  encrypted: boolean | null;
  /** Those of the app. `tab` null = its own, for the tree and the lists. */
  sessions: { tab: string | null; database: string | null; state: "working" | "open" | "idle" }[];
}

export type DbObjectKind = "table" | "view" | "materialized" | "function" | "procedure" | "sequence" | "type" | "trigger";
export interface DbObject { schema: string | null; name: string; kind: DbObjectKind; /** About; null = not known. */ rows: number | null; bytes: number | null }

export interface DbColumn { name: string; type: string; nullable: boolean; default: string | null; key: boolean; generated: boolean; comment: string | null; /** The table and column it points to. */ to: { schema: string | null; table: string; column: string } | null }
export interface DbTable {
  schema: string | null;
  name: string;
  kind: DbObjectKind;
  columns: DbColumn[];
  indexes: { name: string; columns: string[]; unique: boolean; primary: boolean; text: string }[];
  rules: { name: string; kind: "foreign" | "check" | "unique" | "primary"; text: string }[];
  triggers: { name: string; text: string }[];
  /** The statement that makes it. */
  text: string;
}

/** What completion knows: small, one call for a whole database. */
export interface DbNames { schemas: string[]; tables: { schema: string | null; name: string; kind: DbObjectKind; columns: { name: string; type: string }[] }[]; functions: string[]; /** There were more than fit. */ cut: boolean }

/** A cell as text; null = NULL. Long ones are cut and say so; `db.cell` gets the whole. */
export type DbCell = string | null | { cut: string; length: number } | { bytes: number };
export interface DbRows { columns: { name: string; type: string; numeric: boolean }[]; rows: DbCell[][]; /** More rows are there than were read. */ more: boolean }

export type DbPart =
  | { kind: "rows"; sql: string; ms: number; result: DbRows }
  | { kind: "done"; sql: string; ms: number; changed: number | null; notice: string | null }
  | { kind: "error"; sql: string; ms: number; message: string; hint: string | null; /** Where in the whole text that was sent, from 0. */ at: number | null };

/** What stands between a statement and the database. */
export interface DbCheck {
  sql: string;
  /** Changes nothing / changes rows / changes how the database is built / can't be told for sure (counts as a change). */
  does: "reads" | "rows" | "structure" | "unknown";
  /** In plain words, when it is one to look at twice: "Changes every row of orders: there is no WHERE". */
  warning: string | null;
}

export type DbRun =
  | { state: "running" }
  /** Nothing ran yet: the user has to say yes to exactly this text. */
  | { state: "asks"; checks: DbCheck[]; token: string }
  | { state: "refused"; checks: DbCheck[]; message: string }
  | { state: "ended"; parts: DbPart[]; stopped: boolean; /** A transaction the user opened is still open. */ open: boolean };

export interface DbFilter { column: string; is: "=" | "!=" | "<" | ">" | "<=" | ">=" | "contains" | "starts" | "null" | "not null"; value: string }

/**
 * A change made in the grid. `key` = the old values of the key columns. `was` = the old values as they were shown, whole and
 * never a cut one: of the changed cells, and for a delete of all it has. When one is another by now, nothing is changed.
 */
export type DbEdit =
  | { do: "update"; key: Record<string, string | null>; set: Record<string, string | null>; was?: Record<string, string | null> }
  | { do: "insert"; set: Record<string, string | null> }
  | { do: "delete"; key: Record<string, string | null>; was?: Record<string, string | null> };

export interface DbLogin { name: string; canLogin: boolean; admin: boolean; makesDatabases: boolean; makesLogins: boolean; memberOf: string[]; until: string | null; connections: number }
export interface DbGrant { login: string; on: string; may: string[] }
export interface DbSession { id: string; login: string; database: string | null; from: string | null; app: string | null; state: string; since: string | null; sql: string | null; waitsFor: string[]; /** The app's own. */ own: boolean }
export interface DbDatabase { name: string; owner: string | null; bytes: number | null; encoding: string | null; connections: number | null }

/** What the page can manage. The server writes the statement for its kind of database; the page shows it before it runs. */
export type DbTask =
  | { do: "database.create"; name: string; owner: string | null }
  | { do: "database.rename"; name: string; to: string }
  | { do: "database.drop"; name: string }
  | { do: "schema.create"; name: string }
  | { do: "schema.drop"; name: string }
  | { do: "login.create"; name: string; password: string | null; canLogin: boolean; makesDatabases: boolean; makesLogins: boolean; memberOf: string[] }
  | { do: "login.change"; name: string; password?: string; canLogin?: boolean; makesDatabases?: boolean; makesLogins?: boolean; memberOf?: string[] }
  | { do: "login.drop"; name: string }
  | { do: "grant" | "revoke"; login: string; on: { kind: "database" | "schema" | "table"; schema: string | null; name: string }; may: string[] }
  | { do: "table.create"; schema: string | null; name: string; columns: { name: string; type: string; nullable: boolean; default: string | null; key: boolean }[] }
  | { do: "table.rename"; schema: string | null; name: string; to: string }
  | { do: "table.empty" | "table.drop"; schema: string | null; name: string }
  | { do: "column.add"; schema: string | null; table: string; name: string; type: string; nullable: boolean; default: string | null }
  | { do: "column.change"; schema: string | null; table: string; name: string; to?: string; type?: string; nullable?: boolean; default?: string | null }
  | { do: "column.drop"; schema: string | null; table: string; name: string }
  | { do: "index.create"; schema: string | null; table: string; name: string; columns: string[]; unique: boolean }
  | { do: "index.drop"; schema: string | null; table: string; name: string }
  | { do: "session.stop"; id: string; /** False = only its statement. */ whole: boolean };

export interface DbSaved { id: string; name: string; /** What it is for, "" = nothing written. */ about: string; sql: string; connectionId: string | null; database: string | null; at: string }
/** `cut` = there is more of `sql`. */
export interface DbPast { id: string; sql: string; cut: boolean; connectionId: string; database: string | null; at: string; ms: number; ok: boolean; rows: number | null }

export interface KubeTarget { kind: "service" | "deployment" | "statefulset" | "pod"; name: string; containers: string[]; ports: number[]; ready: boolean }
/** Only names and where they come from, never the values. */
export interface KubeVariable { name: string; from: "plain" | "secret" | "config"; source: string | null; /** What it looks like by its name. */ like: "host" | "port" | "user" | "password" | "database" | "url" | null }

/** One statement Claude ran to answer. `result` holds exactly the rows Claude got. */
export interface DbLook { sql: string; why: string; result: DbRows | null; /** Why there are no rows. */ message: string | null; /** Null = it runs. */ ms: number | null }
/** An answer of Claude, also while it comes. */
export interface DbTold { askId: string; /** Grows with each change. */ version: number; done: boolean; /** Claude could read rows for it. */ reads: boolean; looks: DbLook[]; answer: string | null; /** A statement for the user to look at and run himself. */ sql: string | null; error: string | null; stopped: boolean }

type At = { id: string; database: string | null };

export interface DatabaseMethods {
  "db.list": { params: Record<string, never>; result: { connections: DbConnection[] } };
  "db.save": { params: { id: string | null; fields: DbGiven }; result: DbConnection };
  "db.remove": { params: { id: string }; result: Record<string, never> };
  /** Connects with what is in the form, keeps nothing. */
  /** `asks` = the message is a question; again with `yes` goes on. */
  "db.try": { params: { id: string | null; fields: DbGiven; yes?: boolean }; result: { ok: boolean; message: string; version: string | null; asks: boolean; steps: DbStep[] } };
  /**
   * Looks for databases to add. `findId` = a random one of the page for one open window; each answer holds all that was found
   * for it so far. Kept in memory until `db.endFind`. `notes` = what could not be looked at, in plain words.
   */
  "db.findHere": { params: { findId: string }; result: { found: DbFound[]; notes: string[] } };
  /** Only when the user asks for it. `folder` null = the repos and folders the app knows. */
  "db.findInFiles": { params: { findId: string; folder: string | null }; result: { found: DbFound[]; notes: string[]; /** Files that were read. */ files: number } };
  /** It then answers with what it has. */
  "db.stopFind": { params: { findId: string }; result: Record<string, never> };
  /** Asks Docker how one container was started. `id` = the row it is now. */
  "db.findSignIn": { params: { findId: string; id: string }; result: { found: DbFound[]; id: string } };
  "db.endFind": { params: { findId: string }; result: Record<string, never> };
  "db.connect": { params: { id: string; yes?: boolean }; result: DbConnection };
  "db.disconnect": { params: { id: string }; result: DbConnection };

  "db.databases": { params: { id: string }; result: { databases: DbDatabase[] } };
  "db.about": { params: { id: string }; result: DbAbout };
  /** Only names, for the tree: all there are, and which of them are shown. */
  "db.tree": { params: { id: string }; result: { databases: string[]; shown: string[] } };
  /** Picks what the tree shows. `database` null = these are databases, else schemas in it. A query still reaches everything. */
  "db.show": { params: At & { names: string[] }; result: Record<string, never> };
  /** Of the schemas that are shown (`schemas`). `all` = every schema there is; empty where a database has none. */
  "db.objects": { params: At; result: { schemas: string[]; all: string[]; objects: DbObject[]; cut: boolean } };
  /** Also only of the schemas that are shown. */
  "db.names": { params: At; result: DbNames };
  "db.table": { params: At & { schema: string | null; name: string }; result: DbTable };
  "db.source": { params: At & { schema: string | null; name: string; kind: DbObjectKind }; result: { text: string } };

  /**
   * Looks at the statements first. `tab` = one session per tab, so a transaction stays with it. `yes` = the token of `asks`.
   * `schema` = where names without one are looked for first; only Postgres has that. Null = as the login has it.
   * `typed`, here and beside every `yes` = the name of the connection as the user typed it. On prod the server wants it with a `yes`.
   */
  "db.run": { params: At & { schema?: string | null; tab: string; sql: string; yes: string | null; typed?: string; limit: number }; result: DbRun & { runId: string } };
  /** Waits for a bit; `running` again when it is not over. */
  "db.wait": { params: { runId: string }; result: DbRun };
  "db.stop": { params: { runId: string }; result: Record<string, never> };
  "db.closeTab": { params: { tab: string }; result: Record<string, never> };
  /** The plan of the database for one statement, without running it. */
  "db.explain": { params: At & { schema?: string | null; tab: string; sql: string }; result: { text: string } };

  "db.rows": { params: At & { schema: string | null; table: string; filters: DbFilter[]; sort: { column: string; down: boolean }[]; from: number; limit: number }; result: DbRows & { key: string[]; total: number | null } };
  "db.cell": { params: At & { schema: string | null; table: string; key: Record<string, string | null>; column: string }; result: { value: string | null } };
  /** Without `yes`: the statements to look at. With it: all in one transaction, or none. */
  "db.edit": { params: At & { schema: string | null; table: string; edits: DbEdit[]; yes: string | null; typed?: string }; result: DbRun };

  "db.logins": { params: { id: string }; result: { logins: DbLogin[]; grants: DbGrant[] } };
  "db.sessions": { params: { id: string }; result: { sessions: DbSession[] } };
  /** The same two steps as `db.edit`. */
  "db.manage": { params: At & { task: DbTask; yes: string | null; typed?: string }; result: DbRun };

  /** Answers when the file is whole. `exportId` = a random one of the page, to stop it with. */
  "db.export": { params: At & { schema?: string | null; sql: string; as: "csv" | "json" | "sql"; exportId?: string }; result: { name: string; path: string; rows: number } };
  /** The export then fails with "Stopped. No file was made." */
  "db.stopExport": { params: { exportId: string }; result: Record<string, never> };
  "db.import": { params: At & { schema: string | null; table: string; path: string; columns: (string | null)[]; yes: string | null; typed?: string }; result: DbRun };

  /** Files to pick a SQLite file or a CSV from. `path` null = the user's folder. `like` = only those endings or, for "sqlite", also what begins like one. */
  "db.files": { params: { path: string | null; like: "sqlite" | "csv" }; result: { path: string; parent: string | null; folders: { name: string; path: string }[]; files: { name: string; path: string; bytes: number }[] } };
  /** The first lines of a file before it is read in. */
  "db.importLook": { params: { path: string }; result: { columns: string[]; rows: string[][] } };

  "db.saved": { params: Record<string, never>; result: { saved: DbSaved[] } };
  /** `about` left out = as it was. */
  "db.keep": { params: { id: string | null; name: string; about?: string; sql: string; connectionId: string | null; database: string | null }; result: DbSaved };
  "db.forget": { params: { id: string }; result: Record<string, never> };
  /** The newest first; `before` = the id of the last one of the page before. */
  "db.past": { params: { id: string | null; text: string; before?: string | null }; result: { past: DbPast[]; more: boolean } };
  "db.pastSql": { params: { id: string }; result: { sql: string } };

  /**
   * Claude writes or explains SQL from names and types. Only where the user said yes (`db.claudeMay`) it also runs statements
   * that read, and gets their rows. It never changes anything. `talk` = the conversation, a random id of the page.
   */
  "db.ask": { params: At & { talk: string; text: string; sql: string | null; error: string | null }; result: DbTold };
  /** Answers when there is more than `version`, or after a bit. */
  "db.askWait": { params: { askId: string; version: number }; result: DbTold };
  "db.askStop": { params: { askId: string }; result: Record<string, never> };
  /** Yes or no to Claude reading rows. On prod a yes is for this one conversation. A no also ends what runs and forgets what was read. */
  "db.claudeMay": { params: { id: string; talk: string; may: boolean }; result: Record<string, never> };

  "kube.contexts": { params: Record<string, never>; result: { contexts: { name: string; cluster: string; namespace: string | null }[]; current: string | null } };
  "kube.namespaces": { params: { context: string }; result: { namespaces: string[] } };
  "kube.targets": { params: { context: string; namespace: string }; result: { targets: KubeTarget[] } };
  "kube.variables": { params: { context: string; namespace: string; target: { kind: KubeTarget["kind"]; name: string }; container: string | null }; result: { variables: KubeVariable[] } };
}
