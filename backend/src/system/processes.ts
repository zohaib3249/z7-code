// Processes and their ports: who runs, who started whom, and who holds which connection. A Mac asks lsof and ps,
// Linux ss and /proc, Windows netstat, tasklist and PowerShell. Callers hand in how a program is run, so this stays
// free of the app's own runner and can be tried with made-up answers.
import { readlinkSync } from "node:fs";
import { childHolds } from "../lib/lockLinux.ts";
import { type Held, heldOnWindows, hostPort, readNetstat } from "../lib/netstat.ts";
import { powershellArgs } from "../lib/onWindows.ts";
import { powershellPath, psArgs, psList, system32 } from "../lib/powershell.ts";
import type { Read } from "./computer.ts";
import type { SystemId } from "./types.ts";

/** A process with what it uses: CPU in % of one core, as `ps` says it, and memory in bytes. */
export interface UsageProc {
  pid: number;
  parent: number;
  cpu: number;
  memory: number;
  path: string;
}
/** Something that waits for connections on this computer. */
export interface Listening {
  host: string;
  port: number;
  /** Null = it belongs to another user of the computer. */
  program: string | null;
}
/** Who holds a connection or listener: "127.0.0.1:52000->127.0.0.1:5400", as `lsof -Fn` writes it. */
export interface Holder {
  pid: number;
  name: string;
}
export interface TreeProc {
  pid: number;
  parent: number;
  name: string;
  /** When it started, in ms. Only on Windows. */
  created?: number;
}
/** Runs a program for at most `timeoutMs`. */
export type Run = (program: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string; missing?: boolean; timedOut?: boolean }>;

export interface ProcessesSide {
  /** Every process with what it uses. Empty = it could not be read. */
  usage(read: Read): Promise<UsageProc[]>;
  /** What waits for connections here, as often as it is seen. Only the user's own programs have a name. Null = it can't be told. */
  listening(run: Run): Promise<Listening[] | null>;
  /** The program at the other end of a connection from port `from` to port `to`, both at `host`. Null = none, or it can't be told. */
  programAt(host: string, from: number, to: number, run: Run): Promise<string | null>;
  /** For ws/peer.ts: who holds connections from `port` and at the web server in front (`front`), and every process. */
  peerLook(port: number, front: number, run: Run): Promise<{ direct: Holder[]; front: Holder[]; procs: TreeProc[] }>;
  /** Does a process below the app hold a connection from `port`, as only Linux can tell by itself? False = not seen, or it can't look so. */
  childHolds(port: number, isBelow: (pid: number) => boolean, pids: readonly number[]): boolean;
}

// ---------- readers ----------

export const PS_USAGE = ["-axo", "pid=,ppid=,pcpu=,rss=,comm="];
export const readProcs = (said: string): UsageProc[] => [...said.matchAll(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), cpu: Number(m[3]), memory: Number(m[4]) * 1024, path: m[5]! }));

// Windows has no `ps`: CPU (in % of one core, as `ps` says it) and private memory per process, and who started which.
// `_Total` and `Idle` are no processes, and both have the id 0.
export const WIN_PROCS = `$perf = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -ne '_Total' -and $_.Name -ne 'Idle' } | ForEach-Object { $perf[[int]$_.IDProcess] = $_ }
Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne 0 } | ForEach-Object { $p = $perf[[int]$_.ProcessId]; [pscustomobject]@{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; cpu = $(if ($p) { [double]$p.PercentProcessorTime } else { 0 }); memory = $(if ($p) { [double]$p.WorkingSetPrivate } else { 0 }); path = $(if ($_.ExecutablePath) { $_.ExecutablePath } else { $_.Name }) } } | ConvertTo-Json -Compress`;

/** What WIN_PROCS wrote. One process alone is no list there. */
export function readWindowsProcs(said: string): UsageProc[] {
  let data: unknown;
  try {
    data = JSON.parse(said.trim() || "[]");
  } catch {
    return [];
  }
  return ((Array.isArray(data) ? data : [data]) as Partial<Record<keyof UsageProc, unknown>>[])
    .filter((p) => typeof p?.pid === "number")
    .map((p) => ({ pid: p.pid as number, parent: Number(p.parent) || 0, cpu: Number(p.cpu) || 0, memory: Number(p.memory) || 0, path: String(p.path ?? "") }));
}

export function ofLsof(text: string): Listening[] {
  const found: Listening[] = [];
  let program: string | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("c")) program = line.slice(1).replaceAll("\\x20", " ");
    const at = line.startsWith("n") ? /^n(.+):(\d+)$/.exec(line) : null;
    if (at) found.push({ host: at[1]!.replace(/^\[|\]$/g, ""), port: Number(at[2]), program });
  }
  return found;
}

/** Windows: what netstat and tasklist tell, as `ofLsof` gives it. Program names without ".exe", as on a Mac. */
export function listeningOnWindows({ held, names }: { held: readonly Held[]; names: ReadonlyMap<number, string> }): Listening[] {
  return held.flatMap((h) => {
    if (h.listens === null) return [];
    return [{ host: hostPort(h.name).host, port: h.listens, program: names.get(h.pid)?.replace(/\.exe$/i, "") ?? null }];
  });
}

/** One line of `ss -Htnp` of Linux, or `ss -Hltnp` without the first column. */
interface SsRow {
  state: string;
  local: string;
  peer: string;
  program: string | null;
  pid: number | null;
}
/** `ss -Htnp` (with `listening`: `ss -Hltnp`). Its addresses can carry the network after a %: "0.0.0.0%lo:53". */
export function readSs(said: string): SsRow[] {
  return said.split("\n").flatMap((line) => {
    const words = line.trim().split(/\s+/);
    if (words.length < 5) return [];
    const [state, , , local, peer] = words as [string, string, string, string, string];
    const user = /users:\(\("((?:[^"\\]|\\.)*)",pid=(\d+)/.exec(line);
    return [{ state, local: local.replace(/%[^:\]]+(?=:\d+$)/, ""), peer, program: user ? user[1]! : null, pid: user ? Number(user[2]) : null }];
  });
}
export const listeningOfSs = (said: string): Listening[] =>
  readSs(said).flatMap((r) => {
    const { host, port } = hostPort(r.local);
    return r.state === "LISTEN" && port > 0 ? [{ host, port, program: r.program }] : [];
  });

/** `lsof -Fpn`: one holder for each connection it names. */
export function lsofRows(listed: string): Holder[] {
  const out: Holder[] = [];
  let pid = 0;
  for (const line of listed.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") out.push({ pid, name: line.slice(1) });
  }
  return out;
}
export const readPsTree = (said: string): TreeProc[] => [...said.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), name: m[3]!.split("/").at(-1)! }));

export const WINDOWS_TREE = "Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, @{ n = 'Created'; e = { if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } } } | ConvertTo-Json -Compress";
export const readWindowsTree = (said: string): TreeProc[] =>
  psList<{ ProcessId?: unknown; ParentProcessId?: unknown; Name?: unknown; Created?: unknown }>(said).flatMap((p) => (typeof p.ProcessId === "number" && typeof p.ParentProcessId === "number" ? [{ pid: p.ProcessId, parent: p.ParentProcessId, name: String(p.Name ?? ""), ...(typeof p.Created === "number" ? { created: p.Created } : {}) }] : []));

/** Windows: the program whose connection from `from` goes to `to`, by the name of its program. */
export function programOnWindows({ held, names }: { held: readonly Held[]; names: ReadonlyMap<number, string> }, host: string, from: number, to: number): string | null {
  const one = held.find((h) => h.name === `${host}:${from}->${host}:${to}`);
  return one === undefined ? null : (names.get(one.pid) ?? null);
}

// ---------- the three ----------

const LS_MS = 1_300;
const LOOK_MS = 5_000;

/** Windows: a page opens several connections at once, and each look takes PowerShell a second. One that began before a connection came would not know it, so those that come meanwhile share the next one. */
function windowsLooker() {
  type Look = { held: Held[]; procs: TreeProc[] };
  let looking: Promise<Look> | null = null;
  let after: Promise<Look> | null = null;
  return (run: Run): Promise<Look> => {
    const look = (): Promise<Look> =>
      (looking = Promise.all([run(system32("netstat.exe"), ["-ano"], LOOK_MS), run(powershellPath(), psArgs(WINDOWS_TREE), 8_000)])
        .then(([net, list]) => ({ held: readNetstat(net.stdout), procs: readWindowsTree(list.stdout) }))
        .finally(() => (looking = null)));
    if (looking === null) return look();
    const fresh = () => ((after = null), look());
    return (after ??= looking.then(fresh, fresh));
  };
}

function posixPeerLook(lsof: string, ps: string): ProcessesSide["peerLook"] {
  return async (port, front, run) => {
    // The page usually comes through the small web server in front: then those who talk to that one count.
    const [direct, atFront, tree] = await Promise.all([
      run(lsof, ["-nP", "-a", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fpn"], LOOK_MS),
      run(lsof, ["-nP", "-a", `-iTCP:${front}`, "-Fpn"], LOOK_MS),
      run(ps, ["-axo", "pid=,ppid=,comm="], LOOK_MS),
    ]);
    return { direct: lsofRows(direct.stdout), front: lsofRows(atFront.stdout), procs: readPsTree(tree.stdout) };
  };
}

export function makeProcesses(id: SystemId): ProcessesSide {
  if (id === "windows") {
    const windowsLook = windowsLooker();
    return {
      usage: async (read) => readWindowsProcs((await read("powershell.exe", powershellArgs(WIN_PROCS))) ?? ""),
      async listening(run) {
        let failed = false;
        const found = await heldOnWindows(async (program, args) => {
          const r = await run(program, args, 3 * LS_MS);
          if (r.missing || r.timedOut || r.code !== 0) failed = true;
          return r;
        });
        return failed ? null : listeningOnWindows(found);
      },
      programAt: async (host, from, to, run) => programOnWindows(await heldOnWindows((program, args) => run(program, args, LOOK_MS)), host, from, to),
      // Both sides of a connection are in netstat's one list.
      async peerLook(_port, _front, run) {
        const { held, procs } = await windowsLook(run);
        return { direct: held, front: held, procs };
      },
      childHolds: () => false,
    };
  }
  if (id === "mac") {
    return {
      usage: async (read) => readProcs((await read("/bin/ps", PS_USAGE)) ?? ""),
      async listening(run) {
        const r = await run("/usr/sbin/lsof", ["-nP", "+c", "0", "-iTCP", "-sTCP:LISTEN", "-Fcn"], LS_MS);
        // It also fails when there is nothing to tell.
        return r.missing || r.timedOut || r.code === null ? null : ofLsof(r.stdout);
      },
      async programAt(host, from, to, run) {
        const r = await run("/usr/sbin/lsof", ["-nP", "+c", "0", "-a", `-iTCP@${host}:${from}`, "-sTCP:ESTABLISHED", "-Fpcn"], LOOK_MS);
        let [pid, name] = ["", ""];
        for (const line of r.stdout.split("\n")) {
          if (line.startsWith("p")) pid = line.slice(1);
          else if (line.startsWith("c")) name = line.slice(1);
          else if (line === `n${host}:${from}->${host}:${to}`) {
            const { stdout } = await run("/bin/ps", ["-o", "comm=", "-p", pid], LOOK_MS);
            return `${name} ${stdout.trim()}`;
          }
        }
        return null;
      },
      peerLook: posixPeerLook("lsof", "ps"),
      childHolds: () => false,
    };
  }
  return {
    usage: async (read) => readProcs((await read("ps", PS_USAGE)) ?? ""),
    // lsof is often not installed on Linux; ss is part of the system.
    async listening(run) {
      const r = await run("ss", ["-Hltnp"], LS_MS);
      return r.missing || r.timedOut || r.code !== 0 ? null : listeningOfSs(r.stdout);
    },
    async programAt(host, from, to, run) {
      const r = await run("ss", ["-Htnp"], LOOK_MS);
      const one = readSs(r.stdout).find((row) => row.local === `${host}:${from}` && row.peer === `${host}:${to}`);
      if (one?.program == null || one.pid === null) return null;
      // The file it runs from, as a Mac's `ps` tells it: a program can call itself anything.
      let file = "";
      try {
        file = readlinkSync(`/proc/${one.pid}/exe`);
      } catch {
        // another user's, or gone
      }
      return `${one.program} ${file}`.trim();
    },
    peerLook: posixPeerLook("lsof", "ps"),
    // Every program behind the lock stays below this app there, so those are all to look at.
    childHolds: (port, isBelow, pids) => childHolds(port, isBelow, pids),
  };
}
