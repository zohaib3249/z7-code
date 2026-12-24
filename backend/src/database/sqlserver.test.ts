import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { exact, keepExact, SqlServerSession } from "./kinds/sqlserver.ts";

// There is no SQL Server to try it on: this is what tedious is known to hand over, not a proof that a real one works.

const bytes = (hex: string) => Buffer.from(hex.replaceAll(" ", ""), "hex");

test("numbers and times are written exactly as they come over the wire", () => {
  // sign, then the number without its point, the lowest byte first
  assert.equal(exact("DecimalN", Buffer.concat([Buffer.from([1]), le(12345678901234567890123456789012345678n, 16)]), 10), "1234567890123456789012345678.9012345678");
  assert.equal(exact("NumericN", Buffer.concat([Buffer.from([0]), le(5n, 4)]), 2), "-0.05");
  assert.equal(exact("NumericN", Buffer.concat([Buffer.from([0]), le(0n, 4)]), 2), "0.00");
  assert.equal(exact("MoneyN", bytes("ffffffff f0d8ffff"), 0), "-1.0000");
  assert.equal(exact("MoneyN", bytes("ffffff7f ffffffff"), 0), "922337203685477.5807");
  assert.equal(exact("FloatN", bytes("cdcccc3d"), 0), "0.1");
  assert.equal(exact("Date", le(738885n, 3), 0), "2024-01-01");
  assert.equal(exact("Time", le(863_999_999_999n, 5), 7), "23:59:59.9999999");
  assert.equal(exact("DateTime2", Buffer.concat([le(1n, 5), le(738885n, 3)]), 7), "2024-01-01 00:00:00.0000001");
  assert.equal(exact("DateTime2", Buffer.concat([le(0n, 3), le(0n, 3)]), 0), "0001-01-01 00:00:00");
  // Kept in UTC, shown with its own clock: 23:30 UTC + 2 hours is the next day.
  const offset = Buffer.alloc(2);
  offset.writeInt16LE(120);
  assert.equal(exact("DateTimeOffset", Buffer.concat([le(BigInt(23.5 * 3600), 3), le(738884n, 3), offset]), 0), "2024-01-01 01:30:00 +02:00");
  const datetime = Buffer.alloc(8);
  datetime.writeInt32LE(45_290, 0);
  datetime.writeUInt32LE(1, 4);
  assert.equal(exact("DateTimeN", datetime, 0), "2024-01-01 00:00:00.003");
});

test("the driver's own reader hands them on as text", () => {
  keepExact();
  const own = createRequire(createRequire(import.meta.url).resolve("mssql"));
  const { readValue } = own("tedious/lib/value-parser");
  const { typeByName } = own("tedious/lib/data-type") as { typeByName: Record<string, unknown> };
  void typeByName;
  const data = Buffer.concat([Buffer.from([17, 1]), le(90071992547409931234n, 16)]);
  const read = readValue(data, 0, { type: { name: "DecimalN" }, precision: 38, scale: 4 }, { useUTC: true });
  assert.deepEqual([read.value, read.offset], ["9007199254740993.1234", 18]);
  assert.equal(readValue(Buffer.from([0]), 0, { type: { name: "DecimalN" }, precision: 38, scale: 4 }, {}).value, null);
});

/** Says what tedious says, for the statements it knows. */
class FakePool extends EventEmitter {
  sent: string[] = [];
  canceled = 0;
  open = 0;
  request() {
    const pool = this;
    const r = new EventEmitter() as EventEmitter & Record<string, unknown>;
    let stopped = false;
    Object.assign(r, {
      input: () => {}, pause: () => {}, resume: () => {},
      cancel: () => {
        pool.canceled += 1;
        stopped = true;
        queueMicrotask(() => {
          r.emit("error", Object.assign(new Error("Canceled."), { code: "ECANCEL" }));
          r.emit("done");
        });
      },
      query: (sql: string) => (r.batch as (s: string) => unknown)(sql),
      batch: (sql: string) => {
        pool.sent.push(sql);
        queueMicrotask(() => {
          const rows = (name: string, type: string, values: unknown[]) => {
            r.emit("recordset", [{ name, type: { declaration: type } }]);
            for (const v of values) if (!stopped) r.emit("row", [v]);
          };
          if (sql === "BEGIN TRANSACTION") pool.open += 1;
          if (sql.includes("ROLLBACK")) pool.open = 0;
          if (sql.includes("@@TRANCOUNT") && sql.startsWith("SELECT")) rows("", "int", [pool.open]);
          else if (sql === "many") rows("n", "bigint", Array.from({ length: 5_000 }, (_, i) => String(i)));
          else if (sql === "two") (rows("a", "decimal", ["1.10"]), r.emit("rowsaffected", 1), rows("b", "nvarchar", ["x", null, Buffer.from([1])]), r.emit("rowsaffected", 3), r.emit("rowsaffected", 7));
          else if (sql === "wait") return;
          else if (sql.includes("nope")) r.emit("error", Object.assign(new Error("Invalid column name 'nope'."), { code: "EREQUEST", number: 207, lineNumber: 2 }));
          else if (sql === "gone") r.emit("error", Object.assign(new Error("socket hang up"), { code: "ESOCKET" }));
          if (!stopped) r.emit("done");
        });
        return Promise.resolve();
      },
    });
    return r;
  }
  async close() {}
}
const session = () => {
  const pool = new FakePool();
  return { pool, s: new SqlServerSession({ host: "h", port: 1, user: null, password: null, database: "a]b", file: null, encrypt: "yes", serverName: "", onlyRead: false }, pool as never) };
};

test("against a fake driver: several answers, a limit, a stop, mistakes and transactions", async () => {
  const { pool, s } = session();
  assert.deepEqual((await s.run("two")).map((a) => [a.columns?.[0]?.type ?? null, a.rows, a.changed]), [["decimal", [["1.10"]], null], ["nvarchar", [["x"], [null], [{ bytes: 1 }]], null], [null, [], 7]]);
  const [many] = await s.run("many", { limit: 10 });
  assert.deepEqual([many!.rows.length, many!.more, pool.canceled], [10, true, 1]);
  await s.settle();
  assert.equal(pool.sent.at(-1), "USE [a]]b]");
  await assert.rejects(s.run("select 1,\n  nope"), (err: { at: number; code: string }) => err.at === 12 && err.code === "207");
  await s.begin();
  assert.equal(s.open, true);
  await s.rollback();
  assert.equal(s.open, false);
  const waiting = s.run("wait");
  setTimeout(() => void s.stop(), 20);
  await assert.rejects(waiting, /Stopped/);
  await assert.rejects(s.run("gone"), (err: { lost: boolean }) => err.lost);
  assert.equal(s.lost, true);
});

function le(value: bigint, size: number): Buffer {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) b[i] = Number((value >> BigInt(8 * i)) & 0xffn);
  return b;
}
