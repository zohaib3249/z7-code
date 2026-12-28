import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type { BackupKind, BackupsView } from "../../../shared/backups.ts";
import { openDb } from "../db.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { BACKUPS_FOLDER } from "../lib/lock.ts";
import { dbFile } from "../lib/oldName.ts";
import { schemaVersion } from "./migrations.ts";

// Copies of the file with all chats, made once a day into a folder of their own that agents can't read. One is put back
// at the next start, before anything has the file open. What is replaced is always kept.

const DAYS = 7;
const KEEP_OTHERS = 2;
const FIRST_MS = 60_000;
const LOOK_MS = 60 * 60_000;
const NAME = /^(day|before|damaged)_\d{4}-\d{2}-\d{2}_\d{6}\.db$/;

/** What the next start has to do, and what the last one did. */
interface State {
  restore?: string;
  told?: string;
}

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const nameAt = (kind: BackupKind | "damaged", d: Date) => `${kind}_${dayOf(d)}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.db`;
const timeOf = (name: string) => new Date(`${name.slice(name.indexOf("_") + 1).slice(0, 10)}T${name.slice(-9, -7)}:${name.slice(-7, -5)}:${name.slice(-5, -3)}`);
const inWords = (name: string) => timeOf(name).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const ENDS = ["", "-wal", "-shm", "-journal"];

const folderIn = (dataDir: string) => join(dataDir, BACKUPS_FOLDER);
function readState(folder: string): State {
  try {
    return JSON.parse(readFileSync(join(folder, "state.json"), "utf8")) as State;
  } catch {
    return {};
  }
}
function writeState(folder: string, state: State): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, "state.json");
  writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}
const namesIn = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).filter((n) => NAME.test(n)).sort((a, b) => timeOf(b).getTime() - timeOf(a).getTime() || b.localeCompare(a)) : []);

/** Null = it is whole and this app can read it. */
function problemOf(file: string): string | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file);
    // One file, nothing beside it.
    db.exec("PRAGMA journal_mode = DELETE");
    if ((db.prepare("PRAGMA quick_check(1)").get() as { quick_check: string }).quick_check !== "ok") return "This copy is damaged. Pick another one.";
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version === 0) return "This copy is empty. Pick another one.";
    return version > schemaVersion ? "This copy was made by a newer Z7 Code. Update the app, then put it back." : null;
  } catch {
    return "This copy is damaged. Pick another one.";
  } finally {
    db?.close();
  }
}

/** An old copy knows nothing of what happened since. So nothing in it starts by itself, and a phone that was removed since does not get in again. */
function makeSafe(file: string): void {
  const db = openDb(file);
  try {
    const now = new Date().toISOString();
    db.exec("BEGIN");
    db.prepare("UPDATE runs SET stop_requested_at = ? WHERE stop_requested_at IS NULL AND (status IN ('starting', 'running', 'waiting') OR error_class = 'usage_limit')").run(now);
    db.exec("UPDATE runs SET queue_held = 1 WHERE status = 'queued'");
    db.exec("UPDATE auto_rounds SET state = 'stopped' WHERE state IN ('running', 'paused')");
    db.exec("UPDATE automations SET enabled = 0");
    db.prepare("UPDATE automation_runs SET state = 'stopped', ended_at = ? WHERE state IN ('waiting', 'working')").run(now);
    db.exec("DELETE FROM laters");
    db.exec("DELETE FROM linked_devices");
    db.exec("COMMIT");
    db.exec("PRAGMA journal_mode = DELETE");
  } finally {
    db.close();
  }
}

const isDamage = (err: unknown) => [11, 26].includes(((err as { errcode?: number } | null)?.errcode ?? 0) & 0xff);
const removeAll = (file: string) => ENDS.forEach((end) => rmSync(file + end, { force: true }));
function moveAll(from: string, to: string): void {
  // The main file last: when this is cut off, the next start finds it and does it again.
  for (const end of [...ENDS].reverse()) if (existsSync(from + end)) renameSync(from + end, to + end);
}

/** Puts a copy in the place of the file with the chats. What was there goes to `kept`. */
function putBack(folder: string, name: string, file: string, kept: string): void {
  const half = join(folder, "coming.db");
  removeAll(half);
  copyFileSync(join(folder, name), half);
  chmodSync(half, 0o600);
  makeSafe(half);
  const was = existsSync(file);
  if (was) {
    // Into one file, if that still can be done.
    try {
      const db = new DatabaseSync(file);
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE");
      } finally {
        db.close();
      }
    } catch {
      // It is damaged: then all of its files are kept as they are.
    }
    moveAll(file, join(folder, kept));
    chmodSync(join(folder, kept), 0o600);
  }
  try {
    removeAll(file);
    renameSync(half, file);
  } catch (err) {
    // Never without a file: the app would begin with no chats at all.
    if (was) moveAll(join(folder, kept), file);
    throw err;
  }
}

const SAFE = "Automations are off and planned messages are gone, so nothing starts by itself. Turn on what you need, and connect your phone again if you use it.";

/** Instead of `openDb`, at the start of the app: puts back the copy the user picked, or the newest one when the file with the chats is damaged. */
export function openWithBackups(dataDir: string, now = new Date()): DatabaseSync {
  const folder = folderIn(dataDir);
  const file = dbFile(dataDir);
  const { restore } = readState(folder);
  if (restore !== undefined) {
    let told = `Your chats are as they were on ${NAME.test(restore) ? inWords(restore) : "that day"}. ${SAFE} What you had before is kept as a copy too.`;
    const problem = NAME.test(restore) && existsSync(join(folder, restore)) ? problemOf(join(folder, restore)) : "This copy is not there any more. Pick another one.";
    try {
      if (problem === null) putBack(folder, restore, file, nameAt("before", now));
      else told = `Nothing was put back. ${problem}`;
    } catch (err) {
      console.error("the copy could not be put back", err);
      told = "The copy could not be put back, so your chats are as before. Look if the disk is full, then try again.";
    }
    writeState(folder, { told });
  }
  try {
    return openDb(file);
  } catch (err) {
    if (!isDamage(err)) throw err;
    console.error("the file with the chats is damaged", err);
    const good = namesIn(folder).find((n) => !n.startsWith("damaged") && problemOf(join(folder, n)) === null);
    if (good === undefined) throw new AppError("internal", `The file with your chats is damaged, and there is no copy of it yet. It is ${file}. Keep it: a specialist may still get something out of it. To start with no chats, move it to another folder and start Z7 Code again.`);
    const kept = nameAt("damaged", now);
    putBack(folder, good, file, kept);
    writeState(folder, { told: `The file with your chats was damaged. They are now as they were on ${inWords(good)}. ${SAFE} The damaged file is kept: ${join(folder, kept)}` });
    return openDb(file);
  }
}

export class Backups {
  private readonly deps: { db: DatabaseSync; dataDir: string; changes: Changes; now?: () => Date; atWork?: () => boolean };
  private readonly folder: string;
  private problem: string | null = null;
  private making: Promise<void> | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(deps: Backups["deps"]) {
    this.deps = deps;
    this.folder = folderIn(deps.dataDir);
  }

  start(): void {
    const look = () => void this.daily().catch((err: unknown) => console.error("no copy of the chats was made", err));
    this.timers = [setTimeout(look, FIRST_MS).unref(), setInterval(look, LOOK_MS).unref()];
  }
  stop(): void {
    for (const t of this.timers) clearTimeout(t);
  }

  view(): BackupsView {
    const { restore, told } = readState(this.folder);
    const copies = namesIn(this.folder).filter((n) => !n.startsWith("damaged"));
    return {
      copies: copies.map((name) => ({ name, kind: name.startsWith("before") ? ("before" as const) : ("day" as const), at: timeOf(name).toISOString(), bytes: statSync(join(this.folder, name)).size })),
      next: restore ?? null,
      told: told ?? null,
      problem: this.problem,
    };
  }

  /** Once a day, when there is none of today. */
  async daily(): Promise<void> {
    const today = dayOf(this.now());
    if (namesIn(this.folder).some((n) => n.startsWith(`day_${today}`))) return;
    await this.make();
  }

  /** One at a time. Rejects with what the user can do about it. */
  make(): Promise<void> {
    this.making ??= this.copy()
      .then(() => {
        this.problem = null;
      })
      .catch((err: unknown) => {
        this.problem = err instanceof AppError ? err.message : "No copy of your chats could be made. Look if the disk is full, then try “Copy now”.";
        if (err instanceof AppError) throw err;
        console.error("copying the chats failed", err);
        throw new AppError("internal", this.problem);
      })
      .finally(() => {
        this.making = null;
        this.deps.changes.tell("backups");
      });
    return this.making;
  }

  private async copy(): Promise<void> {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    chmodSync(this.folder, 0o700);
    const { page_count: pages } = this.deps.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const { page_size: size } = this.deps.db.prepare("PRAGMA page_size").get() as { page_size: number };
    const disk = statfsSync(this.folder);
    if (disk.bavail * disk.bsize < pages * size * 2) throw new AppError("conflict", "There is not enough space on this disk for a copy of your chats. Free some space, then try “Copy now”.");
    const half = join(this.folder, "making.db");
    removeAll(half);
    try {
      writeFileSync(half, "", { mode: 0o600 });
      await backup(this.deps.db, half);
      const problem = problemOf(half);
      if (problem !== null) throw new Error(`the new copy: ${problem}`);
      renameSync(half, join(this.folder, nameAt("day", this.now())));
    } finally {
      removeAll(half);
    }
    this.tidy();
  }

  /** The newest of each of the last days, and the last ones that were replaced. */
  private tidy(): void {
    const { restore } = readState(this.folder);
    const days = new Set<string>();
    const others: Record<string, number> = {};
    for (const name of namesIn(this.folder)) {
      const [kind = "", day = ""] = name.split("_");
      const keep = kind === "day" ? !days.has(day) && days.size < DAYS : (others[kind] = (others[kind] ?? 0) + 1) <= KEEP_OTHERS;
      if (kind === "day") days.add(day);
      if (!keep && name !== restore) removeAll(join(this.folder, name));
    }
  }

  /** At the next start. */
  restore(name: string): void {
    if (!NAME.test(name) || name.startsWith("damaged") || !existsSync(join(this.folder, name))) throw new AppError("not_found", "This copy is not there any more. Pick another one.");
    const problem = problemOf(join(this.folder, name));
    if (problem !== null) throw new AppError("conflict", problem);
    writeState(this.folder, { restore: name });
    this.deps.changes.tell("backups");
  }
  /** Not after all, or: read. */
  forget(what: "next" | "told"): void {
    const { restore, told } = readState(this.folder);
    writeState(this.folder, what === "next" ? (told === undefined ? {} : { told }) : restore === undefined ? {} : { restore });
    this.deps.changes.tell("backups");
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
