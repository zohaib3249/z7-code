import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { realPath } from "./realPath.ts";

// The lock of `lock.ts` for Linux, also the one inside of Windows (WSL), made of bubblewrap. It can't close single ports. In its place nothing
// started behind it can cut itself loose: it ends with what started it, stays below this app in the list of programs, and is
// refused at the door by that (`ws/peer.ts`).

export const BWRAP = "/usr/bin/bwrap";
/** WSL: from here a program of Windows can be started, and that one stands outside. */
const WSL = "/run/WSL";
export const inWindows = (): boolean => process.platform === "linux" && existsSync(WSL);

/** Whoever may talk to one of these can do on Linux all that an administrator can, also outside of the lock. */
const AS_ROOT = ["/run/docker.sock", "/run/podman/podman.sock", "/var/snap/lxd/common/lxd/unix.socket", "/var/lib/incus/unix.socket"];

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
  const shut = [data, accounts, ...(free ? [] : fixed.filter(isThere))].map(realPath);
  // A folder that something is laid over can't be renamed. Else one further up could be moved away, and another put in its place.
  for (const path of pinned(shut)) args.push("--bind", path, path);
  const fix = (path: string) => args.push("--ro-bind", path, path);
  const empty = (path: string) => isThere(path) && args.push("--tmpfs", path);
  // Others that would run something for it, outside: Windows, the user's own services, an open tmux.
  const uid = process.getuid?.() ?? 0;
  empty(WSL);
  empty(`/tmp/tmux-${uid}`);
  empty(`/run/user/${uid}/systemd`);
  for (const path of [`/run/user/${uid}/bus`, `/run/user/${uid}/podman/podman.sock`, ...AS_ROOT]) if (isThere(path)) args.push("--ro-bind", "/dev/null", realPath(path));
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

/** The folders above these that could be renamed, from the top down. */
export function pinned(paths: readonly string[], movable: (path: string) => boolean = (path) => canWrite(dirname(path))): string[] {
  const above = new Set<string>();
  for (const path of paths) for (let at = dirname(path); at !== dirname(at); at = dirname(at)) above.add(at);
  return [...above].filter((path) => existsSync(path) && movable(path)).sort((a, b) => a.length - b.length);
}

/**
 * Only what is there can be closed off. So what a shell or the system would read when it starts is made here, saying nothing new,
 * before an agent could make it with its own words.
 */
export function makeStartFiles(home: string, zsh = existsSync("/bin/zsh") || existsSync("/usr/bin/zsh")): void {
  const make = (name: string, text = "") => {
    try {
      if (!isThere(join(home, name))) writeFileSync(join(home, name), text, { flag: "wx" });
    } catch {
      // A home folder nobody can write in needs none.
    }
  };
  make(".bashrc");
  make(".profile");
  // Bash reads the first of these it finds, and .profile only when there is none.
  if (!isThere(join(home, ".bash_login"))) make(".bash_profile", "[ -f ~/.profile ] && . ~/.profile\n");
  if (zsh) for (const name of [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"]) make(name);
  for (const name of START_FOLDERS) {
    try {
      mkdirSync(join(home, name), { recursive: true });
    } catch {
      // As above.
    }
  }
}
/** What is in there is started with the user's session. */
export const START_FOLDERS = [".config/systemd", ".config/autostart", ".config/fish"];

/** Folders of Windows where a file is started by itself, or where this app lies. */
function startsWithWindows(): string[] {
  if (!inWindows()) return [];
  return ["/mnt/c/Users"].flatMap((users) => {
    try {
      // "Default User" only leads to "Default": nothing can be laid over a path that leads through it.
      return [...new Set(readdirSync(users).map((u) => realPath(join(users, u, "AppData"))))].filter((p) => existsSync(p) && canWrite(p));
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
      if (["EACCES", "EPERM"].includes((err as NodeJS.ErrnoException).code ?? "") && !isOver(read(join(proc, String(pid), "stat")))) return true;
    }
  }
  return false;
}
/** It ended, and only its number is still there: nobody may look into that one, but it holds nothing. `7 (name) Z …` */
export const isOver = (stat: string): boolean => stat === "" || /\) [ZX] [^)]*$/.test(stat);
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
