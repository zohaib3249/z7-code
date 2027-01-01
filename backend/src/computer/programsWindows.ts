// What runs on a Windows computer, and ending it: the same page as on a Mac (programs.ts), read with PowerShell. Only the
// user's own programs of this sign-in count; services of Windows run apart from it, and what Windows itself brings is left out.
import { readdir } from "node:fs/promises";
import { cpus } from "node:os";
import { win32 } from "node:path";
import type { AppRow, ProgramRow, ProgramsView } from "../../../shared/computer.ts";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { readNetstat } from "../lib/netstat.ts";
import { openScript, powershellPath, psArgs, psList, system32 } from "../lib/powershell.ts";
import { RUNS_OTHERS } from "./programs.ts";

const LATE_MS = 10_000;
const ENDS_MS = 4000;
const LOOK_MS = 250;
const BACK_MS = 1500;
const FRESH_MS = 1500;
const TINY = 3 * 1024 * 1024;

/** What it needs of Windows. For tests it is made up. */
export interface WindowsHost {
  /** What a program says. Null = it failed. */
  read(command: string, args: string[]): Promise<string | null>;
  act(command: string, args: string[]): Promise<boolean>;
  /** The process with this number still runs. */
  alive(pid: number): boolean;
  wait(ms: number): Promise<void>;
  /** The folders of the start menu, where its shortcuts are. */
  menus: string[];
}

export const realWindows = (env: NodeJS.ProcessEnv = process.env): WindowsHost => ({
  read: async (command, args) => {
    const r = await exec(command, args, { timeoutMs: LATE_MS });
    return r.code === 0 ? r.stdout : null;
  },
  act: async (command, args) => (await exec(command, args, { timeoutMs: LATE_MS })).code === 0,
  alive: (pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  },
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  menus: [env.ProgramData && win32.join(env.ProgramData, "Microsoft\\Windows\\Start Menu\\Programs"), env.APPDATA && win32.join(env.APPDATA, "Microsoft\\Windows\\Start Menu\\Programs")].filter((f): f is string => !!f),
});

export interface WinProc {
  pid: number;
  parent: number;
  /** "chrome.exe" */
  name: string;
  /** Null = Windows doesn't say: another user's, or one of the system. */
  path: string | null;
  /** Bytes. */
  memory: number;
  /** When it started, in ms. */
  created: number;
  /** Processor time so far, in units of 100 ns. */
  time: number;
  session: number;
  /** What its window says it is ("Google Chrome"). Null = it has no window. */
  window: string | null;
  /** Only for Node, Python and their like: which script they run. */
  line: string | null;
}

/** All processes at once. A command line only of those that run scripts: the rest may have secrets on it. */
export const WINDOWS_PROCS = `$w = @{}
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $w[[int]$_.Id] = [string]$_.Description }
Get-CimInstance Win32_Process | ForEach-Object {
  [pscustomobject]@{ p = $_.ProcessId; u = $_.ParentProcessId; n = $_.Name; x = $_.ExecutablePath; m = $_.WorkingSetSize
    c = if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
    t = $_.KernelModeTime + $_.UserModeTime; s = $_.SessionId
    w = if ($w.ContainsKey([int]$_.ProcessId)) { $w[[int]$_.ProcessId] } else { $null }
    l = if ($_.Name -match '^(${RUNS_OTHERS.source.replace(/^\^\(|\)\$$/g, "")})\\.exe$') { $_.CommandLine } else { $null } }
} | ConvertTo-Json -Compress`;

export function readWinProcs(said: string | null): WinProc[] {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return psList<Record<string, unknown>>(said).flatMap((r) =>
    typeof r.p === "number" && typeof r.u === "number"
      ? [{ pid: r.p, parent: r.u, name: String(r.n ?? ""), path: typeof r.x === "string" && r.x !== "" ? r.x : null, memory: num(r.m), created: num(r.c), time: num(r.t), session: num(r.s), window: typeof r.w === "string" ? r.w : null, line: typeof r.l === "string" ? r.l : null }]
      : [],
  );
}

/** Windows itself, and what stands between a program and what started it. */
const SYSTEM = /^[a-z]:\\windows\\/i;
const TOOL = /^(cmd|powershell|pwsh|conhost|openconsole|bash|sh|git|ssh-agent|wsl|wslhost)\.exe$/i;

/** "server.js (node)" for one that runs a script; else the name of its program. */
export function winNameOf(p: Pick<WinProc, "name" | "line">): string {
  const name = p.name.replace(/\.exe$/i, "");
  if (!RUNS_OTHERS.test(name) || p.line === null) return name;
  const rest = p.line.replace(/^("[^"]*"|\S+)/, "");
  const script = /(?:^|\s)-m\s+([\w.]+)/.exec(rest)?.[1] ?? /(?:^|[\s\\/"])([\w@.-]+\.(?:[cm]?[jt]s|py|rb|jar|php|pl))(?=[\s"]|$)/.exec(rest)?.[1];
  return script ? `${script} (${name})` : name;
}

export interface WinProgram extends ProgramRow {
  procs: WinProc[];
}

/**
 * One row for a program with all its processes: an app is one with its helpers (they have the same program file). One that
 * runs a script is a row of its own. `cpu` says how much processor time each had since the last look.
 */
export function groupWindows(all: readonly WinProc[], me: number, ports: ReadonlyMap<number, number[]>, cpu: (p: WinProc) => number): WinProgram[] {
  const byPid = new Map(all.map((p) => [p.pid, p]));
  // A number is given again once its process ended: a "parent" that started after its child is another one.
  const upOf = (p: WinProc) => {
    const up = byPid.get(p.parent);
    return up && up.pid !== p.pid && up.created <= p.created ? up : undefined;
  };
  const above = new Set<number>();
  for (let p = byPid.get(me); p && !above.has(p.pid); p = upOf(p)) above.add(p.pid);
  const ours = (p: WinProc) => {
    for (let at: WinProc | undefined = p, n = 0; at && n < 100; at = upOf(at), n++) if (at.pid === me) return true;
    return false;
  };
  const session = byPid.get(me)?.session;
  const groups = new Map<string, WinProc[]>();
  for (const p of all) {
    const id = ours(p) ? "z7" : p.path === null || p.session !== session || SYSTEM.test(p.path) || (TOOL.test(p.name) && !ports.has(p.pid)) ? null : RUNS_OTHERS.test(p.name.replace(/\.exe$/i, "")) ? `${p.pid} ${p.created}` : p.path.toLowerCase();
    if (id !== null) groups.set(id, [...(groups.get(id) ?? []), p]);
  }
  const rows: WinProgram[] = [];
  for (const [id, procs] of groups) {
    const app = procs.some((p) => p.window !== null);
    const listens = [...new Set(procs.flatMap((p) => ports.get(p.pid) ?? []))].sort((a, b) => a - b);
    const memory = procs.reduce((n, p) => n + p.memory, 0);
    if (id !== "z7" && !app && memory < TINY && listens.length === 0) continue;
    procs.sort((a, b) => a.created - b.created);
    const first = procs[0]!;
    rows.push({
      id,
      name: id === "z7" ? "Z7 Code and its agents" : (procs.find((p) => p.window)?.window ?? winNameOf(first)),
      kind: id !== "z7" && app ? "app" : "background",
      memory,
      cpu: Math.min(100, Math.round(procs.reduce((n, p) => n + cpu(p), 0) * 10) / 10),
      ports: listens,
      since: new Date(first.created || Date.now()).toISOString(),
      locked: id === "z7" ? "Ending it here would cut you off. Stop agents in their chats." : procs.some((p) => above.has(p.pid)) ? "Z7 Code runs inside of it, so ending it would close Z7 Code too." : null,
      service: false,
      procs,
    });
  }
  return rows.sort((a, b) => b.memory - a.memory);
}

/** The arguments for `taskkill`: all processes at once. `force` with what they started. */
export const taskkillArgs = (pids: readonly number[], force: boolean): string[] => [...(force ? ["/F", "/T"] : []), ...pids.flatMap((pid) => ["/PID", String(pid)])];

/** Shortcuts in the start menu, by name. Those that remove a program are left out. */
export async function menuApps(folders: readonly string[]): Promise<AppRow[]> {
  const found = await Promise.all(folders.map(async (f) => ((await readdir(f, { recursive: true }).catch(() => [])) as string[]).filter((n) => /\.lnk$/i.test(n)).map((n) => ({ path: win32.join(f, n), name: win32.basename(n).slice(0, -4) }))));
  const seen = new Set<string>();
  return found
    .flat()
    .filter((a) => !/uninstall|deinstall/i.test(a.name) && !seen.has(a.name.toLowerCase()) && seen.add(a.name.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Switches the screens off, as their own power button does. Any mouse move brings them back. */
const DISPLAY_OFF = `Add-Type -Namespace Z7 -Name Screen -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr w, uint m, System.IntPtr a, System.IntPtr b);'
[void][Z7.Screen]::PostMessage([System.IntPtr]0xFFFF, 0x0112, [System.IntPtr]0xF170, [System.IntPtr]2)`;

/** The page "Running now" on Windows. Only for the user: no agent gets here without their yes. */
export class WindowsPrograms {
  private readonly host: WindowsHost;
  private readonly me: number;
  private readonly cores = Math.max(1, cpus().length);
  private last: { at: number; list: Promise<WinProgram[]> } | null = null;
  /** Processor time of each process at the last look, to tell how busy it is now. */
  private times = new Map<string, { time: number; at: number }>();

  constructor(host: WindowsHost, me = process.pid) {
    this.host = host;
    this.me = me;
  }

  async view(): Promise<ProgramsView> {
    const list = await this.list();
    return { programs: list.map(({ procs: _procs, ...row }) => row), volume: null, windows: true };
  }

  private list(fresh = false): Promise<WinProgram[]> {
    if (fresh || this.last === null || Date.now() - this.last.at > FRESH_MS) {
      const list = this.look();
      this.last = { at: Date.now(), list };
      list.catch(() => (this.last = null));
    }
    return this.last!.list;
  }

  private async procs(): Promise<WinProc[]> {
    return readWinProcs(await this.host.read(powershellPath(), psArgs(WINDOWS_PROCS)));
  }

  private async look(): Promise<WinProgram[]> {
    const [all, net] = await Promise.all([this.procs(), this.host.read(system32("netstat.exe"), ["-ano"])]);
    if (all.length === 0) throw new AppError("conflict", "What runs on this computer could not be read. Try again in a moment.");
    const ports = new Map<number, number[]>();
    for (const h of readNetstat(net ?? "")) if (h.listens !== null && !ports.get(h.pid)?.includes(h.listens)) ports.set(h.pid, [...(ports.get(h.pid) ?? []), h.listens]);
    const now = Date.now();
    const before = this.times;
    this.times = new Map(all.map((p) => [`${p.pid} ${p.created}`, { time: p.time, at: now }]));
    const cpu = (p: WinProc) => {
      const was = before.get(`${p.pid} ${p.created}`);
      if (!was || now <= was.at) return 0;
      return Math.max(0, ((p.time - was.time) / ((now - was.at) * 10_000) / this.cores) * 100);
    };
    return groupWindows(all, this.me, ports, cpu);
  }

  /** `force` = without letting it save. Says what came of it. */
  async end(id: string, force: boolean): Promise<{ said: string; gone: boolean }> {
    const program = (await this.list(true)).find((p) => p.id === id);
    if (!program) return { said: "It is not running any more.", gone: true };
    if (program.locked !== null) throw new AppError("conflict", program.locked);
    const { name, procs, kind } = program;
    const taskkill = system32("taskkill.exe");
    const pids = (list: readonly WinProc[]) => list.map((p) => p.pid);
    // Those that have to be gone for it to be over: the windows of an app; its helpers go with them.
    const mains = kind === "app" ? procs.filter((p) => p.window !== null) : procs;
    if (force) await this.host.act(taskkill, taskkillArgs(pids(procs), true));
    // Without /F Windows asks the windows to close, as their X does, so the app can save or ask first. A program without a window can only be ended.
    else if (!(await this.host.act(taskkill, taskkillArgs(pids(mains), false)))) {
      if (kind === "app") return { said: `${name} could not be asked to quit. Force quit ends it at once.`, gone: false };
      await this.host.act(taskkill, taskkillArgs(pids(procs), true));
    }
    if (!(await this.over(mains))) {
      if (force || kind !== "app") throw new AppError("conflict", `${name} could not be ended. Windows did not allow it, or it hangs. Restarting the computer ends it.`);
      return { said: `${name} was asked to quit and still runs. It may be asking on the computer’s screen whether to save. Force quit ends it at once.`, gone: false };
    }
    await this.host.wait(BACK_MS);
    const path = procs[0]!.path?.toLowerCase();
    const back = path !== undefined && (await this.procs()).some((p) => p.path?.toLowerCase() === path && !procs.some((q) => q.pid === p.pid) && p.created > procs[0]!.created);
    if (back) return { said: `${name} ended, but another program started it again right away.`, gone: false };
    return { said: `${name} is closed.`, gone: true };
  }
  private async over(procs: readonly WinProc[]): Promise<boolean> {
    for (let waited = 0; ; waited += LOOK_MS) {
      if (!procs.some((p) => this.host.alive(p.pid))) return true;
      if (waited >= ENDS_MS) return false;
      await this.host.wait(LOOK_MS);
    }
  }

  apps(): Promise<AppRow[]> {
    return menuApps(this.host.menus);
  }
  async open(path: string): Promise<{ said: string }> {
    const app = (await this.apps()).find((a) => a.path === path);
    if (!app) throw new AppError("not_found", "This app is not on the computer any more. Reload the page to see what is there.");
    if (!(await this.host.act(powershellPath(), psArgs(openScript(app.path))))) throw new AppError("conflict", `${app.name} could not be opened. Try it on the computer itself; Windows may be asking something there.`);
    return { said: `${app.name} is open on the computer.` };
  }

  async setVolume(): Promise<void> {
    throw new AppError("conflict", "The volume can’t be changed from here on Windows. Use the sound icon on the taskbar of the computer.");
  }

  async rest(what: "display" | "sleep"): Promise<void> {
    const done = what === "sleep" ? await this.host.act(system32("rundll32.exe"), ["powrprof.dll,SetSuspendState", "0,1,0"]) : await this.host.act(powershellPath(), psArgs(DISPLAY_OFF));
    if (!done) throw new AppError("conflict", what === "sleep" ? "The computer could not be put to sleep. Try again, or do it on the computer." : "The display could not be switched off. Try again, or do it on the computer.");
  }
}
