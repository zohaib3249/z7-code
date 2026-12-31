import { execFileSync } from "node:child_process";
import { execAway } from "./away.ts";

const PS = ["-axo", "pid=,ppid=,pgid=,lstart="];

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
    const out = execFileSync("ps", PS, { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, maxBuffer: 16 * 1024 * 1024 });
    return parseProcesses(out);
  } catch (err) {
    console.error(`could not list processes: ${String(err)}`);
    return [];
  }
}

/** The same without holding up everything else while `ps` runs. */
export async function processesNow(): Promise<ProcessRow[]> {
  const r = await execAway("ps", PS, { env: { ...process.env, LC_ALL: "C" }, timeoutMs: 5_000 });
  return r.code === 0 ? parseProcesses(r.stdout) : [];
}

export function parseProcesses(out: string): ProcessRow[] {
  return [...out.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), started: m[4]! }));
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
  for (const p of processes) kill(p.group === p.pid ? -p.pid : p.pid);
}

/** These and everything under them. When the list can't be read, at least their own groups. */
export function killTrees(pids: readonly number[]): void {
  killProcesses(withDescendants(listProcesses(), pids));
  for (const pid of pids) kill(-pid);
}

/** The same without holding up everything else while `ps` runs. Not for the moment the app itself ends. */
export async function killTreesSoon(pids: readonly number[]): Promise<void> {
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
