import { constants, DatabaseSync, type SQLInputValue } from "node:sqlite";
import { type Answer, type Asked, type Column, type Raw, Taker } from "../driver.ts";

// A program of its own: SQLite has no way to break off a long statement, so stopping is ending this. Its journal keeps
// the file whole then.

export type ToChild = { n: number; open: string; onlyRead: boolean } | { n: number; sql: string; asked: Omit<Asked, "each"> & { each: boolean } } | { n: number; guard: boolean } | { n: number; go: boolean };
export type FromChild = { n: number; answer?: Answer; portion?: { columns: Column[]; rows: Raw[][] }; error?: { message: string; code: string; readOnly: boolean }; open: boolean };

const PORTION = 500;
const NUMERIC = /int|real|num|dec|doub|float/i;
/** Also in a transaction that only reads. */
const READS = new Set<number>([constants.SQLITE_SELECT, constants.SQLITE_READ, constants.SQLITE_FUNCTION, constants.SQLITE_RECURSIVE]);
const PRAGMAS = new Set(["table_info", "table_xinfo", "table_list", "index_list", "index_info", "index_xinfo", "foreign_key_list", "foreign_key_check", "integrity_check", "quick_check", "database_list", "compile_options", "function_list", "collation_list", "module_list", "pragma_list", "data_version"]);

let db: DatabaseSync | undefined;
let guarded = false;
let goOn: ((go: boolean) => void) | undefined;

const send = (m: FromChild) => new Promise<void>((done) => process.send!(m, () => done()));

function authorize(action: number, a: string | null, b: string | null): number {
  if (!guarded) return constants.SQLITE_OK;
  if (action === constants.SQLITE_FUNCTION && b?.toLowerCase() === "load_extension") return constants.SQLITE_DENY;
  if (READS.has(action)) return constants.SQLITE_OK;
  if (action === constants.SQLITE_PRAGMA) return PRAGMAS.has((a ?? "").toLowerCase()) || b === null ? constants.SQLITE_OK : constants.SQLITE_DENY;
  return constants.SQLITE_DENY;
}

function rawOf(v: unknown): Raw {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || v instanceof Uint8Array) return v as Raw;
  if (typeof v !== "number") return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return `${v}.0`;
  return Number.isFinite(v) ? String(v) : v > 0 ? "Infinity" : "-Infinity";
}

async function run(n: number, sql: string, asked: Omit<Asked, "each"> & { each: boolean }): Promise<Answer> {
  const statement = db!.prepare(sql);
  const params = [...(asked.params ?? [])] as SQLInputValue[];
  const about = statement.columns();
  if (about.length === 0) {
    const { changes } = statement.run(...params);
    const isChange = /^\s*(?:insert|update|delete|replace|with)\b/i.test(sql.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)+/, ""));
    return { columns: null, rows: [], more: false, changed: isChange ? Number(changes) : null, notice: null };
  }
  const columns: Column[] = about.map((c) => ({ name: c.name, type: c.type ?? "", numeric: NUMERIC.test(c.type ?? "") }));
  statement.setReturnArrays(true);
  statement.setReadBigInts(true);
  const taker = new Taker(columns, asked);
  let portion: Raw[][] = [];
  let first = true;
  const hand = async () => {
    const rows = portion;
    portion = [];
    const answered = new Promise<boolean>((resolve) => (goOn = resolve));
    await send({ n, portion: { columns, rows }, open: db!.isTransaction });
    return answered;
  };
  for (const row of statement.iterate(...params) as unknown as Iterable<unknown[]>) {
    if (first) row.forEach((v, i) => (columns[i]!.numeric ||= columns[i]!.type === "" && (typeof v === "bigint" || typeof v === "number")));
    first = false;
    const raws = row.map(rawOf);
    if (!asked.each) {
      taker.take(raws);
      if (taker.full) break;
      continue;
    }
    portion.push(raws);
    if (portion.length === PORTION && !(await hand())) break;
  }
  if (asked.each && portion.length > 0) await hand();
  return { columns, rows: taker.rows, more: taker.more, changed: null, notice: null };
}

async function handle(m: ToChild): Promise<void> {
  if ("go" in m) return goOn?.(m.go);
  try {
    let answer: Answer | undefined;
    if ("open" in m) {
      db = new DatabaseSync(m.open, { readOnly: m.onlyRead, timeout: 5_000, allowExtension: false });
      db.setAuthorizer(authorize);
      // Reads the file for the first time: says so when it is no database.
      db.prepare("SELECT count(*) FROM sqlite_schema").get();
    } else if ("guard" in m) {
      guarded = false;
      db!.exec(`PRAGMA query_only = ${m.guard ? "ON" : "OFF"}`);
      guarded = m.guard;
    } else answer = await run(m.n, m.sql, m.asked);
    await send({ n: m.n, ...(answer === undefined ? {} : { answer }), open: db!.isTransaction });
  } catch (err) {
    const e = err as Error & { errcode?: number; code?: string };
    const code = e.errcode ?? 0;
    await send({ n: m.n, error: { message: e.message, code: String(code), readOnly: (code & 0xff) === 8 || code === 23 }, open: db?.isTransaction ?? false });
  }
}

process.on("message", (m: ToChild) => void handle(m));
process.on("disconnect", () => process.exit(0));
// Ctrl-C reaches the whole group; the app closes this one itself.
process.on("SIGINT", () => {});
