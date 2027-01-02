// Which ports some processes listen on, the way each system tells: lsof on a Mac, netstat on Windows, /proc on Linux
// (where lsof is often not installed).
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { exec } from "../lib/exec.ts";
import { heldOnWindows, listenersOf } from "../lib/netstat.ts";
import type { SystemId } from "./types.ts";

/** A port a process listens on, the name of its program, and the folder it runs in ("" = not known). */
export interface Listener {
  port: number;
  name: string;
  cwd: string;
}

async function withLsof(pids: readonly number[]): Promise<Listener[]> {
  const r = await exec("lsof", ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fpcn"], { timeoutMs: 5000 });
  const found = new Map<number, { pid: string; name: string }>();
  let [pid, name] = ["", ""];
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("c")) name = line.slice(1);
    const port = /^n.*:(\d+)$/.exec(line)?.[1];
    if (port !== undefined && !found.has(Number(port))) found.set(Number(port), { pid, name });
  }
  return Promise.all([...found].map(async ([port, { pid, name }]) => ({ port, name, cwd: /^n(.*)$/m.exec((await exec("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], { timeoutMs: 5000 })).stdout)?.[1] ?? "" })));
}

/** Sockets in /proc/net/tcp and tcp6 that listen (state 0A), by their inode: their port. */
export function listeningInodes(tables: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const table of tables)
    for (const line of table.split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10 || f[3] !== "0A") continue;
      const port = Number.parseInt(f[1]!.split(":").at(-1)!, 16);
      if (port > 0) out.set(f[9]!, port);
    }
  return out;
}

export interface ProcFs {
  read(path: string): string;
  list(path: string): string[];
  link(path: string): string;
}
const realProc: ProcFs = { read: (p) => readFileSync(p, "utf8"), list: (p) => readdirSync(p), link: (p) => readlinkSync(p) };

/** Linux: from /proc, which every Linux has. Only processes of this user can be looked into, which is all the app starts. */
export function fromProc(pids: readonly number[], proc: ProcFs = realProc): Listener[] {
  const tables = ["/proc/net/tcp", "/proc/net/tcp6"].map((t) => {
    try {
      return proc.read(t);
    } catch {
      return "";
    }
  });
  const ports = listeningInodes(tables);
  const out = new Map<number, Listener>();
  for (const pid of pids) {
    let fds: string[] = [];
    try {
      fds = proc.list(`/proc/${pid}/fd`);
    } catch {
      continue; // gone, or not ours
    }
    const at = (what: () => string) => {
      try {
        return what();
      } catch {
        return "";
      }
    };
    for (const fd of fds) {
      const inode = /^socket:\[(\d+)\]$/.exec(at(() => proc.link(`/proc/${pid}/fd/${fd}`)))?.[1];
      const port = inode === undefined ? undefined : ports.get(inode);
      if (port === undefined || out.has(port)) continue;
      out.set(port, { port, name: at(() => proc.read(`/proc/${pid}/comm`)).trim(), cwd: at(() => proc.link(`/proc/${pid}/cwd`)) });
    }
  }
  return [...out.values()];
}

export function portParts(id: SystemId) {
  return {
    async listening(pids: readonly number[]): Promise<Listener[]> {
      if (pids.length === 0) return [];
      // Windows tells no folder a program runs in: it is named by its program.
      if (id === "windows") {
        const { held, names } = await heldOnWindows((program, args) => exec(program, args, { timeoutMs: 5000 }));
        return [...listenersOf(held, names, pids)].map(([port, name]) => ({ port, name, cwd: "" }));
      }
      return id === "mac" ? withLsof(pids) : fromProc(pids);
    },
    /** Only the ports, smallest first: on a Mac without asking each program for its folder. */
    async listeningPorts(pids: readonly number[]): Promise<number[]> {
      if (pids.length === 0) return [];
      if (id !== "mac") return [...new Set((await this.listening(pids)).map((l) => l.port))].sort((a, b) => a - b);
      const r = await exec("lsof", ["-nP", "-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-Fn"], { timeoutMs: 5000 });
      return [...r.stdout.matchAll(/^n.*:(\d+)$/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
    },
  };
}
