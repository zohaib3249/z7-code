// Folders and files, the way each system does them: copies, sizes, archives, the Trash, and the file manager.
import { constants, type Dirent } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readlink, stat, symlink, utimes } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { bytesIn } from "../lib/diskUse.ts";
import { exec } from "../lib/exec.ts";
import { envOf, findProgram } from "../lib/onWindows.ts";
import { openScript, powershellPath, psArgs, psText, system32 } from "../lib/powershell.ts";
import { portParts } from "./ports.ts";
import type { SystemId } from "./types.ts";

export interface CopyOptions {
  /** `to` is there already and gets what is in `from`; else `to` is made as the copy. */
  into?: boolean;
  /** Times (and on a Mac and Linux modes) kept too. */
  keepTimes?: boolean;
  /** Stops it; then it gives back false. */
  signal?: AbortSignal | undefined;
}
/** A program and its arguments. `sure` false: its exit code says nothing (explorer.exe says 1 when it worked). */
export interface OsCommand {
  program: string;
  args: string[];
  sure?: boolean;
}

/** What `cp -R` does, file by file, for Windows, where there is no `cp`. It stops between two files once `signal` says so. */
export async function copyTree(from: string, to: string, { into = false, keepTimes = false, signal }: CopyOptions = {}): Promise<boolean> {
  const stopped = () => signal?.aborted === true;
  const one = async (src: string, dest: string, e: Dirent | null): Promise<void> => {
    if (stopped()) return;
    const s = e ?? (await lstat(src));
    if (s.isSymbolicLink()) {
      const target = await readlink(src);
      // A link to a folder as a junction, which needs no rights of an administrator; a link to a file may be refused: then a copy.
      const isFolder = (await stat(src).catch(() => null))?.isDirectory() === true;
      await symlink(isFolder ? win32.resolve(dirname(src), target) : target, dest, isFolder ? "junction" : "file").catch(() => (isFolder ? undefined : copyFile(src, dest)));
      return;
    }
    if (s.isDirectory()) {
      await mkdir(dest, { recursive: true });
      const entries = await readdir(src, { withFileTypes: true });
      // A few at once: a folder of many thousands would open too many files.
      for (let i = 0; i < entries.length && !stopped(); i += 16) await Promise.all(entries.slice(i, i + 16).map((c) => one(join(src, c.name), join(dest, c.name), c)));
    } else if (s.isFile()) {
      // A Dev Drive or ReFS clones it, as a Mac does; elsewhere it is copied.
      await copyFile(src, dest, constants.COPYFILE_FICLONE | (into ? 0 : constants.COPYFILE_EXCL));
    } else return;
    if (keepTimes) {
      const t = await stat(src);
      await utimes(dest, t.atime, t.mtime).catch(() => {});
    }
  };
  try {
    if (into) {
      await mkdir(to, { recursive: true });
      for (const e of await readdir(from, { withFileTypes: true })) await one(join(from, e.name), join(to, e.name), e);
    } else await one(from, to, null);
    return !stopped();
  } catch (err) {
    if (!stopped()) console.error(`${from} could not be copied`, err);
    return false;
  }
}

export function fileParts(id: SystemId) {
  const windows = id === "windows";
  const mac = id === "mac";
  return {
    ...portParts(id),
    /** macOS can list the programs that open a file, for the user to pick one. */
    listsOpeners: mac,
    async copyFolder(from: string, to: string, options: CopyOptions = {}): Promise<boolean> {
      if (windows) return copyTree(from, to, options);
      const { into = false, keepTimes = false, signal } = options;
      // A Mac's disk clones it: it takes no room until something is changed. Linux does so where its disk can (btrfs, XFS).
      const how = mac ? [keepTimes ? "-cRp" : "-cR"] : [keepTimes ? "-Rp" : "-R", "--reflink=auto"];
      const r = await exec("cp", [...how, into ? `${from}/.` : from, to], { timeoutMs: null, ...(signal === undefined ? {} : { signal }) });
      return r.code === 0 && !signal?.aborted;
    },

    async folderSize(folder: string, { skipNames = [], signal }: { skipNames?: readonly string[]; signal?: AbortSignal } = {}): Promise<number> {
      // No `du` on Windows: the files are added up here.
      if (windows) return bytesIn(folder, { skipNames, signal });
      const without = skipNames.flatMap((p) => (mac ? ["-I", p] : [`--exclude=${p}`]));
      const r = await exec("du", ["-sk", ...without, folder], { timeoutMs: 10 * 60_000, ...(signal === undefined ? {} : { signal }) });
      return (Number(/^\d+/.exec(r.stdout)?.[0]) || 0) * 1024;
    },

    archiver(env: NodeJS.ProcessEnv = process.env): { program: string; env: NodeJS.ProcessEnv; missing: string } {
      // Windows 10 and 11 bring libarchive as their own tar.exe. Git's tar, which may come first in PATH, is another one that reads no zip.
      if (windows) return { program: system32("tar.exe", env), env, missing: "This computer can't open archives: the tar program of Windows is missing. Update Windows, then try again." };
      return { program: mac ? "/usr/bin/bsdtar" : "bsdtar", env: { ...env, LC_ALL: mac ? "en_US.UTF-8" : "C.UTF-8" }, missing: "This computer can't open archives yet. Install “libarchive-tools”, then try again." };
    },

    zipHere(env: NodeJS.ProcessEnv = process.env): OsCommand {
      // Windows has no zip, but its tar writes one; so does bsdtar, where Linux has no zip.
      if (windows) return { program: system32("tar.exe", env), args: ["--format", "zip", "-cf", "-", "."] };
      if (mac) return { program: "/usr/bin/zip", args: ["-qry", "-", "."] };
      return findProgram("zip", env, "linux") !== null ? { program: "zip", args: ["-qry", "-", "."] } : { program: "bsdtar", args: ["--format", "zip", "-cf", "-", "."] };
    },

    trashCommand(paths: readonly string[], env: NodeJS.ProcessEnv = process.env): OsCommand {
      if (mac) return { program: "/usr/bin/trash", args: [...paths] };
      if (windows) return { program: powershellPath(env), args: psArgs(recycleScript(paths)) };
      return { program: "gio", args: ["trash", ...paths] };
    },

    revealCommands(path: string, env: NodeJS.ProcessEnv = process.env): OsCommand[] {
      // explorer.exe says 1 also when it worked.
      if (windows) return [{ program: system32("explorer.exe", env), args: [`/select,${path}`], sure: false }];
      if (mac) return [{ program: "open", args: ["-R", path] }];
      const wsl = wslPath(path, env);
      if (wsl !== null) return [{ program: "explorer.exe", args: [`/select,${wsl}`], sure: false }];
      // What Files, Dolphin, Nemo and the like answer to; a file manager that doesn't gets the folder opened.
      return [
        { program: "dbus-send", args: ["--session", "--print-reply", "--dest=org.freedesktop.FileManager1", "--type=method_call", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems", `array:string:${fileUrl(path)}`, "string:"] },
        { program: "xdg-open", args: [posix.dirname(path)] },
      ];
    },

    openCommands(paths: readonly string[], app?: string, env: NodeJS.ProcessEnv = process.env): OsCommand[] {
      if (mac) return [{ program: "open", args: [...(app ? ["-a", app] : []), ...paths] }];
      // As a double click does: nothing in a path is run as a command.
      if (windows) return [{ program: powershellPath(env), args: psArgs(paths.map(openScript).join("; ")) }];
      return paths.map((p) => ({ program: "xdg-open", args: [p] }));
    },
  };
}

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

const fileUrl = (path: string) => `file://${path.split("/").map(encodeURIComponent).join("/")}`;

/** Inside of Windows' Linux (WSL): the path as Windows names it. Null = this is no WSL. */
export function wslPath(path: string, env: NodeJS.ProcessEnv): string | null {
  const distro = envOf(env, "WSL_DISTRO_NAME");
  if (!distro) return null;
  const drive = /^\/mnt\/([a-z])(\/.*)?$/.exec(path);
  return drive ? `${drive[1]!.toUpperCase()}:${(drive[2] ?? "\\").replaceAll("/", "\\")}` : `\\\\wsl.localhost\\${distro}${path.replaceAll("/", "\\")}`;
}

export type FilesSide = ReturnType<typeof fileParts>;
