import pg from "pg";
import { type Address, type Answer, type Asked, type Column, DbError, type Driver, type Raw, type Session, Taker } from "../driver.ts";
import { postgresCatalog } from "./postgresCatalog.ts";

const CONNECT_MS = 15_000;
/** Rows fetched at a time; the database waits in between, so a long answer never fills the memory. */
const PORTION = 50;
const PORTION_EACH = 1_000;

/** The types of every day by number; others are asked for once. */
const TYPES: Record<number, string> = { 16: "boolean", 17: "bytea", 18: '"char"', 19: "name", 20: "bigint", 21: "smallint", 23: "integer", 25: "text", 26: "oid", 114: "json", 142: "xml", 600: "point", 700: "real", 701: "double precision", 790: "money", 869: "inet", 1007: "integer[]", 1009: "text[]", 1042: "character", 1043: "character varying", 1082: "date", 1083: "time", 1114: "timestamp", 1184: "timestamptz", 1186: "interval", 1266: "timetz", 1700: "numeric", 2950: "uuid", 3802: "jsonb" };
const BYTES = 17;
const NUMERIC = new Set([20, 21, 23, 26, 700, 701, 790, 1700]);

/** The part of pg's connection that a statement of our own talks to. Not in its types. */
interface Wire {
  parse(o: { text: string; name: string; types?: number[] }): void;
  bind(o: { portal: string; statement: string; values: readonly (string | null)[]; binary: boolean; valueMapper: (v: unknown) => unknown }): void;
  describe(o: { type: "P"; name: string }): void;
  execute(o: { portal: string; rows: number }): void;
  flush(): void;
  sync(): void;
  sendCopyFail(message: string): void;
  stream: { destroy(): void };
  on(event: "readyForQuery", fn: (m: { status: string }) => void): void;
}
interface ServerError extends Error {
  severity?: string;
  code?: string;
  hint?: string;
  detail?: string;
  position?: string;
}

/**
 * One statement, sent so that Postgres itself takes no second one, and read in portions. pg calls these methods.
 */
class Take {
  readonly done: Promise<Answer>;
  notices: string[] = [];
  oids: number[] = [];
  private resolve!: (answer: Answer) => void;
  private reject!: (err: Error) => void;
  private columns: Column[] | null = null;
  private taker: Taker | null = null;
  private portion: Raw[][] = [];
  private tag = "";
  private failed: Error | null = null;
  private readonly sql: string;
  private readonly asked: Asked;
  private readonly types: Map<number, string>;

  constructor(sql: string, asked: Asked, types: Map<number, string>) {
    this.sql = sql;
    this.asked = asked;
    this.types = types;
    this.done = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }

  private get size(): number {
    return this.asked.each ? PORTION_EACH : Math.min(PORTION, (this.asked.limit ?? Infinity) + 1);
  }

  submit(wire: Wire): void {
    wire.parse({ text: this.sql, name: "" });
    wire.bind({ portal: "", statement: "", values: this.asked.params ?? [], binary: false, valueMapper: (v) => v });
    wire.describe({ type: "P", name: "" });
    this.next(wire);
  }
  private next(wire: Wire): void {
    wire.execute({ portal: "", rows: this.size });
    wire.flush();
  }
  handleRowDescription({ fields }: { fields: { name: string; dataTypeID: number }[] }): void {
    this.oids = fields.map((f) => f.dataTypeID);
    this.columns = fields.map((f) => ({ name: f.name, type: this.types.get(f.dataTypeID) ?? "", numeric: NUMERIC.has(f.dataTypeID) }));
    this.taker = new Taker(this.columns, this.asked);
  }
  handleDataRow({ fields }: { fields: (string | null)[] }): void {
    const row = fields.map((v, i): Raw => (v !== null && this.oids[i] === BYTES ? Buffer.from(v.slice(2), "hex") : v));
    if (this.asked.each) this.portion.push(row);
    else this.taker?.take(row);
  }
  handlePortalSuspended(wire: Wire): void {
    if (this.failed || this.taker?.full) return wire.sync();
    void this.hand().then(() => (this.failed ? wire.sync() : this.next(wire)));
  }
  private async hand(): Promise<void> {
    if (!this.asked.each || this.portion.length === 0) return;
    const rows = this.portion;
    this.portion = [];
    await this.asked.each(this.columns ?? [], rows).catch((err: Error) => (this.failed = err));
  }
  handleCommandComplete({ text }: { text: string }, wire: Wire): void {
    this.tag = text;
    void this.hand().then(() => wire.sync());
  }
  handleEmptyQuery(wire: Wire): void {
    wire.sync();
  }
  handleCopyInResponse(wire: Wire): void {
    wire.sendCopyFail("not possible here");
  }
  handleCopyData(): void {}
  handleError(err: Error, wire: Wire): void {
    this.failed ??= err;
    // Without it Postgres waits for the end of what we send.
    wire.sync();
  }
  handleReadyForQuery(): void {
    this.end();
  }
  /** pg forgets a statement that failed, so the session says when Postgres is ready again. */
  end(): void {
    if (this.failed) return this.reject(this.failed);
    const changed = /^(?:INSERT \d+|UPDATE|DELETE|MERGE|COPY) (\d+)$/.exec(this.tag)?.[1];
    this.resolve({ columns: this.columns, rows: this.taker?.rows ?? [], more: this.taker?.more ?? false, changed: changed === undefined ? null : Number(changed), notice: this.notices.length === 0 ? null : this.notices.join("\n") });
  }
  break(err: Error): void {
    this.reject(err);
  }
}

class PostgresSession implements Session {
  readonly reads = { kind: "postgres" } as const;
  lost = false;
  private status = "I";
  private current: Take | null = null;
  private stopping: Promise<void> | null = null;
  private readonly types = new Map(Object.entries(TYPES).map(([oid, name]) => [Number(oid), name]));
  private readonly at: Address;
  private readonly client: pg.Client;

  constructor(at: Address, client: pg.Client) {
    this.at = at;
    this.client = client;
    const wire = (client as unknown as { connection: Wire }).connection;
    wire.on("readyForQuery", ({ status }) => {
      this.status = status;
      this.current?.end();
    });
    const gone = () => {
      this.lost = true;
      this.current?.break(new DbError("The connection was lost.", { lost: true }));
    };
    client.on("error", gone);
    client.on("end", gone);
    client.on("notice", (n) => {
      if (this.current && this.current.notices.length < 20 && n.message) this.current.notices.push(n.message.slice(0, 1_000));
    });
  }

  get id(): string | null {
    return String((this.client as unknown as { processID: number | null }).processID ?? "") || null;
  }
  get open(): boolean {
    return this.status !== "I" && !this.lost;
  }

  async run(sql: string, asked: Asked = {}): Promise<Answer[]> {
    await this.stopping;
    if (this.lost) throw new DbError("The connection was lost.", { lost: true });
    const take = new Take(sql, asked, this.types);
    this.current = take;
    try {
      this.client.query(take as unknown as pg.Submittable);
      const answer = await take.done;
      this.current = null;
      const strange = take.oids.filter((oid) => !this.types.has(oid));
      if (strange.length > 0 && answer.columns && this.status !== "E") {
        const [names] = await this.run("SELECT oid::text, format_type(oid, NULL) FROM pg_catalog.pg_type WHERE oid = ANY($1::oid[])", { params: [`{${strange.join(",")}}`], whole: true });
        for (const [oid, name] of names!.rows) this.types.set(Number(oid), String(name));
        answer.columns.forEach((c, i) => (c.type = this.types.get(take.oids[i]!) ?? "unknown"));
      }
      return [answer];
    } catch (err) {
      throw this.lost && !(err instanceof DbError) && (err as ServerError).severity === undefined ? new DbError("The connection was lost.", { lost: true }) : errorOf(err, sql);
    } finally {
      this.current = null;
    }
  }

  async begin(read: boolean): Promise<void> {
    await this.run(read ? "BEGIN READ ONLY" : "BEGIN");
    // Once something was read, Postgres doesn't let a transaction become one that writes.
    if (read) await this.run("SELECT 1");
  }
  async commit(): Promise<void> {
    await this.run("COMMIT");
  }
  async rollback(): Promise<void> {
    if (this.open) await this.run("ROLLBACK");
  }
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      const helper = clientFor(this.at, 5_000);
      helper.on("error", () => {});
      try {
        await helper.connect();
        await helper.query("SELECT pg_catalog.pg_cancel_backend($1)", [this.id]);
      } catch {
        // No room for a second session, or the network is gone.
        this.cut();
      } finally {
        await helper.end().catch(() => {});
      }
    })().finally(() => (this.stopping = null));
    return this.stopping;
  }
  async settle(): Promise<void> {}
  async close(): Promise<void> {
    if (this.lost) return;
    if (this.current) await this.stop();
    const late = setTimeout(() => this.cut(), 2_000);
    await this.client.end().catch(() => {});
    clearTimeout(late);
    this.lost = true;
  }
  private cut(): void {
    (this.client as unknown as { connection: Wire }).connection.stream.destroy();
  }
}

function clientFor(at: Address, connectionTimeoutMillis = CONNECT_MS): pg.Client {
  return new pg.Client({
    host: at.host,
    port: at.port,
    database: at.database ?? "postgres",
    // A function, or pg looks for one in the environment and in ~/.pgpass.
    password: () => at.password ?? "",
    ...(at.user === null ? {} : { user: at.user }),
    ssl: at.encrypt === "no" ? false : { rejectUnauthorized: at.encrypt === "checked", ...(at.serverName ? { servername: at.serverName } : {}) },
    application_name: "z7-code",
    connectionTimeoutMillis,
    keepAlive: true,
    ...(at.tunnel === undefined ? {} : { stream: () => at.tunnel!.socket() }),
  });
}

function errorOf(err: unknown, sql: string): Error {
  if (err instanceof DbError) return err;
  const e = err as ServerError;
  if (e.severity === undefined) return e;
  // It counts letters, a text here counts halves of some.
  const at = e.position === undefined ? null : [...sql].slice(0, Number(e.position) - 1).join("").length;
  return new DbError(e.detail ? `${e.message}\n${e.detail}` : e.message, { code: e.code ?? "", hint: e.hint ?? null, at, lost: e.severity === "FATAL" || e.severity === "PANIC", readOnly: e.code === "25006" });
}

export const postgres: Driver = {
  kind: "postgres",
  name: "PostgreSQL",
  port: 5432,
  catalog: postgresCatalog,
  async connect(at) {
    const client = clientFor(at);
    const session = new PostgresSession(at, client);
    try {
      await client.connect();
      // Without these the app would read quotes in another way than Postgres does.
      await session.run("SELECT set_config('standard_conforming_strings', 'on', false), set_config('client_encoding', 'UTF8', false)");
      if (at.onlyRead) await session.run("SET default_transaction_read_only = on");
    } catch (err) {
      await client.end().catch(() => {});
      throw errorOf(err, "");
    }
    return session;
  },
};
