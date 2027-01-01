import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import { join, relative, sep } from "node:path";
import type { ComputerUse, UsePart } from "../../../shared/computer.ts";
import { execAway } from "../lib/away.ts";
import { bytesIn } from "../lib/diskUse.ts";
import { powershellArgs } from "../lib/onWindows.ts";
import { AppError } from "../lib/errors.ts";
import { appOf } from "./programs.ts";

/** Several pages share one reading. */
const FRESH_MS = 1500;
/** What is on the disk changes slowly, and to measure it takes a while. */
const DISK_MS = 10 * 60_000;
const MEASURING_MS = 15_000;

export interface UseDeps {
  dataDir: string;
  copiesFolder: () => string;
  copies: () => Promise<{ bytes: number; measuring: boolean }>;
  /** Null = there is no such chat any more. */
  titleOf: (threadId: string) => string | null;
  /** What the app started, by its first process. */
  ours: () => { agents: { pid: number; threadId: string | null }[]; programs: number[]; terminals: number[] };
  /** For tests. */
  read?: (command: string, args: string[]) => Promise<string | null>;
  me?: number;
}

interface Proc {
  pid: number;
  parent: number;
  cpu: number;
  memory: number;
  path: string;
}
const PS = ["-axo", "pid=,ppid=,pcpu=,rss=,comm="];
const readProcs = (said: string): Proc[] => [...said.matchAll(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), cpu: Number(m[3]), memory: Number(m[4]) * 1024, path: m[5]! }));

// Windows has no `ps`: CPU (in % of one core, as `ps` says it) and private memory per process, and who started which.
// `_Total` and `Idle` are no processes, and both have the id 0.
const WIN_PROCS = `$perf = @{}
Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -ne '_Total' -and $_.Name -ne 'Idle' } | ForEach-Object { $perf[[int]$_.IDProcess] = $_ }
Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne 0 } | ForEach-Object { $p = $perf[[int]$_.ProcessId]; [pscustomobject]@{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; cpu = $(if ($p) { [double]$p.PercentProcessorTime } else { 0 }); memory = $(if ($p) { [double]$p.WorkingSetPrivate } else { 0 }); path = $(if ($_.ExecutablePath) { $_.ExecutablePath } else { $_.Name }) } } | ConvertTo-Json -Compress`;

/** What WIN_PROCS wrote. One process alone is no list there. */
export function readWindowsProcs(said: string): Proc[] {
  let data: unknown;
  try {
    data = JSON.parse(said.trim() || "[]");
  } catch {
    return [];
  }
  return ((Array.isArray(data) ? data : [data]) as Partial<Record<keyof Proc, unknown>>[])
    .filter((p) => typeof p?.pid === "number")
    .map((p) => ({ pid: p.pid as number, parent: Number(p.parent) || 0, cpu: Number(p.cpu) || 0, memory: Number(p.memory) || 0, path: String(p.path ?? "") }));
}

/** Bytes in use, as the Activity Monitor counts: what the system can take back at once is not. Null = not understood. */
export function readMemory(said: string): number | null {
  const size = Number(/page size of (\d+) bytes/.exec(said)?.[1]);
  const pages = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(said)?.[1]);
  const used = (pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + pages("Pages occupied by compressor")) * size;
  return Number.isFinite(used) && used > 0 ? used : null;
}

const readAway = async (command: string, args: string[]) => {
  const r = await execAway(command, args, { timeoutMs: 60_000, env: { ...process.env, LC_ALL: "C" } });
  // `du` ends with 1 when a file went away meanwhile.
  return r.code === 0 || (command.endsWith("du") && r.stdout !== "") ? r.stdout : null;
};

/** What is in use on this computer now, and how much of it by this app. It only looks, and only while somebody asks. */
export class Use {
  private readonly deps: UseDeps;
  private readonly read: NonNullable<UseDeps["read"]>;
  private last: { at: number; view: Promise<ComputerUse> } | null = null;
  private room: { at: number; of: { copies: number; data: number; measuring: boolean } } | null = null;
  private measuring = false;

  constructor(deps: UseDeps) {
    this.deps = deps;
    this.read = deps.read ?? readAway;
  }

  view(): Promise<ComputerUse> {
    if (this.last === null || Date.now() - this.last.at > FRESH_MS) {
      const view = this.look();
      this.last = { at: Date.now(), view };
      view.catch(() => (this.last = null));
    }
    return this.last.view;
  }

  private async look(): Promise<ComputerUse> {
    const mac = process.platform === "darwin";
    const win = process.platform === "win32";
    const [ps, vm, disk] = await Promise.all([win ? this.read("powershell.exe", powershellArgs(WIN_PROCS)) : this.read(mac ? "/bin/ps" : "ps", PS), mac ? this.read("/usr/bin/vm_stat", []) : null, statfs(this.deps.dataDir).catch(() => null)]);
    const all = win ? readWindowsProcs(ps ?? "") : readProcs(ps ?? "");
    if (all.length === 0) throw new AppError("conflict", "What is in use could not be read. It is tried again in a few seconds.");
    const cores = Math.max(1, cpus().length);
    const share = (cpu: number) => Math.min(100, Math.round((cpu / cores) * 10) / 10);
    const sum = (of: readonly { cpu: number }[]) => of.reduce((n, p) => n + p.cpu, 0);

    const groups = this.parts(all);
    const ours = groups.flatMap((g) => g.procs);
    const total = totalmem();
    const used = Math.min(total, readMemory(vm ?? "") ?? total - freemem());
    const bytes = ours.reduce((n, p) => n + p.memory, 0);
    return {
      cpu: { all: share(sum(all)), ours: share(sum(ours)) },
      memory: { total, used, ours: Math.min(used, bytes) },
      disk: disk === null || disk.blocks === 0 ? null : { total: disk.blocks * disk.bsize, used: (disk.blocks - disk.bavail) * disk.bsize, ours: this.onDisk() },
      parts: groups.map(({ kind, chat, procs }) => ({ kind, chat, cpu: share(sum(procs)), memory: procs.reduce((n, p) => n + p.memory, 0) })).sort((a, b) => b.memory - a.memory),
    };
  }

  /** Each process belongs to the nearest one above it that is known. */
  private parts(all: readonly Proc[]): (Pick<UsePart, "kind" | "chat"> & { procs: Proc[] })[] {
    const byPid = new Map(all.map((p) => [p.pid, p]));
    const me = this.deps.me ?? process.pid;
    const roots = new Map<number, { id: string; kind: UsePart["kind"]; chat: UsePart["chat"] }>();
    // The window started this one, when it runs as an app of its own.
    const app = appOf(byPid.get(me)?.path ?? "");
    let top = me;
    for (let up = byPid.get(byPid.get(me)?.parent ?? 0); app !== null && up && appOf(up.path) === app && up.pid !== top; up = byPid.get(up.parent)) top = up.pid;
    if (top !== me) roots.set(top, { id: "window", kind: "window", chat: null });
    roots.set(me, { id: "app", kind: "app", chat: null });
    const { agents, programs, terminals } = this.deps.ours();
    for (const { pid, threadId } of agents) {
      const title = threadId === null ? null : this.deps.titleOf(threadId);
      // A chat with agents of other programs has several.
      roots.set(pid, title === null ? { id: "asking", kind: "asking", chat: null } : { id: `agent ${threadId}`, kind: "agent", chat: { id: threadId!, title } });
    }
    for (const pid of programs) roots.set(pid, { id: "programs", kind: "programs", chat: null });
    for (const pid of terminals) roots.set(pid, { id: "terminals", kind: "terminals", chat: null });

    const groups = new Map<string, Pick<UsePart, "kind" | "chat"> & { procs: Proc[] }>();
    for (const p of all) {
      const seen = new Set<number>();
      let at: Proc | undefined = p;
      while (at && !roots.has(at.pid) && !seen.has(at.pid)) {
        seen.add(at.pid);
        at = byPid.get(at.parent);
      }
      const root = at && roots.get(at.pid);
      if (!root) continue;
      const group = groups.get(root.id) ?? { kind: root.kind, chat: root.chat, procs: [] };
      group.procs.push(p);
      groups.set(root.id, group);
    }
    return [...groups.values()];
  }

  /** What is known already; measured anew beside it. */
  private onDisk() {
    const old = this.room === null || Date.now() - this.room.at > (this.room.of.measuring ? MEASURING_MS : DISK_MS);
    if (old && !this.measuring) {
      this.measuring = true;
      void this.measure()
        .catch((err: unknown) => console.error("what the app takes on the disk could not be measured", err))
        .finally(() => (this.measuring = false));
    }
    return this.room?.of ?? null;
  }
  private async measure(): Promise<void> {
    const { dataDir, copiesFolder, copies } = this.deps;
    // The copies are counted by themselves.
    const inside = relative(dataDir, copiesFolder()).split(sep)[0]!;
    if (process.platform === "win32") {
      // No `du` on Windows.
      const [data, { bytes, measuring }] = await Promise.all([bytesIn(dataDir, { skipPaths: inside === "" || inside === ".." ? [] : [join(dataDir, inside)] }), copies()]);
      this.room = { at: Date.now(), of: { copies: bytes, data, measuring } };
      return;
    }
    const without = inside === "" || inside === ".." ? [] : process.platform === "darwin" ? ["-I", inside] : [`--exclude=${inside}`];
    const [said, { bytes, measuring }] = await Promise.all([this.read(process.platform === "darwin" ? "/usr/bin/du" : "du", ["-sk", ...without, dataDir]), copies()]);
    this.room = { at: Date.now(), of: { copies: bytes, data: (Number(/^\d+/.exec(said ?? "")?.[0]) || 0) * 1024, measuring } };
  }
}
