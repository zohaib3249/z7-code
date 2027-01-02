import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, type Dirent, linkSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import type { DbKind } from "../../../shared/database.ts";
import { AppError } from "../lib/errors.ts";
import { CsvReader, csvField, type Field, plainField } from "./csv.ts";
import type { Column, Raw } from "./driver.ts";
import { isSqlite } from "./kinds/sqlite.ts";
import { literal, quote } from "./names.ts";

const MAX_LISTED = 2_000;
const no = (text: string) => new AppError("bad_request", text);

/** Folders and the files of one kind in a folder. */
export function filesIn(path: string | null, like: "sqlite" | "csv") {
  const at = resolve(path ?? homedir());
  let found: Dirent[];
  try {
    found = readdirSync(at, { withFileTypes: true });
  } catch {
    throw new AppError("not_found", "This folder can't be opened. It is gone, or macOS doesn't let the app in. Choose another one.");
  }
  const folders: { name: string; path: string }[] = [];
  const files: { name: string; path: string; bytes: number }[] = [];
  const ends = like === "csv" ? /\.(?:csv|tsv|txt)$/i : /\.(?:db|db3|sqlite|sqlite3|s3db|sl3)$/i;
  for (const entry of found.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const full = join(at, entry.name);
    const stat = statSync(full, { throwIfNoEntry: false });
    if (stat?.isDirectory() && folders.length < MAX_LISTED) folders.push({ name: entry.name, path: full });
    // Also one without an ending, when it begins like a database.
    else if (stat?.isFile() && files.length < MAX_LISTED && (ends.test(entry.name) || (like === "sqlite" && extname(entry.name) === "" && stat.size > 0 && isSqlite(full)))) files.push({ name: entry.name, path: full, bytes: stat.size });
  }
  return { path: at, parent: dirname(at) === at ? null : dirname(at), folders, files };
}

export type As = "csv" | "json" | "sql";

const PART = ".z7-part";
/** Half files of an app that ended in the middle. */
function sweep(folder: string): void {
  try {
    for (const name of readdirSync(folder)) {
      const pid = name.startsWith(".") && name.endsWith(PART) ? Number(/-(\d+)-[0-9a-f]+\.z7-part$/.exec(name)?.[1]) : Number.NaN;
      if (pid > 0 && !isRunning(pid)) rmSync(join(folder, name), { force: true });
    }
  } catch {
    // Writing the file tells what is wrong with the folder.
  }
}
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Writes rows into a new file in Downloads. Under another name until it is whole; nothing there is overwritten. */
export class ExportFile {
  rows = 0;
  private readonly part: string;
  private readonly out;
  private failed: Error | null = null;
  private readonly folder: string;
  private readonly title: string;
  private readonly as: As;
  private readonly kind: DbKind;

  constructor({ folder, title, as, kind }: { folder: string; title: string; as: As; kind: DbKind }) {
    this.folder = folder;
    this.title = title.replace(/[^\p{L}\p{N} _.-]+/gu, "_").replace(/^\.+/, "").slice(0, 80) || "rows";
    this.as = as;
    this.kind = kind;
    sweep(folder);
    this.part = join(folder, `.${this.title}-${process.pid}-${randomUUID().slice(0, 8)}${PART}`);
    this.out = createWriteStream(this.part, { flags: "wx", mode: 0o600 });
    this.out.on("error", (err) => (this.failed = err));
  }

  async write(columns: readonly Column[], rows: readonly Raw[][]): Promise<void> {
    let text = "";
    if (this.rows === 0) text += this.head(columns);
    for (const row of rows) {
      text += this.line(columns, row, this.rows === 0);
      this.rows += 1;
      if (text.length > 1_000_000) {
        await this.put(text);
        text = "";
      }
    }
    await this.put(text);
  }
  private async put(text: string): Promise<void> {
    if (this.failed) throw this.problem();
    // Waits for the disk, so rows don't pile up.
    if (!this.out.write(text))
      await new Promise<void>((done) => {
        const go = () => {
          this.out.off("drain", go).off("close", go);
          done();
        };
        this.out.on("drain", go).on("close", go);
      });
    if (this.failed) throw this.problem();
  }
  private problem(): AppError {
    const full = (this.failed as NodeJS.ErrnoException).code === "ENOSPC";
    return new AppError("conflict", full ? "The disk of this computer is full, so the file was not made. Make room and try again." : "The file can't be written into your Downloads folder. Check that macOS lets the app use it (System Settings, Privacy, Files and Folders), then try again.");
  }
  private head(columns: readonly Column[]): string {
    if (this.as === "csv") return `﻿${columns.map((c) => csvField(c.name)).join(",")}\r\n`;
    return this.as === "json" ? "[" : "";
  }
  private line(columns: readonly Column[], row: readonly Raw[], first: boolean): string {
    if (this.as === "csv") return `${row.map((v) => csvField(typeof v === "string" || v === null ? v : hex(v))).join(",")}\r\n`;
    if (this.as === "json") {
      const names = columns.map((c, i) => (columns.findIndex((o) => o.name === c.name) === i ? c.name : `${c.name}_${i + 1}`));
      // A number goes in with all its digits, as it is.
      return `${first ? "" : ","}\n{${row.map((v, i) => `${JSON.stringify(names[i])}:${v === null ? "null" : typeof v !== "string" ? JSON.stringify(hex(v)) : columns[i]!.numeric && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v) ? v : JSON.stringify(v)}`).join(",")}}`;
    }
    const value = (v: Raw) => (v === null || typeof v === "string" ? literal({ kind: this.kind }, v) : this.kind === "postgres" ? `'\\x${Buffer.from(v).toString("hex")}'` : this.kind === "sqlserver" ? hex(v) : `X'${Buffer.from(v).toString("hex")}'`);
    return `INSERT INTO ${quote(this.kind, this.title)} (${columns.map((c) => quote(this.kind, c.name)).join(", ")}) VALUES (${row.map(value).join(", ")});\n`;
  }

  /** `goOn` throws when it was stopped: asked once more, right before the file gets its name. */
  async finish(columns: readonly Column[], goOn: () => void = () => {}): Promise<{ name: string; path: string; rows: number }> {
    if (this.rows === 0) await this.put(this.head(columns));
    if (this.as === "json") await this.put("\n]\n");
    await new Promise<void>((done, fail) => this.out.end((err?: Error | null) => (err ? fail(err) : done())));
    if (this.failed) throw this.problem();
    goOn();
    for (let n = 1; ; n += 1) {
      const name = `${this.title}${n === 1 ? "" : ` ${n}`}.${this.as}`;
      const path = join(this.folder, name);
      try {
        // Fails when there is one, also one that was made just now.
        linkSync(this.part, path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST" && n < 1_000) continue;
        throw this.failed ?? err;
      }
      rmSync(this.part, { force: true });
      return { name, path, rows: this.rows };
    }
  }
  drop(): void {
    this.out.destroy();
    rmSync(this.part, { force: true });
  }
}
const hex = (v: Uint8Array) => `0x${Buffer.from(v).toString("hex")}`;

export interface CsvFile {
  path: string;
  name: string;
  /** Changes when the file does. */
  mark: string;
}
export function csvFile(path: string): CsvFile {
  const real = isAbsolute(path) && existsSync(path) ? realpathSync(path) : null;
  const stat = real === null ? undefined : statSync(real);
  if (!stat?.isFile()) throw new AppError("not_found", "There is no file at this path. Choose the file again.");
  if (stat.size === 0) throw no("This file is empty. Choose another one.");
  return { path: real!, name: basename(path), mark: `${stat.size}:${stat.mtimeMs}:${stat.ino}` };
}

/** All rows of a CSV after its header, as they are read. */
export async function* csvRows(file: CsvFile): AsyncGenerator<Field[]> {
  const reader = new CsvReader();
  let first = true;
  const stream = createReadStream(file.path, { encoding: "utf8", highWaterMark: 256 * 1024 });
  try {
    for await (const piece of stream) {
      if (first && (piece as string).slice(0, 2_000).includes("\0")) throw no("This is no CSV file, or it is saved as UTF-16. Save it as “CSV UTF-8” and choose it again.");
      first = false;
      yield* reader.read(piece as string);
    }
    yield* reader.end();
  } finally {
    stream.destroy();
  }
}

export async function csvLook(file: CsvFile): Promise<{ columns: string[]; rows: string[][] }> {
  const rows: string[][] = [];
  for await (const row of csvRows(file)) {
    rows.push(row.map((f) => (plainField(f) ?? "").slice(0, 200)));
    if (rows.length === 6) break;
  }
  return { columns: rows[0] ?? [], rows: rows.slice(1) };
}
