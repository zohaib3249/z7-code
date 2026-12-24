import type { DbKind } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import { DbError } from "./driver.ts";
import { hidePasswords } from "./names.ts";

export interface Plain {
  message: string;
  hint: string | null;
}
type Words = readonly [message: string, hint: string];

const READ_ONLY: Words = ["This connection may only read, so nothing was changed.", "To change something, open the connection's settings and set it to ask before each change."];
const RIGHTS: Words = ["This login may not do that.", "Ask somebody who manages the database for the right, or connect with another login."];
const SIGN_IN: Words = ["The database doesn't accept this user and password.", "Check both in the connection's settings and connect again."];
const NO_DATABASE: Words = ["There is no database with this name.", "Check its name in the connection's settings, or choose one from the list."];
const FULL: Words = ["The database has no room for one more connection.", "Close connections that nobody needs, or try again later."];
const NO_TABLE: Words = ["There is no table with this name.", "Check how it is written. A name with capitals or spaces needs quotes, and one from another schema the schema in front."];
const NO_COLUMN: Words = ["There is no column with this name.", "Check how it is written. A name with capitals or spaces needs quotes."];
const NO_FUNCTION: Words = ["There is no function that fits.", "Check its name, and how many values it gets and of which type."];
const SYNTAX: Words = ["This can't be read as SQL.", "Look at the marked place and just before it: often a comma, a bracket or a quote is missing."];
const TWICE: Words = ["This value is there already, and it may be there only once.", "Use another value, or change the row that has it."];
const POINTS: Words = ["Other rows depend on this, or the row it points to isn't there.", "Change or remove those rows first, or add the missing one."];
const EMPTY: Words = ["A column that needs a value has none.", "Fill it in and try again."];
const CHECK: Words = ["The table has a rule that this value breaks.", "Look at the rules of the table to see what is allowed."];
const TYPE: Words = ["A value doesn't fit the type of its column.", "Write it the way the column needs it, like 2026-01-31 for a date."];
const LONG: Words = ["A value is too long or too large for its column.", "Shorten it, or make the column larger."];
const CLASH: Words = ["Another session was changing the same rows, so the database undid this.", "Run it again."];
const LOCKED: Words = ["Another session holds what this needs.", "Wait a moment and try again, or look under Sessions who holds it."];
const BROKEN: Words = ["An earlier statement in this transaction failed, so the database takes no more.", "Run ROLLBACK, then start again."];
const USED: Words = ["Something else in the database still uses this.", "Remove that first, or remove both with CASCADE."];
const DISK: Words = ["The database has no room left on its disk.", "Somebody has to make room on its computer. Until then it can't keep changes."];

const CODES: Record<Exclude<DbKind, "sqlite">, Record<string, Words>> = {
  postgres: { "28P01": SIGN_IN, "28000": SIGN_IN, "3D000": NO_DATABASE, "53300": FULL, "42501": RIGHTS, "42P01": NO_TABLE, "42703": NO_COLUMN, "42883": NO_FUNCTION, "42601": SYNTAX, "23505": TWICE, "23503": POINTS, "23502": EMPTY, "23514": CHECK, "22P02": TYPE, "22007": TYPE, "22008": TYPE, "42804": TYPE, "22003": LONG, "22001": LONG, "40P01": CLASH, "40001": CLASH, "55P03": LOCKED, "55006": LOCKED, "25P02": BROKEN, "2BP01": USED, "53100": DISK, "25006": READ_ONLY },
  mysql: { "1045": SIGN_IN, "1044": RIGHTS, "1142": RIGHTS, "1143": RIGHTS, "1227": RIGHTS, "1370": RIGHTS, "1049": NO_DATABASE, "1040": FULL, "1203": FULL, "1146": NO_TABLE, "1051": NO_TABLE, "1054": NO_COLUMN, "1305": NO_FUNCTION, "1064": SYNTAX, "1062": TWICE, "1451": POINTS, "1452": POINTS, "1048": EMPTY, "1364": EMPTY, "3819": CHECK, "1366": TYPE, "1292": TYPE, "1264": LONG, "1406": LONG, "1213": CLASH, "1205": LOCKED, "1792": READ_ONLY, "1021": DISK, "1114": DISK, "1046": ["No database is chosen.", "Choose one from the list on the left and run it again."] },
  sqlserver: { "18456": SIGN_IN, "4060": NO_DATABASE, "911": NO_DATABASE, "229": RIGHTS, "230": RIGHTS, "262": RIGHTS, "297": RIGHTS, "300": RIGHTS, "15247": RIGHTS, "208": NO_TABLE, "207": NO_COLUMN, "195": NO_FUNCTION, "2812": NO_FUNCTION, "102": SYNTAX, "105": SYNTAX, "156": SYNTAX, "2627": TWICE, "2601": TWICE, "547": POINTS, "515": EMPTY, "245": TYPE, "241": TYPE, "8114": TYPE, "8115": LONG, "2628": LONG, "8152": LONG, "1205": CLASH, "1222": LOCKED, "3930": BROKEN, "3726": USED, "1105": DISK },
};
const LITE: readonly (readonly [RegExp, Words])[] = [
  [/no such table/, NO_TABLE],
  [/no such column|has no column/, NO_COLUMN],
  [/no such function|wrong number of arguments/, NO_FUNCTION],
  [/syntax error|incomplete input|unrecognized token/, SYNTAX],
  [/UNIQUE constraint/, TWICE],
  [/FOREIGN KEY constraint/, POINTS],
  [/NOT NULL constraint/, EMPTY],
  [/CHECK constraint/, CHECK],
  [/cannot store|datatype mismatch/, TYPE],
  [/database (?:table )?is locked/, ["Another program is writing to this file.", "Wait until it is done and try again, or close it."]],
  [/readonly|read-only|not authorized/, READ_ONLY],
  [/not a database/, ["This file is no SQLite database, or it is encrypted.", "Choose another file."]],
  [/malformed|corrupt/, ["This file is damaged.", "Put it back from a backup. Copy it first if there is none."]],
  [/disk is full/, DISK],
];

const NETWORK: readonly (readonly [RegExp, Words])[] = [
  [/ECONNREFUSED/, ["Nothing answers at this address and port.", "Check both, and that the database runs."]],
  [/ENOTFOUND|EAI_AGAIN/, ["There is no computer with this name.", "Check how the address is written. Some names are only known inside a VPN."]],
  [/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ETIMEOUT|timeout|timed out/i, ["The database did not answer in time.", "Check the address and port. Often a VPN is off, or the network lets nobody in from here."]],
  [/SELF_SIGNED|self.signed|UNABLE_TO|unable to (?:verify|get)|CERT_|ALTNAME|certificate/i, ["The certificate of the database can't be checked from this computer.", "If you trust this network, choose Automatic under Encrypted in the connection's settings."]],
  [/does not support (?:SSL|secure)|not support encryption|did not negotiate encryption/i, ["This database can't encrypt the connection.", "Choose Automatic under Encrypted in the connection's settings. It then connects without, so do that only in a network you trust."]],
  [/no encryption|require_secure_transport|SSL off|insecure transport|requires encryption/i, ["This database only takes encrypted connections from here.", "Choose Automatic under Encrypted in the connection's settings."]],
  [/pg_hba/, ["This database lets nobody in from here with this user.", "Ask somebody who manages it to allow this computer, or go through a pod."]],
  [/Packets? out of order|SSL routines|wrong version|Invalid (?:TDS|packet)|unexpected/i, ["Something else than this kind of database answers there.", "Check the kind of database and the port."]],
];

/** What went wrong, for the user: plain words first, then the database's own for a mistake in SQL. `secrets` never show up in it. */
export function plainOf(kind: DbKind, name: string, err: unknown, secrets: readonly string[] = []): Plain {
  if (err instanceof AppError) return { message: clean(err.message, secrets), hint: null };
  const text = clean(textOf(err), secrets);
  if (err instanceof DbError) {
    if (err.code === "stopped" || err.code === "57014" || (kind === "mysql" && (err.code === "1317" || err.code === "3024"))) return { message: "Stopped.", hint: null };
    if (err.lost && err.message === "The connection was lost.") return { message: "The connection to the database was lost.", hint: "It connects again with the next statement." };
    const words = NETWORK.slice(5, 7).find(([like]) => like.test(text))?.[1] ?? (kind === "sqlite" ? LITE.find(([like]) => like.test(text))?.[1] : CODES[kind][err.code]);
    const own = err.hint === null ? null : clean(err.hint, secrets);
    if (!words) return { message: text, hint: own };
    return { message: `${words[0]} ${name} says: ${text}`, hint: own ?? words[1] };
  }
  const words = NETWORK.find(([like]) => like.test(`${(err as { code?: string } | null)?.code ?? ""} ${text}`))?.[1];
  // No `at …` lines, no names of our files.
  return words ? { message: words[0], hint: words[1] } : { message: "Something went wrong between the app and the database.", hint: `Try again. ${name} or its connection said: ${text.split("\n")[0]!.slice(0, 300)}` };
}
/** The same, to be thrown. */
export function failureOf(kind: DbKind, name: string, err: unknown, secrets: readonly string[] = []): AppError {
  if (err instanceof AppError) return new AppError(err.code, clean(err.message, secrets));
  const { message, hint } = plainOf(kind, name, err, secrets);
  return new AppError("conflict", hint === null ? message : `${message} ${hint}`);
}

const textOf = (err: unknown): string => {
  const e = err as { message?: string; errors?: { message?: string }[]; code?: string } | null;
  // One name with several addresses gives several errors in one.
  return e?.message || e?.errors?.[0]?.message || e?.code || "no reason";
};
export function clean(text: string, secrets: readonly string[]): string {
  let out = hidePasswords(text);
  for (const secret of secrets) if (secret.length > 2) out = out.replaceAll(secret, "••••••");
  return out;
}
