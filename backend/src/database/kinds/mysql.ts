import type { Connection, FieldPacket } from "mysql2";
import { type Address, type Answer, type Asked, type Column, DbError, type Driver, type Raw, type Session, Taker } from "../driver.ts";
import { wordsOf } from "../words.ts";
import { mysqlCatalog } from "./mysqlCatalog.ts";

const PORTION = 1_000;
/** Column types by their number on the wire. */
const TYPES: Record<number, string> = { 0: "decimal", 1: "tinyint", 2: "smallint", 3: "int", 4: "float", 5: "double", 7: "timestamp", 8: "bigint", 9: "mediumint", 10: "date", 11: "time", 12: "datetime", 13: "year", 15: "varchar", 16: "bit", 245: "json", 246: "decimal", 247: "enum", 248: "set", 249: "tinytext", 250: "mediumtext", 251: "longtext", 252: "text", 253: "varchar", 254: "char", 255: "geometry" };
const NUMERIC = new Set([0, 1, 2, 3, 4, 5, 8, 9, 13, 246]);
const BINARY = 63;
const IN_TRANSACTION = 1;

interface Field extends FieldPacket {
  characterSet?: number;
  columnType?: number;
}
interface MyError extends Error {
  code?: string;
  errno?: number;
  sqlMessage?: string;
  fatal?: boolean;
}
type Header = { affectedRows: number; info?: string; warningStatus?: number; serverStatus?: number };

export const quoteMy = (name: string) => `\`${name.replaceAll("`", "``")}\``;
/** A text in hex can't end early, whatever the quote settings of the database are. */
const literal = (value: string | null) => (value === null ? "NULL" : `_utf8mb4 X'${Buffer.from(value).toString("hex")}'`);

function columnOf(f: Field): Column {
  const n = f.columnType ?? 253;
  const isBytes = f.characterSet === BINARY && n >= 249 && n <= 254;
  const bytes: Record<number, string> = { 249: "tinyblob", 250: "mediumblob", 251: "longblob", 252: "blob", 253: "varbinary", 254: "binary" };
  return { name: f.name, type: (isBytes ? bytes[n] : TYPES[n]) ?? "", numeric: NUMERIC.has(n) };
}
function rawOf(v: Buffer | null, f: Field): Raw {
  if (v === null) return null;
  const n = f.columnType ?? 253;
  if (n === 16) return v.length === 0 ? "0" : BigInt(`0x${v.toString("hex")}`).toString();
  if (n === 255 || (f.characterSet === BINARY && n >= 249 && n <= 254)) return v;
  return v.toString("utf8");
}

class MysqlSession implements Session {
  reads = { kind: "mysql", backslash: true, quotedNames: false } as Session["reads"];
  lost = false;
  open = false;
  private busy = false;
  private stopping: Promise<void> | null = null;
  private fail: ((err: Error) => void) | null = null;
  private readonly at: Address;
  private readonly client: Connection;
  constructor(at: Address, client: Connection) {
    this.at = at;
    this.client = client;
    const gone = () => {
      this.lost = true;
      this.open = false;
      this.fail?.(new DbError("The connection was lost.", { lost: true }));
    };
    client.on("error", gone);
    (client as unknown as { stream: NodeJS.EventEmitter }).stream.on("close", gone);
  }
  get id(): string | null {
    return String((this.client as unknown as { threadId: number | null }).threadId ?? "") || null;
  }

  async run(sql: string, asked: Asked = {}): Promise<Answer[]> {
    await this.stopping;
    try {
      return await this.send(asked.params ? this.fill(sql, asked.params) : sql, asked);
    } finally {
      // Its answer says if a transaction is open.
      if (!asked.whole && !asked.params && !this.lost) await this.send("DO 0", {}).catch(() => {});
    }
  }

  private fill(sql: string, params: readonly (string | null)[]): string {
    let out = "";
    let from = 0;
    let n = 0;
    for (const w of wordsOf(sql, this.reads)) {
      if (w.is !== "param" || w.text !== "?") continue;
      out += sql.slice(from, w.at) + literal(params[n] ?? null);
      n += 1;
      from = w.end;
    }
    return out + sql.slice(from);
  }

  private send(sql: string, asked: Asked): Promise<Answer[]> {
    if (this.lost) return Promise.reject(new DbError("The connection was lost.", { lost: true }));
    this.busy = true;
    return new Promise<Answer[]>((resolve, reject) => {
      this.fail = reject;
      const answers: Answer[] = [];
      let fields: Field[] = [];
      let columns: Column[] = [];
      let taker: Taker | null = null;
      let portion: Raw[][] = [];
      let handing: Promise<void> = Promise.resolve();
      let failed: Error | null = null;
      let enough = false;
      const finish = () => {
        if (taker) answers.push({ columns, rows: taker.rows, more: taker.more, changed: null, notice: null });
        taker = null;
      };
      const hand = () => {
        const rows = portion;
        portion = [];
        this.client.pause();
        handing = handing
          .then(() => (failed ? undefined : asked.each!(columns, rows)))
          .catch((err: Error) => (failed = err))
          .then(() => this.client.resume());
      };
      const query = this.client.query({ sql, rowsAsArray: true, typeCast: (f) => f.buffer() } as Parameters<Connection["query"]>[0] & object) as unknown as NodeJS.EventEmitter;
      query.on("fields", (f: Field[] | undefined) => {
        finish();
        if (!f) return;
        fields = f;
        columns = f.map(columnOf);
        taker = new Taker(columns, asked);
      });
      query.on("result", (row: (Buffer | null)[] | Header) => {
        if (!Array.isArray(row)) {
          this.open = ((row.serverStatus ?? 0) & IN_TRANSACTION) !== 0;
          const changes = /^\s*(?:insert|update|delete|replace|load|with|truncate)\b/i.test(sql) || row.affectedRows > 0;
          answers.push({ columns: null, rows: [], more: false, changed: changes ? row.affectedRows : null, notice: row.warningStatus ? String(row.warningStatus) : null });
          return;
        }
        if (failed || enough) return;
        const raws = row.map((v, i) => rawOf(v, fields[i]!));
        if (asked.each) {
          portion.push(raws);
          if (portion.length === PORTION) hand();
          return;
        }
        taker?.take(raws);
        if (taker?.full && !enough) {
          enough = true;
          // What is still on its way isn't needed: the database stops sending it.
          void this.stop();
        }
      });
      query.on("error", (err: MyError) => (failed ??= err));
      query.on("end", () => {
        if (asked.each && portion.length > 0) hand();
        void handing.then(() => {
          const broken = failed as MyError | null;
          if (broken && !(enough && broken.errno === 1317)) return reject(broken);
          finish();
          resolve(answers);
        });
      });
    })
      .then(async (answers) => {
        for (const a of answers) if (a.notice !== null) a.notice = await this.warnings();
        return answers;
      })
      .catch((err: Error) => {
        throw errorOf(err, sql, this.lost);
      })
      .finally(() => {
        this.busy = false;
        this.fail = null;
      });
  }
  private async warnings(): Promise<string | null> {
    const [found] = await this.send("SHOW WARNINGS LIMIT 10", { whole: true }).catch(() => []);
    return found?.rows.map((r) => String(r[2])).join("\n") || null;
  }

  async begin(read: boolean): Promise<void> {
    await this.run(read ? "START TRANSACTION READ ONLY" : "START TRANSACTION");
  }
  async commit(): Promise<void> {
    await this.run("COMMIT");
  }
  async rollback(): Promise<void> {
    if (!this.lost) await this.run("ROLLBACK");
  }
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      let helper: Connection | undefined;
      try {
        helper = await dial(this.at, 5_000);
        await new Promise<void>((done, fail) => helper!.query(`KILL QUERY ${Number(this.id)}`, (err) => (err && (err as MyError).errno !== 1094 ? fail(err) : done())));
      } catch {
        this.client.destroy();
      } finally {
        helper?.destroy();
      }
    })().finally(() => (this.stopping = null));
    return this.stopping;
  }
  async settle(): Promise<void> {
    if (this.at.database !== null && !this.open) await this.run(`USE ${quoteMy(this.at.database)}`, { whole: true });
    const [modes] = await this.run("SELECT @@sql_mode", { whole: true });
    const mode = String(modes?.rows[0]?.[0] ?? "").split(",");
    this.reads = { kind: "mysql", backslash: !mode.includes("NO_BACKSLASH_ESCAPES"), quotedNames: mode.includes("ANSI_QUOTES") };
  }
  async close(): Promise<void> {
    if (this.lost) return;
    if (this.busy) await this.stop();
    await new Promise<void>((done) => {
      const late = setTimeout(done, 2_000);
      this.client.end(() => (clearTimeout(late), done()));
    });
    this.client.destroy();
    this.lost = true;
  }
}

function errorOf(err: Error, sql: string, lost: boolean): Error {
  if (err instanceof DbError) return err;
  const e = err as MyError;
  if (e.errno === undefined && !lost) return e;
  const message = e.sqlMessage ?? e.message;
  const gone = lost || e.fatal === true || ["PROTOCOL_CONNECTION_LOST", "ECONNRESET", "EPIPE"].includes(e.code ?? "") || e.errno === 1053 || e.errno === 4031;
  if (e.sqlMessage === undefined && gone) return new DbError("The connection was lost.", { lost: true });
  let at: number | null = null;
  const near = /near '([\s\S]*)' at line (\d+)$/.exec(message);
  if (near) {
    const line = Number(near[2]);
    const start = sql.split("\n").slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    const found = near[1] === "" ? sql.length : sql.indexOf(near[1]!, start);
    at = found === -1 ? start : found;
  } else {
    const name = /(?:Unknown column|Table) '(?:[^']*\.)?([^'.]+)'/.exec(message)?.[1];
    const found = name === undefined ? -1 : sql.indexOf(name);
    at = found === -1 ? null : found;
  }
  return new DbError(message, { code: String(e.errno ?? e.code ?? ""), at, lost: gone, readOnly: e.errno === 1792 });
}

async function dial(at: Address, connectTimeout = 15_000): Promise<Connection> {
  const { createConnection } = await import("mysql2");
  const client = createConnection({
    // With a socket of a tunnel this is only the name the certificate has to be for.
    host: at.tunnel && at.serverName ? at.serverName : at.host,
    port: at.port,
    user: at.user ?? "root",
    ...(at.password === null ? {} : { password: at.password }),
    ...(at.database === null ? {} : { database: at.database }),
    ...(at.encrypt === "no" ? {} : { ssl: { rejectUnauthorized: at.encrypt === "checked", verifyIdentity: at.encrypt === "checked" } }),
    ...(at.tunnel === undefined ? {} : { stream: await at.tunnel.connect() }),
    charset: "utf8mb4",
    connectTimeout,
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    multipleStatements: false,
    // A database could ask for any file of this computer.
    flags: ["-LOCAL_FILES"],
    connectAttributes: { program_name: "z7-code" },
  });
  // What goes wrong later is told to the session.
  client.on("error", () => {});
  try {
    await new Promise<void>((done, fail) => client.connect((err) => (err ? fail(err) : done())));
  } catch (err) {
    client.destroy();
    throw errorOf(err as Error, "", false);
  }
  return client;
}

export const mysql: Driver = {
  kind: "mysql",
  name: "MySQL",
  port: 3306,
  catalog: mysqlCatalog,
  async connect(at) {
    const session = new MysqlSession(at, await dial(at));
    try {
      if (at.onlyRead) await session.run("SET SESSION TRANSACTION READ ONLY", { whole: true });
      await session.settle();
    } catch (err) {
      await session.close();
      throw err;
    }
    return session;
  },
};
