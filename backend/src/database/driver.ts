import type { Socket } from "node:net";
import type { DbCell, DbDatabase, DbGrant, DbKind, DbLogin, DbNames, DbObject, DbObjectKind, DbSession, DbTable } from "../../../shared/database.ts";

import type { Inside } from "./outside.ts";
import type { Reads } from "./words.ts";

/** Where to connect to, with everything filled in. Only in memory. */
export interface Address {
  host: string;
  port: number;
  user: string | null;
  password: string | null;
  database: string | null;
  file: string | null;
  encrypt: "no" | "yes" | "checked";
  /** The name the certificate has to be for: through a tunnel `host` is this computer. */
  serverName: string;
  /** `may: "read"`: the session itself is told so, on top of each run. */
  onlyRead: boolean;
  /** Through a tunnel: only sockets made by it are let in. */
  tunnel?: { socket(): Socket; connect(): Promise<Socket> };
}

/** A value as the database wrote it. */
export type Raw = string | null | Uint8Array;
export interface Column {
  name: string;
  type: string;
  numeric: boolean;
}
export interface Answer {
  /** Null = the statement gives no rows. */
  columns: Column[] | null;
  rows: DbCell[][];
  more: boolean;
  changed: number | null;
  notice: string | null;
}
export type TakeAs = Pick<Asked, "limit" | "whole" | "hex" | "room">;
export interface Asked {
  params?: readonly (string | null)[];
  /** Rows to read at most; what comes after isn't fetched. */
  limit?: number;
  /** Letters that may be read at most, together. */
  room?: number;
  /** Nothing is cut: for the app's own questions and one whole cell. */
  whole?: boolean;
  /** Columns whose bytes are given as text (`0x…`), to find the row again. */
  hex?: readonly string[];
  /** Gets all rows in portions instead of keeping them; the next portion waits for it. */
  each?: (columns: Column[], rows: Raw[][]) => Promise<void>;
}

/** One connection to one database, for one statement at a time. */
export interface Session {
  /** How it reads quotes. */
  readonly reads: Reads;
  /** As the database counts its sessions. */
  readonly id: string | null;
  /** The connection is gone. */
  readonly lost: boolean;
  /** Gone because the user stopped what ran: nothing to tell. */
  readonly ended?: boolean;
  /** A transaction is open. */
  readonly open: boolean;
  /** One statement. More than one answer only from a procedure or a batch. */
  run(sql: string, asked?: Asked): Promise<Answer[]>;
  /** `read` = the database refuses changes until it ends. */
  begin(read: boolean): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /** Ends what runs, on the database. */
  stop(): Promise<void>;
  /** Before each run: back to the database it was opened for. */
  settle(): Promise<void>;
  close(): Promise<void>;
}

/** What a kind of database knows about itself. */
export interface Catalog {
  version(s: Session): Promise<string>;
  databases(s: Session): Promise<DbDatabase[]>;
  /** Only names. `first` = the one it is connected to, or the first of the user's own where that is one of the server. */
  databaseNames(s: Session): Promise<{ all: string[]; first: string | null }>;
  /** `first` = the usual one when something is in it, else the login's own or the first with tables. Not there = no schemas. */
  schemaNames?(s: Session): Promise<{ database: string; all: string[]; first: string | null }>;
  /** Only of these schemas, where there are any. */
  objects(s: Session, schemas: readonly string[]): Promise<{ objects: DbObject[]; cut: boolean }>;
  names(s: Session, schemas: readonly string[]): Promise<DbNames>;
  table(s: Session, schema: string | null, name: string): Promise<DbTable>;
  source(s: Session, schema: string | null, name: string, kind: DbObjectKind): Promise<string>;
  logins(s: Session): Promise<{ logins: DbLogin[]; grants: DbGrant[] }>;
  sessions(s: Session, own: ReadonlySet<string>): Promise<DbSession[]>;
  explain(s: Session, sql: string): Promise<string>;
  /** Those of these functions that may do more than give a value. */
  doing(s: Session, functions: readonly string[]): Promise<string[]>;
  /** The views and functions of the user among these names, with their text as far as it may be seen. */
  inside(s: Session, names: readonly string[]): Promise<Inside[]>;
}

export interface Driver {
  kind: DbKind;
  /** "PostgreSQL" */
  name: string;
  port: number;
  connect(at: Address): Promise<Session>;
  catalog: Catalog;
}

/** A mistake the database found, with what it says about the place. */
export class DbError extends Error {
  /** The database's own word for the kind of mistake. */
  readonly code: string;
  readonly hint: string | null;
  /** In the statement, from 0. */
  readonly at: number | null;
  /** The connection is gone, and with it what is known about the statement. */
  readonly lost: boolean;
  /** It wanted to change something and may only read. */
  readonly readOnly: boolean;
  constructor(message: string, { code = "", hint = null, at = null, lost = false, readOnly = false }: { code?: string; hint?: string | null; at?: number | null; lost?: boolean; readOnly?: boolean } = {}) {
    super(message);
    this.name = "DbError";
    this.code = code;
    this.hint = hint;
    this.at = at;
    this.lost = lost;
    this.readOnly = readOnly;
  }
}

export const MAX_CELL = 2_000;
/** Of one answer, in letters. */
export const MAX_ANSWER = 6_000_000;

export function cellOf(raw: Raw, whole = false, hex = false): DbCell {
  if (raw === null) return null;
  if (typeof raw !== "string") return hex ? `0x${Buffer.from(raw).toString("hex")}` : { bytes: raw.length };
  if (whole || raw.length <= MAX_CELL) return raw;
  // Not in the middle of a letter that takes two places. The copy lets go of the long text.
  const end = /[\ud800-\udbff]/.test(raw[MAX_CELL - 1]!) ? MAX_CELL - 1 : MAX_CELL;
  return { cut: Buffer.from(raw.slice(0, end)).toString(), length: raw.length };
}

/** Keeps the first rows of an answer and says when it is enough. */
export class Taker {
  readonly rows: DbCell[][] = [];
  more = false;
  private size = 0;
  private readonly limit: number;
  private readonly room: number;
  private readonly whole: boolean;
  private readonly hex: boolean[];
  constructor(columns: readonly Column[], { limit = Infinity, room = MAX_ANSWER, whole = false, hex = [] }: TakeAs) {
    this.limit = limit;
    this.room = room;
    this.whole = whole;
    this.hex = columns.map((c) => hex.includes(c.name));
  }
  get full(): boolean {
    return this.more;
  }
  take(row: readonly Raw[]): void {
    if (this.more) return;
    if (this.rows.length >= this.limit || (!this.whole && this.size > this.room)) {
      this.more = true;
      return;
    }
    this.rows.push(row.map((raw, i) => cellOf(raw, this.whole, this.hex[i])));
    for (const raw of row) this.size += typeof raw === "string" ? Math.min(raw.length, MAX_CELL) : 8;
  }
}

export type Row = Record<string, string | null>;
/** The app's own question: rows by name, nothing cut. */
export async function ask(s: Session, sql: string, params: readonly (string | null)[] = []): Promise<Row[]> {
  const [answer] = await s.run(sql, { params, whole: true });
  return (answer?.rows ?? []).map((row) => Object.fromEntries(row.map((cell, i) => [answer!.columns![i]!.name, cell as string | null])));
}
/** What is shown while nothing was picked: never one of the server itself, unless it was asked for by name. */
export const firstOf = (all: readonly string[], here: string | null | undefined, system: readonly string[]): string | null => (here && !system.includes(here) ? here : (all.find((n) => !system.includes(n)) ?? here ?? all[0] ?? null));
export const isYes = (value: string | null | undefined): boolean => value === "t" || value === "true" || value === "1" || value === "YES" || value === "Y";
export const numberOf = (value: string | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));
/** Lists come as JSON, the same from every kind. */
export const listOf = (value: string | null | undefined): string[] => (value ? (JSON.parse(value) as (string | null)[]).filter((v): v is string => v !== null) : []);
/** In the order they come. */
export function grouped<T>(items: readonly T[], by: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = by(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
