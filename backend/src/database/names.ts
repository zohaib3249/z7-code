import type { DbKind } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import type { Reads } from "./words.ts";

/** A name in quotes, as this kind of database writes them. Any letter may be in it. */
export function quote(kind: DbKind, name: string): string {
  if (name === "" || name.length > 300 || name.includes("\0")) throw new AppError("bad_request", "A name is missing or too long. Write a shorter one.");
  if (kind === "mysql") return `\`${name.replaceAll("`", "``")}\``;
  if (kind === "sqlserver") return `[${name.replaceAll("]", "]]")}]`;
  return `"${name.replaceAll('"', '""')}"`;
}
export const fullName = (kind: DbKind, schema: string | null, name: string) => `${schema === null ? "" : `${quote(kind, schema)}.`}${quote(kind, name)}`;

/** A value to stand in a statement: for what is shown, and where a database takes no parameter. */
export function literal({ kind, backslash = true }: Reads, value: string | null): string {
  if (value === null) return "NULL";
  if (value.includes("\0")) throw new AppError("bad_request", "This text holds a letter that a database can't keep. Remove it and try again.");
  const text = value.replaceAll("'", "''");
  if (kind === "mysql" && backslash) return `'${text.replaceAll("\\", "\\\\")}'`;
  return `${kind === "sqlserver" && /[^\x20-\x7e\s]/.test(value) ? "N" : ""}'${text}'`;
}

export const isBytes = (type: string) => /^(?:bytea|blob|tinyblob|mediumblob|longblob|varbinary|binary|image|rowversion|timestamp$)/i.test(type) && !/^timestamp/i.test(type);

/** The `n`th value of a statement, for a column of this type. Bytes are written as `0x…`. */
export function param(kind: DbKind, n: number, type: string, value: string | null): { sql: string; value: string | null } {
  const mark = kind === "postgres" ? `$${n}` : kind === "sqlserver" ? `@p${n}` : "?";
  const hex = value !== null && isBytes(type) && /^0x(?:[0-9a-f]{2})*$/i.test(value) ? value.slice(2) : null;
  if (hex !== null) {
    if (kind === "postgres") return { sql: mark, value: `\\x${hex}` };
    if (kind === "sqlserver") return { sql: `CONVERT(varbinary(max), ${mark}, 1)`, value };
    return { sql: `unhex(${mark})`, value: hex };
  }
  // MySQL takes a text for a bit as its letters, not as a number.
  if (kind === "mysql" && /^bit/i.test(type) && value !== null) return { sql: `CAST(${mark} AS UNSIGNED)`, value };
  return { sql: mark, value };
}

const HIDDEN = "'••••••'";
/** Statements of others and errors can hold a password: `PASSWORD '…'`, `IDENTIFIED BY '…'`. */
export function hidePasswords(sql: string): string {
  return sql
    .replace(/(\b(?:password|identified(?:\s+with\s+\S+)?\s+(?:by|as))\b\s*(?:=|\(|\s)?\s*(?:N|E|0x)?)(?:'(?:[^'\\]|''|\\.)*'?|"(?:[^"\\]|""|\\.)*"?|[0-9a-f]{16,})/gi, `$1${HIDDEN}`)
    .replace(/(\b(?:password|pwd)\s*=\s*)[^\s'";,)•]+/gi, "$1••••••")
    .replace(/(:\/\/[^\s:/@]+:)[^\s@]+@/g, "$1••••••@");
}
/** Whether it may be kept in the history. When in doubt it isn't. */
export function holdsPassword(sql: string, reads: boolean): boolean {
  if (hidePasswords(sql) !== sql) return true;
  return !reads && /passw|\bpwd\b|identified|secret|credential|api_?key|access_?key/i.test(sql);
}
