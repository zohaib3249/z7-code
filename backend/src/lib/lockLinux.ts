import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { realPath } from "./realPath.ts";

// The lock of `lock.ts` for Linux, also the one inside of Windows (WSL), made of bubblewrap. It can't close single ports. In its place nothing
// started behind it can cut itself loose: it ends with what started it, stays below this app in the list of programs, and is
// refused at the door by that (`ws/peer.ts`).

export const BWRAP = "/usr/bin/bwrap";
/** WSL: from here a program of Windows can be started, and that one stands outside. */
const WSL = "/run/WSL";
export const inWindows = (): boolean => process.platform === "linux" && existsSync(WSL);

const isThere = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};
const canWrite = (path: string) => {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export interface Around {
  dataDir: string;
  /** In the app's folder, and written there all the same. */
  open: readonly string[];
  /** Names in the app's folder that are not even to be read. */
  hidden: readonly string[];
  /** Folders and files nobody changes: the app itself, what every shell reads. */
  fixed: readonly string[];
  /** Sign-ins of other accounts. Those in `open` may be written. */
  accounts: string;
  /** Sockets of open connections to servers. */
  servers: string;
  /** The user lets agents do everything: only the app's own things stay closed. */
  free?: boolean;
}

/** What stands before a command. Later ones lie over earlier ones. */
export function bwrapArgs({ dataDir, open, hidden, fixed, accounts, servers, free = false }: Around): string[] {
  const data = realPath(dataDir);
  const mine = open.map(realPath);
  const isIn = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);
  const args = ["--dev-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--die-with-parent"];
  const fix = (path: string) => args.push("--ro-bind", path, path);
  const empty = (path: string) => isThere(path) && args.push("--tmpfs", path);
  // Others that would run something for it, outside: Windows, the user's own services, an open tmux.
  const uid = process.getuid?.() ?? 0;
  empty(WSL);
  empty(`/tmp/tmux-${uid}`);
  empty(`/run/user/${uid}/systemd`);
  if (isThere(`/run/user/${uid}/bus`)) args.push("--ro-bind", "/dev/null", `/run/user/${uid}/bus`);
  if (!free) for (const path of new Set(fixed.filter(isThere).map(realPath))) fix(path);
  for (const path of startsWithWindows()) fix(path);
  // The folder is made anew with only what may be read: a file that comes later, like a log of the database, is not in there either.
  if (existsSync(data)) {
    args.push("--tmpfs", data);
    for (const name of readdirSync(data)) if (!hidden.includes(name) && realPath(join(data, name)) !== realPath(servers)) args.push("--ro-bind-try", join(data, name), join(data, name));
    args.push("--remount-ro", data);
  }
  if (existsSync(accounts)) fix(realPath(accounts));
  if (!mine.includes(realPath(servers)) && !isIn(realPath(servers), data)) empty(servers);
  for (const path of new Set(mine)) if (existsSync(path) && (isIn(path, data) || isIn(path, realPath(accounts)) || path === realPath(servers) || fixed.some((f) => isIn(path, realPath(f))))) args.push("--bind", path, path);
  return [...args, "--"];
}

/** Folders of Windows where a file is started by itself, or where this app lies. */
function startsWithWindows(): string[] {
  if (!inWindows()) return [];
  return ["/mnt/c/Users"].flatMap((users) => {
    try {
      return readdirSync(users).map((u) => join(users, u, "AppData")).filter((p) => existsSync(p) && canWrite(p));
    } catch {
      return [];
    }
  });
}

/** Is it one of ours that opened a connection from this port here? What can't be looked at counts as ours. */
export function childHolds(port: number, isChild: (pid: number) => boolean, pids: readonly number[], proc = "/proc"): boolean {
  const inodes = new Set(["tcp", "tcp6"].flatMap((name) => socketsAt(read(join(proc, "net", name)), port)));
  if (inodes.size === 0) return false;
  for (const pid of pids.filter(isChild)) {
    const folder = join(proc, String(pid), "fd");
    try {
      for (const fd of readdirSync(folder)) if (inodes.has(link(join(folder, fd)))) return true;
    } catch (err) {
      if (["EACCES", "EPERM"].includes((err as NodeJS.ErrnoException).code ?? "")) return true;
    }
  }
  return false;
}
const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
function link(path: string): string {
  try {
    return /^socket:\[(\d+)\]$/.exec(readlinkSync(path))?.[1] ?? "";
  } catch {
    return "";
  }
}
/** `  1: 0100007F:1F90 0100007F:C350 01 … inode`: those whose own port is this one. */
export const socketsAt = (table: string, port: number): string[] =>
  table.split("\n").slice(1).flatMap((line) => {
    const f = line.trim().split(/\s+/);
    return f[1] !== undefined && Number.parseInt(f[1].split(":")[1] ?? "", 16) === port && f[9] !== undefined && f[9] !== "0" ? [f[9]] : [];
  });
