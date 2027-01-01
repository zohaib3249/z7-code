import { execFileSync, spawn } from "node:child_process";
import { execAway } from "./away.ts";
import { isWindows } from "./onWindows.ts";

const PS = ["-axo", "pid=,ppid=,pgid=,lstart="];
// Windows has no `ps`. The start time tells a reused pid apart, as `lstart` does; System processes have none.
const WIN_PS = ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n='Started';e={if($_.CreationDate){$_.CreationDate.ToFileTimeUtc().ToString()}else{'0'}}} | ConvertTo-Json -Compress"];
const POWERSHELL = "powershell.exe";

export interface ProcessRow {
  pid: number;
  parent: number;
  group: number;
  /** Start time as `ps` prints it. A reused pid has another one. */
  started: string;
}

/**
 * Every process on this computer. Synchronous, so it also works while Node is exiting. Empty if `ps` fails (a busy
 * computer): that says nothing about what runs, so what was known before still counts.
 */
export function listProcesses(): ProcessRow[] {
  try {
    if (isWindows()) return parseWindowsProcesses(execFileSync(POWERSHELL, WIN_PS, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }));
    const out = execFileSync("ps", PS, { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, maxBuffer: 16 * 1024 * 1024 });
    return parseProcesses(out);
  } catch (err) {
    console.error(`could not list processes: ${String(err)}`);
    return [];
  }
}

/** The same without holding up everything else while `ps` runs. */
export async function processesNow(): Promise<ProcessRow[]> {
  if (isWindows()) {
    const w = await execAway(POWERSHELL, WIN_PS, { timeoutMs: 10_000 });
    return w.code === 0 ? parseWindowsProcesses(w.stdout) : [];
  }
  const r = await execAway("ps", PS, { env: { ...process.env, LC_ALL: "C" }, timeoutMs: 5_000 });
  return r.code === 0 ? parseProcesses(r.stdout) : [];
}

export function parseProcesses(out: string): ProcessRow[] {
  return [...out.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), started: m[4]! }));
}

/** What PowerShell lists on Windows. There are no process groups there: `group` is 0. */
export function parseWindowsProcesses(out: string): ProcessRow[] {
  let data: unknown;
  try {
    data = JSON.parse(out.trim() || "[]");
  } catch {
    return [];
  }
  const rows = (Array.isArray(data) ? data : [data]) as { ProcessId?: unknown; ParentProcessId?: unknown; Started?: unknown }[];
  return rows.filter((r) => typeof r?.ProcessId === "number").map((r) => ({ pid: r.ProcessId as number, parent: typeof r.ParentProcessId === "number" ? r.ParentProcessId : 0, group: 0, started: String(r.Started ?? "0") }));
}

/** How Windows ends a process and everything under it: there are no groups and no signals. */
export const taskkillArgs = (pid: number): string[] => ["/PID", String(pid), "/T", "/F"];

/**
 * The process group this process leads: asked to end, or made to. On Windows the tree under it is ended for good: it
 * has no way to ask a program without a window.
 */
export function signalGroup(pid: number, signal: NodeJS.Signals = "SIGKILL", wait = false): void {
  if (isWindows()) return endTreeOnWindows(pid, wait);
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
}

function endTreeOnWindows(pid: number, wait: boolean): void {
  try {
    // Synchronous while the app ends: a process started now would not live to do it.
    if (wait) execFileSync("taskkill.exe", taskkillArgs(pid), { stdio: "ignore", timeout: 10_000, windowsHide: true });
    else spawn("taskkill.exe", taskkillArgs(pid), { stdio: "ignore", windowsHide: true }).on("error", () => {});
  } catch {
    // already gone
  }
}

/** These processes and everything under them. */
export function withDescendants(all: readonly ProcessRow[], roots: readonly number[]): ProcessRow[] {
  const found = new Set(roots);
  // Parents can come after their children in the list, so repeat until nothing is added.
  for (let size = -1; size !== found.size; ) {
    size = found.size;
    for (const p of all) if (found.has(p.parent)) found.add(p.pid);
  }
  return all.filter((p) => found.has(p.pid));
}

/** The remembered processes that still run, not strangers that got their pid, and what they started since. */
export function stillRunning(all: readonly ProcessRow[], remembered: readonly ProcessRow[]): ProcessRow[] {
  const started = new Map(remembered.map((p) => [p.pid, p.started]));
  const same = all.filter((p) => started.get(p.pid) === p.started);
  return withDescendants(all, same.map((p) => p.pid));
}

/** Kill for good. A group's leader takes its group along, which also gets a child it starts right now. */
export function killProcesses(processes: readonly ProcessRow[]): void {
  for (const p of processes) kill(p.group === p.pid && !isWindows() ? -p.pid : p.pid);
}

/** These and everything under them. When the list can't be read, at least their own groups. */
export function killTrees(pids: readonly number[]): void {
  // taskkill finds the tree itself, faster than listing every process first.
  if (isWindows()) return void pids.forEach((pid) => endTreeOnWindows(pid, true));
  killProcesses(withDescendants(listProcesses(), pids));
  for (const pid of pids) kill(-pid);
}

/** The same without holding up everything else while `ps` runs. Not for the moment the app itself ends. */
export async function killTreesSoon(pids: readonly number[]): Promise<void> {
  if (isWindows()) return void pids.forEach((pid) => endTreeOnWindows(pid, false));
  killProcesses(withDescendants(await processesNow(), pids));
  for (const pid of pids) kill(-pid);
}

/** End what is left of these. When the list can't be read, it is asked again a little later, or they would run on for good. */
export async function killRemembered(remembered: readonly ProcessRow[], tries = 5): Promise<void> {
  if (remembered.length === 0) return;
  const all = await processesNow();
  if (all.length > 0) killProcesses(stillRunning(all, remembered));
  else if (tries > 1) setTimeout(() => void killRemembered(remembered, tries - 1), 2000).unref();
}

function kill(target: number): void {
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // already gone
  }
}
