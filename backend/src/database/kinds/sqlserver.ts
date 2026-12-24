import { createRequire } from "node:module";
import type { ConnectionPool, Request } from "mssql";
import { type Address, type Answer, type Asked, type Column, DbError, type Driver, type Raw, type Session, Taker } from "../driver.ts";
import { sqlserverCatalog } from "./sqlserverCatalog.ts";

const PORTION = 1_000;
const NUMERIC = /^(?:big|small|tiny)?int$|^(?:decimal|numeric|float|real|money|smallmoney)$/i;

export const quoteMs = (name: string) => `[${name.replaceAll("]", "]]")}]`;

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (days: number, from: number) => {
  const d = new Date(from + days * 86_400_000);
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
};
const ZERO = -62_135_596_800_000;
const Y1900 = -2_208_988_800_000;
const clock = (units: bigint, scale: number) => {
  const per = 10n ** BigInt(scale);
  const s = Number(units / per);
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${scale === 0 ? "" : `.${String(units % per).padStart(scale, "0")}`}`;
};
const small = (b: Buffer) => b.reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
function decimal(units: bigint, negative: boolean, scale: number): string {
  const digits = String(units).padStart(scale + 1, "0");
  return `${negative && units !== 0n ? "-" : ""}${scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`}`;
}
/** The shortest text that is this 4-byte number again. */
function short(n: number): string {
  for (let p = 1; p < 10; p += 1) if (Math.fround(Number(n.toPrecision(p))) === n) return String(Number(n.toPrecision(p)));
  return String(n);
}

/** Numbers and times exactly as they come over the wire; the driver itself rounds them. Null = it does this one well. */
export function exact(type: string, data: Buffer, scale: number): string | null {
  switch (type) {
    case "NumericN":
    case "DecimalN":
      return decimal(small(data.subarray(1)), data[0] === 0, scale);
    case "Money":
    case "SmallMoney":
    case "MoneyN": {
      const units = data.length === 4 ? BigInt(data.readInt32LE(0)) : (BigInt(data.readInt32LE(0)) << 32n) + BigInt(data.readUInt32LE(4));
      return decimal(units < 0n ? -units : units, units < 0n, 4);
    }
    case "Real":
    case "FloatN":
      return data.length === 4 ? short(data.readFloatLE(0)) : String(data.readDoubleLE(0));
    case "DateTime":
    case "SmallDateTime":
    case "DateTimeN": {
      if (data.length === 4) return `${dayOf(data.readUInt16LE(0), Y1900)} ${clock(BigInt(data.readUInt16LE(2)) * 60n, 0)}`;
      return `${dayOf(data.readInt32LE(0), Y1900)} ${clock(BigInt(Math.round((data.readUInt32LE(4) * 10) / 3)), 3)}`;
    }
    case "Date":
      return dayOf(Number(small(data)), ZERO);
    case "Time":
      return clock(small(data), scale);
    case "DateTime2":
      return `${dayOf(Number(small(data.subarray(-3))), ZERO)} ${clock(small(data.subarray(0, -3)), scale)}`;
    case "DateTimeOffset": {
      const minutes = data.readInt16LE(data.length - 2);
      const per = 10n ** BigInt(scale);
      const all = small(data.subarray(-5, -2)) * 86_400n * per + small(data.subarray(0, -5)) + BigInt(minutes) * 60n * per;
      const away = Math.abs(minutes);
      return `${dayOf(Number(all / (86_400n * per)), ZERO)} ${clock(all % (86_400n * per), scale)} ${minutes < 0 ? "-" : "+"}${two(Math.floor(away / 60))}:${two(away % 60)}`;
    }
  }
  return null;
}
const FIXED: Record<string, number> = { Money: 8, SmallMoney: 4, Real: 4, DateTime: 8, SmallDateTime: 4 };
const WITH_LENGTH = new Set(["NumericN", "DecimalN", "MoneyN", "FloatN", "DateTimeN", "Date", "Time", "DateTime2", "DateTimeOffset"]);

let patched = false;
/** tedious turns decimals into JavaScript numbers and has no setting for it. */
export function keepExact(): void {
  if (patched) return;
  const own = createRequire(createRequire(import.meta.url).resolve("mssql"));
  type Metadata = { type: { name: string }; scale?: number };
  const parser = own("tedious/lib/value-parser") as { readValue: (buf: Buffer, offset: number, metadata: Metadata, options: unknown) => { value: unknown; offset: number } };
  const read = parser.readValue;
  parser.readValue = (buf, offset, metadata, options) => {
    // First, so that it says when a part is still on its way.
    const result = read(buf, offset, metadata, options);
    if (result.value === null) return result;
    const { name } = metadata.type;
    const from = WITH_LENGTH.has(name) ? offset + 1 : FIXED[name] === undefined ? -1 : offset;
    if (from !== -1) result.value = exact(name, buf.subarray(from, result.offset), metadata.scale ?? 7) ?? result.value;
    return result;
  };
  patched = true;
}

function rawOf(v: unknown): Raw {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || v instanceof Uint8Array) return v as Raw;
  if (typeof v === "boolean") return v ? "1" : "0";
  if (v instanceof Date) return v.toISOString().replace("T", " ").replace("Z", "");
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

interface MsError extends Error {
  code?: string;
  number?: number;
  lineNumber?: number;
  originalError?: Error;
}

export class SqlServerSession implements Session {
  readonly reads = { kind: "sqlserver" } as const;
  lost = false;
  open = false;
  id: string | null = null;
  private request: Request | null = null;
  private stopping = false;
  private readonly at: Address;
  private readonly pool: ConnectionPool;
  constructor(at: Address, pool: ConnectionPool) {
    this.at = at;
    this.pool = pool;
    pool.on("error", () => (this.lost = true));
  }

  async run(sql: string, asked: Asked = {}): Promise<Answer[]> {
    try {
      return await this.send(sql, asked);
    } finally {
      if (!asked.whole && !asked.params && !this.lost) {
        const [count] = await this.send("SELECT @@TRANCOUNT", { whole: true }).catch(() => []);
        this.open = Number(count?.rows[0]?.[0] ?? 0) > 0;
      }
    }
  }
  private send(sql: string, asked: Asked): Promise<Answer[]> {
    if (this.lost) return Promise.reject(new DbError("The connection was lost.", { lost: true }));
    return new Promise<Answer[]>((resolve, reject) => {
      const request = this.pool.request();
      this.request = request;
      request.stream = true;
      (request as unknown as { arrayRowMode: boolean }).arrayRowMode = true;
      asked.params?.forEach((value, i) => request.input(`p${i + 1}`, value));
      const answers: Answer[] = [];
      const notices: string[] = [];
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
        request.pause();
        handing = handing
          .then(() => (failed ? undefined : asked.each!(columns, rows)))
          .catch((err: Error) => {
            failed = err;
            request.cancel();
          })
          .then(() => void request.resume());
      };
      request.on("recordset", (found: { name: string; type: unknown }[]) => {
        finish();
        columns = Object.values(found).map((c) => {
          const type = c.type as { declaration?: string; name?: string } | undefined;
          const name = (type?.declaration ?? type?.name ?? "").toLowerCase();
          return { name: c.name, type: name, numeric: NUMERIC.test(name) };
        });
        taker = new Taker(columns, asked);
      });
      request.on("row", (row: unknown[]) => {
        if (failed || enough) return;
        const raws = row.map(rawOf);
        if (asked.each) {
          portion.push(raws);
          if (portion.length === PORTION) hand();
          return;
        }
        taker?.take(raws);
        if (taker?.full) {
          enough = true;
          request.cancel();
        }
      });
      request.on("rowsaffected", (count: number) => {
        if (taker) finish();
        else answers.push({ columns: null, rows: [], more: false, changed: count, notice: null });
      });
      request.on("info", (m: { message: string }) => notices.length < 20 && notices.push(m.message.slice(0, 1_000)));
      request.on("error", (err: MsError) => {
        if (!(enough && err.code === "ECANCEL")) failed ??= err;
      });
      request.on("done", () => {
        if (asked.each && portion.length > 0) hand();
        void handing.then(() => {
          this.request = null;
          if (failed) return reject(this.errorOf(failed, sql));
          finish();
          if (answers.length === 0) answers.push({ columns: null, rows: [], more: false, changed: null, notice: null });
          if (notices.length > 0) answers.at(-1)!.notice = notices.join("\n");
          resolve(answers);
        });
      });
      // As one batch, so that a transaction and variables of the session stay; with values it has to be a call.
      const sent = asked.params ? request.query(sql) : request.batch(sql);
      void Promise.resolve(sent).catch(() => {});
    });
  }
  private errorOf(err: Error, sql: string): Error {
    const e = err as MsError;
    if (err instanceof DbError) return err;
    if (e.code === "ECANCEL" && this.stopping) return new DbError("Stopped.", { code: "stopped" });
    if (["ESOCKET", "ECONNCLOSED", "ENOTOPEN", "ECONNRESET"].includes(e.code ?? "")) {
      this.lost = true;
      return new DbError("The connection was lost.", { lost: true });
    }
    if (e.code !== "EREQUEST") return e;
    const line = e.lineNumber ?? 0;
    const start = line > 1 ? sql.split("\n").slice(0, line - 1).join("\n").length + 1 : 0;
    const word = /(?:near(?: the keyword)?|column name|object name) '([^']+)'/.exec(e.message)?.[1]?.split(".").at(-1);
    const found = word === undefined ? -1 : sql.indexOf(word, start);
    return new DbError(e.message, { code: String(e.number ?? ""), at: found !== -1 ? found : line > 0 ? start : null });
  }

  async begin(): Promise<void> {
    await this.run("BEGIN TRANSACTION");
  }
  async commit(): Promise<void> {
    await this.run("COMMIT TRANSACTION");
  }
  async rollback(): Promise<void> {
    if (!this.lost) await this.run("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION");
  }
  async stop(): Promise<void> {
    this.stopping = true;
    this.request?.cancel();
    this.stopping = this.request !== null;
  }
  async settle(): Promise<void> {
    this.stopping = false;
    if (this.at.database !== null && !this.open) await this.send(`USE ${quoteMs(this.at.database)}`, {});
  }
  async close(): Promise<void> {
    this.request?.cancel();
    this.lost = true;
    await this.pool.close().catch(() => {});
  }
}

export const sqlserver: Driver = {
  kind: "sqlserver",
  name: "SQL Server",
  port: 1433,
  catalog: sqlserverCatalog,
  async connect(at) {
    const { default: mssql } = await import("mssql");
    keepExact();
    const pool = new mssql.ConnectionPool({
      server: at.host,
      port: at.port,
      user: at.user ?? "",
      password: at.password ?? "",
      ...(at.database === null ? {} : { database: at.database }),
      connectionTimeout: 15_000,
      requestTimeout: 0,
      // One session, so a transaction stays with it.
      pool: { max: 1, min: 1, idleTimeoutMillis: 2_000_000_000 },
      options: {
        encrypt: at.encrypt !== "no",
        trustServerCertificate: at.encrypt !== "checked",
        appName: "z7-code",
        useUTC: true,
        enableArithAbort: true,
        ...(at.serverName ? { serverName: at.serverName } : {}),
        ...(at.tunnel === undefined ? {} : { connector: () => at.tunnel!.connect() }),
      } as object,
    });
    const session = new SqlServerSession(at, pool);
    try {
      await pool.connect();
      const [who] = await session.run("SELECT @@SPID", { whole: true });
      session.id = String(who?.rows[0]?.[0] ?? "") || null;
    } catch (err) {
      await session.close();
      throw err;
    }
    return session;
  },
};
