import { randomUUID } from "node:crypto";
import { accessSync, chmodSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, linkSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync, type Stats, createWriteStream } from "node:fs";
import { cp } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { basename, dirname, extname, join, sep } from "node:path";
import type { LineEnds, OpenedFile, SavedFile } from "../../../shared/work.ts";
import { imageType } from "../chats/attachments.ts";
import { type ChatStore, threadNotFound } from "../chats/store.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { powershellArgs, psText } from "../lib/onWindows.ts";
import { isSecretPath } from "../tools/guards.ts";
import { unpackInto } from "./archives.ts";
import { chatsAt } from "./chatsAt.ts";
import { type ChatFiles, partsOf, readStart } from "./files.ts";
import { endsOf, MAX_TEXT, plainLines, readText, versionOf, withLineEnds, writeText } from "./textFile.ts";

const MAX_NAME_BYTES = 255;
const TRASH = process.platform === "darwin" ? "/usr/bin/trash" : process.platform === "win32" ? "powershell.exe" : "gio";

/** On Windows the Recycle Bin is reached through .NET: a folder and a file each have their own call. */
export function recycleScript(paths: readonly string[]): string {
  return [
    "Add-Type -AssemblyName Microsoft.VisualBasic",
    "$failed = $false",
    `foreach ($p in @(${paths.map(psText).join(", ")})) {`,
    "  try {",
    "    if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    "    else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }",
    "  } catch { [Console]::Error.WriteLine($_.Exception.Message); $failed = $true }",
    "}",
    "if ($failed) { exit 1 }",
  ].join("\n");
}
const trashArgs = (files: string[]): string[] => (TRASH === "gio" ? ["trash", ...files] : TRASH === "powershell.exe" ? powershellArgs(recycleScript(files)) : files);

const TAKEN = (name: string) => new AppError("conflict", `There is already something called “${name}” here. Pick another name.`);
const GONE = "This is no longer there. It was deleted or moved.";
const OUTSIDE = "This leads out of the repo, so nothing is changed there.";

export interface EditingDeps {
  store: ChatStore;
  files: ChatFiles;
  changes: Changes;
  /** The user changed these in this chat's folder. */
  wrote?: ((threadId: string, paths: string[]) => void) | undefined;
  /** Gets the full path of what goes to the Trash. */
  trashPath?: string | undefined;
}

/** The user's own hands on the files of a chat: the editor and the list beside it. Agents never come here. */
export class Editing {
  private readonly deps: EditingDeps;

  constructor(deps: EditingDeps) {
    this.deps = deps;
  }

  // ---------- text ----------

  open(threadId: string, path: string, secret: boolean): OpenedFile {
    const { files } = this.deps;
    const seen = files.read(threadId, path);
    if (seen.state === "secret" ? !secret : seen.state !== "text") return seen as OpenedFile;
    const at = this.at(files.folderOf(threadId), path);
    const { text, encoding, version, cut } = this.textOf(at.real) ?? {};
    if (text === undefined) return { state: "binary", version: "", sizeBytes: at.stat.size };
    return { state: "text", text: plainLines(text), version: version!, sizeBytes: at.stat.size, older: encoding === "windows-1252", ends: endsOf(text), readOnly: cut ? "cut" : this.isArchived(threadId) ? "archived" : mayWrite(at.real) ? null : "rights", secret: seen.state === "secret" };
  }

  /** Line ends stay as they are, unless the user picked others (`ends`). */
  save(threadId: string, path: string, words: string, base: string | null, ends?: LineEnds): SavedFile {
    if (words.length > 2 * MAX_TEXT) throw new AppError("bad_request", "This text is too long to be saved here. Save it with another program.");
    const root = this.writable(threadId);
    const at = this.deps.files.locate(root, path);
    if (at === "outside") throw new AppError("bad_request", OUTSIDE);
    if (at === null) {
      // A link to nothing: writing would make a file wherever it points.
      const { full, taken } = this.spot(root, path, base === null);
      if (base !== null) return { state: "gone" };
      if (taken) throw new AppError("conflict", "This is a link to a file that is not there, so it can't be saved.");
      write(full, Buffer.from(words, "utf8"), 0o644, true);
      this.changed(threadId, path);
      return { state: "saved", version: versionOf(Buffer.from(words, "utf8")) };
    }
    if (!at.stat.isFile()) throw new AppError("conflict", "There is a folder with this name now. Save it under another name.");
    const now = this.textOf(at.real);
    if (now === null || now.cut) throw new AppError("conflict", "This file is no longer one that can be changed here. Copy your text to keep it.");
    if (now.version !== base) return { state: "changed", version: now.version, text: plainLines(now.text) };
    if (!mayWrite(at.real)) throw new AppError("conflict", "This file is protected against changes. Allow writing it in Finder, then save again.");
    const bytes = writeText(ends ? plainLines(words).replaceAll("\n", ends === "crlf" ? "\r\n" : "\n") : withLineEnds(words, now.text), now.encoding);
    if (!Buffer.isBuffer(bytes)) throw new AppError("bad_request", `This file is saved in an older way that has no “${bytes.letter}”. Take that sign out, then save again.`);
    const version = versionOf(bytes);
    if (version !== now.version) {
      write(at.real, bytes, at.stat.mode & 0o7777, false);
      this.changed(threadId, path);
    }
    return { state: "saved", version };
  }

  /** A new file with exactly these bytes, for what comes from elsewhere in the app. Never over one that is there. */
  add(threadId: string, path: string, bytes: Buffer): void {
    const { full, name, taken } = this.spot(this.writable(threadId), path, true);
    if (taken) throw TAKEN(name);
    write(full, bytes, 0o644, true);
    this.changed(threadId, path);
  }

  versions(threadId: string, paths: readonly string[]): Record<string, string | null> {
    const root = this.deps.files.folderOf(threadId);
    return Object.fromEntries(
      paths.map((path) => {
        const at = this.deps.files.locate(root, path);
        const bytes = at === null || at === "outside" || !at.stat.isFile() ? null : readStart(at.real, MAX_TEXT);
        return [path, bytes && versionOf(bytes)];
      }),
    );
  }

  // ---------- files and folders ----------

  create(threadId: string, path: string, kind: "file" | "folder"): void {
    const { full, name, taken } = this.spot(this.writable(threadId), path, true);
    if (taken) throw TAKEN(name);
    attempt(() => (kind === "folder" ? mkdirSync(full) : writeFileSync(full, "", { flag: "wx" })), name);
    this.changed(threadId, path);
  }

  /** Rename, or put into another folder. A link is moved itself, not what it leads to. */
  move(threadId: string, from: string, to: string): void {
    const root = this.writable(threadId);
    const old = this.there(root, from);
    if (from === to) return;
    if (`${to}/`.startsWith(`${from}/`)) throw new AppError("bad_request", "A folder can't be put into itself.");
    const next = this.spot(root, to, true);
    // "Readme" and "readme" are one file on most Macs, so the new name seems taken by itself.
    if (next.taken && !(next.taken.ino === old.taken.ino && next.taken.dev === old.taken.dev && next.full.toLowerCase() === old.full.toLowerCase())) throw TAKEN(next.name);
    attempt(() => renameSync(old.full, next.full), next.name);
    this.changed(threadId, from, to);
  }

  duplicate(threadId: string, path: string): Promise<{ path: string }> {
    return this.copy({ threadId, path }, threadId, path.slice(0, Math.max(0, path.lastIndexOf("/"))));
  }

  /** Into a folder of this chat, also from another chat. Its name gets "copy" when it is taken. */
  async copy(from: { threadId: string; path: string }, threadId: string, into: string): Promise<{ path: string }> {
    const root = this.writable(threadId);
    const { full } = this.there(this.deps.files.folderOf(from.threadId), from.path);
    const folder = into === "" ? "" : `${into}/`;
    const copy = this.freeName(root, folder, basename(from.path), lstatSync(full).isDirectory());
    const to = this.spot(root, folder + copy, false).full;
    if (`${to}${sep}`.startsWith(`${full}${sep}`)) throw new AppError("bad_request", "A folder can't be copied into itself.");
    try {
      await cp(full, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE });
    } catch (err) {
      throw problem(err, copy);
    } finally {
      this.changed(threadId, folder + copy);
    }
    return { path: folder + copy };
  }

  /** Under which names these can be put into this folder, so nothing that is there is replaced. */
  room(threadId: string, into: string, names: readonly string[]): string[] {
    const root = this.writable(threadId);
    const folder = into === "" ? "" : `${into}/`;
    return names.map((name) => this.freeName(root, folder, name, false));
  }

  /** A file from the user's computer, of any size. Half of one never stays. */
  async take(threadId: string, path: string, bytes: AsyncIterable<Uint8Array>, signal: AbortSignal): Promise<void> {
    const { full, name, taken } = this.spot(this.writable(threadId), path, true);
    if (taken) throw TAKEN(name);
    const beside = join(dirname(full), `.z7-${randomUUID()}.saving`);
    try {
      await pipeline(bytes, createWriteStream(beside, { flags: "wx", mode: 0o644 }), { signal });
      // Unlike a rename, this never replaces one that came in the meantime.
      try {
        linkSync(beside, full);
      } catch (err) {
        // Some disks have no links.
        if ((err as NodeJS.ErrnoException).code === "EEXIST" || isThere(full)) throw err;
        renameSync(beside, full);
      }
    } catch (err) {
      if (signal.aborted) throw new AppError("conflict", `“${name}” did not arrive completely, so it was left out. Add it again.`);
      throw problem(err, name);
    } finally {
      rmSync(beside, { force: true });
    }
    this.changed(threadId, path);
  }

  /** A zip, rar, 7z or the like. It is unpacked out of sight first, so what fails half way leaves nothing, and nothing that is there is replaced. */
  async unpack(threadId: string, path: string, own: boolean): Promise<{ path: string; folder: boolean; skipped: number }> {
    const root = this.writable(threadId);
    const at = this.at(root, path);
    if (!at.stat.isFile()) throw new AppError("not_found", GONE);
    if (isSecretPath(path)) throw new AppError("conflict", "This file is kept closed because it may hold passwords. Unpack it with another program.");
    const name = basename(path);
    const folder = path.slice(0, path.length - name.length);
    const base = name.replace(/(\.(tar|cpio))?\.[a-z0-9]+$/i, "") || "Unpacked";
    const beside = dirname(this.there(root, path).full);
    const stage = join(beside, `.z7-${randomUUID()}.unpacking`);
    attempt(() => mkdirSync(stage), base);
    try {
      const { skipped } = await unpackInto(at.real, stage);
      const names = readdirSync(stage);
      if (names.length === 0) throw new AppError("conflict", skipped > 0 ? "Nothing in this archive was safe to unpack, so nothing was made." : "This archive is empty.");
      if (!own) {
        const there = names.find((n) => this.spot(root, folder + n, false).taken);
        if (there !== undefined) throw new AppError("conflict", `There is already something called “${there}” here. Unpack it into its own folder instead.`);
        for (const n of names) attempt(() => renameSync(join(stage, n), join(beside, n)), n);
        this.changed(threadId, ...names.map((n) => folder + n));
        return { path: folder + names[0]!, folder: statSync(join(beside, names[0]!)).isDirectory(), skipped };
      }
      let made = base;
      for (let n = 2; this.spot(root, folder + made, false).taken; n++) made = `${base} ${n}`;
      // One folder of the same name in it: that one is meant.
      const inner = names.length === 1 && names[0] === base && statSync(join(stage, base)).isDirectory() ? join(stage, base) : stage;
      attempt(() => renameSync(inner, join(beside, made)), made);
      this.changed(threadId, folder + made);
      return { path: folder + made, folder: true, skipped };
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }

  async trash(threadId: string, ...paths: string[]): Promise<void> {
    const root = this.writable(threadId);
    const all = paths.map((p) => this.there(root, p));
    const files = all.map((f) => f.full);
    const own = this.deps.trashPath;
    const r = await exec(own ?? TRASH, own === undefined ? trashArgs(files) : files);
    this.changed(threadId, ...paths);
    if (r.missing) throw new AppError("conflict", "The Trash can't be used from here, so nothing was deleted.");
    const left = all.find((f) => isThere(f.full));
    if (r.code !== 0 && left) {
      console.error(`the trash did not take a file: ${r.stderr.trim()}`);
      throw new AppError("conflict", `“${left.name}” could not be put in the Trash. Check that you are allowed to change this folder, then try again.`);
    }
  }

  // ----------

  private freeName(root: string, folder: string, name: string, isFolder: boolean): string {
    const end = isFolder || name.lastIndexOf(".") <= 0 ? "" : extname(name);
    for (let n = 0; ; n++) {
      const free = n === 0 ? name : `${name.slice(0, name.length - end.length)} copy${n === 1 ? "" : ` ${n}`}${end}`;
      if (this.spot(root, folder + free, false).taken === null) return free;
    }
  }

  private changed(threadId: string, ...paths: string[]): void {
    this.deps.wrote?.(threadId, paths);
    const { store } = this.deps;
    const folder = store.getThread(threadId)?.worktreePath;
    this.deps.changes.tell("files", folder ? chatsAt(store.db, [folder]) : undefined);
  }

  private isArchived(threadId: string): boolean {
    const thread = this.deps.store.getThread(threadId);
    if (!thread) throw threadNotFound();
    return thread.archivedAt !== null;
  }

  private writable(threadId: string): string {
    if (this.isArchived(threadId)) throw new AppError("conflict", "This chat is in the archive. Bring it back to change its files.");
    return this.deps.files.folderOf(threadId);
  }

  private at(root: string, path: string): { real: string; stat: Stats } {
    const at = this.deps.files.locate(root, path);
    if (at === null) throw new AppError("not_found", GONE);
    if (at === "outside") throw new AppError("bad_request", OUTSIDE);
    return at;
  }

  private textOf(real: string): { text: string; encoding: NonNullable<ReturnType<typeof readText>>["encoding"]; version: string; cut: boolean } | null {
    const bytes = readStart(real, MAX_TEXT);
    if (bytes === null || (imageType(bytes) !== null && readText(bytes) === null)) return null;
    const cut = statSync(real).size > bytes.length;
    const read = readText(bytes, cut);
    return read && { ...read, version: versionOf(bytes), cut };
  }

  /** Where something of this name is or would be. Every folder on the way is followed first, so a link can't lead out. */
  private spot(root: string, path: string, make: boolean): { full: string; name: string; taken: Stats | null } {
    const parts = partsOf(path);
    const name = parts.pop();
    if (name === undefined) throw new AppError("bad_request", "The top folder can't be changed here.");
    for (const p of [...parts, name]) {
      if (Buffer.byteLength(p) > MAX_NAME_BYTES) throw new AppError("bad_request", "This name is too long. Use a shorter one.");
      if (/[\u0000-\u001f\u007f]/.test(p)) throw new AppError("bad_request", "This name has a sign in it that can't be seen. Type it again.");
    }
    let folder = root;
    for (const p of parts) {
      const next = join(folder, p);
      if (!isThere(next)) {
        if (!make) throw new AppError("not_found", "This folder is no longer there.");
        attempt(() => mkdirSync(next), p);
      }
      try {
        folder = realpathSync(next);
      } catch {
        throw new AppError("bad_request", OUTSIDE);
      }
      if (!folder.startsWith(root + sep) || folder.slice(root.length).toLowerCase().split(sep).includes(".git")) throw new AppError("bad_request", OUTSIDE);
      if (!statSync(folder).isDirectory()) throw new AppError("conflict", `“${p}” is a file, so nothing can be put into it.`);
    }
    const full = join(folder, name);
    return { full, name, taken: isThere(full) };
  }

  private there(root: string, path: string): { full: string; name: string; taken: Stats } {
    const spot = this.spot(root, path, false);
    if (spot.taken === null) throw new AppError("not_found", GONE);
    return { ...spot, taken: spot.taken };
  }
}

/** The thing itself, also when it is a link to nothing. */
const isThere = (full: string): Stats | null => lstatSync(full, { throwIfNoEntry: false }) ?? null;

function mayWrite(real: string): boolean {
  try {
    accessSync(real, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Beside the file first, then in its place: a full disk or a crash never leaves half a file. */
export function write(full: string, bytes: Buffer, mode: number, isNew: boolean): void {
  const beside = join(dirname(full), `.z7-${randomUUID()}.saving`);
  const name = basename(full);
  try {
    const file = openSync(beside, "wx", mode);
    try {
      for (let at = 0; at < bytes.length; ) at += writeSync(file, bytes, at);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    if (!isNew) chmodSync(beside, mode);
    renameSync(beside, full);
  } catch (err) {
    rmSync(beside, { force: true });
    const { code } = err as NodeJS.ErrnoException;
    // The folder is protected, the file is not.
    if (!isNew && (code === "EACCES" || code === "EPERM")) return attempt(() => writeFileSync(full, bytes), name);
    throw problem(err, name);
  }
}

function attempt(work: () => void, name: string): void {
  try {
    work();
  } catch (err) {
    throw problem(err, name);
  }
}

function problem(err: unknown, name: string): AppError {
  switch ((err as NodeJS.ErrnoException).code) {
    case "EEXIST":
    case "ERR_FS_CP_EEXIST":
    case "ENOTEMPTY":
      return TAKEN(name);
    case "ENOENT":
      return new AppError("not_found", GONE);
    case "ENOSPC":
      return new AppError("conflict", "The disk is full, so nothing was saved. Make some room, then try again.");
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return new AppError("conflict", "You are not allowed to change this folder. Allow it in Finder, then try again.");
    default:
      console.error("a file could not be changed", err);
      return new AppError("internal", `“${name}” could not be changed. Try again.`);
  }
}
