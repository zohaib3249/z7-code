import { exec } from "../lib/exec.ts";
import { childHolds } from "../lib/lockLinux.ts";
import { readNetstat } from "../lib/netstat.ts";
import { powershellPath, psArgs, psList, system32 } from "../lib/powershell.ts";
import { VITE_DEV_PORT } from "./origin.ts";

/** They pass on what is inside a container, and an agent may start one. */
const PASSES_ON = /docker|vpnkit|orbstack|limactl|gvproxy|podman|qemu|krunkit|vfkit/i;

/**
 * Is a program at the other end of this connection that Z7 Code itself started, such as a command of an
 * agent? The address a page sends can be made up by a program; where it was started from can not, unless it cut itself loose; for that there is
 * the lock (`lib/lock.ts`), and this is the second look.
 * What can't be found out counts as no.
 */
export async function isOwnChild(remotePort: number | undefined, me = process.pid): Promise<boolean> {
  if (remotePort === undefined) return false;
  if (process.platform === "win32") return isOwnChildOnWindows(remotePort, me);
  // The page usually comes through the small web server in front: then those who talk to that one count.
  const [direct, front, tree] = await Promise.all([
    exec("lsof", ["-nP", "-a", `-iTCP:${remotePort}`, "-sTCP:ESTABLISHED", "-Fpn"], { timeoutMs: 5000 }),
    exec("lsof", ["-nP", "-a", `-iTCP:${VITE_DEV_PORT}`, "-Fpn"], { timeoutMs: 5000 }),
    exec("ps", ["-axo", "pid=,ppid=,comm="], { timeoutMs: 5000 }),
  ]);
  const procs = [...tree.stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), name: m[3]!.split("/").at(-1)! }));
  return decide(remotePort, rows(direct.stdout), rows(front.stdout), procs, me);
}

/**
 * Windows has no lock, so this is the only look. `netstat` says who holds which connection, and PowerShell who started whom.
 * A program whose parent ended is cut loose there, and counts as no.
 */
async function isOwnChildOnWindows(remotePort: number, me: number): Promise<boolean> {
  const { held, procs } = await windowsLook();
  return decide(remotePort, held, held, procs, me);
}
type Look = { held: ReturnType<typeof readNetstat>; procs: Proc[] };
let looking: Promise<Look> | null = null;
let after: Promise<Look> | null = null;
/**
 * A page opens several connections at once, and each look takes PowerShell a second. One that began before a connection
 * came would not know it, so those that come meanwhile share the next one.
 */
function windowsLook(): Promise<Look> {
  const look = (): Promise<Look> =>
    (looking = Promise.all([exec(system32("netstat.exe"), ["-ano"], { timeoutMs: 5000 }), exec(powershellPath(), psArgs(WINDOWS_TREE), { timeoutMs: 8000 })])
      .then(([net, list]) => ({ held: readNetstat(net.stdout), procs: readWindowsTree(list.stdout) }))
      .finally(() => (looking = null)));
  if (looking === null) return look();
  const fresh = () => ((after = null), look());
  return (after ??= looking.then(fresh, fresh));
}
interface Proc {
  pid: number;
  parent: number;
  name: string;
  /** When it started, in ms. Only on Windows. */
  created?: number;
}
export const WINDOWS_TREE = "Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, @{ n = 'Created'; e = { if ($_.CreationDate) { [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() } } } | ConvertTo-Json -Compress";
export const readWindowsTree = (said: string): Proc[] =>
  psList<{ ProcessId?: unknown; ParentProcessId?: unknown; Name?: unknown; Created?: unknown }>(said).flatMap((p) => (typeof p.ProcessId === "number" && typeof p.ParentProcessId === "number" ? [{ pid: p.ProcessId, parent: p.ParentProcessId, name: String(p.Name ?? ""), ...(typeof p.Created === "number" ? { created: p.Created } : {}) }] : []));

/** `direct` = who holds connections from this port, `front` = those at the small web server in front, `procs` = all that run. */
export function decide(remotePort: number, direct: readonly { pid: number; name: string }[], front: readonly { pid: number; name: string }[], procs: readonly Proc[], me: number): boolean {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const passing = new Set(procs.filter((p) => PASSES_ON.test(p.name)).map((p) => p.pid));
  const isBelow = (pid: number) => {
    for (let child = byPid.get(pid), n = 0; child !== undefined && child.parent > 1 && n < 100; n++) {
      const up = byPid.get(child.parent);
      // Windows gives a number again once its process ended: a "parent" that started after its child is another process.
      if (up?.created !== undefined && child.created !== undefined && up.created > child.created) return false;
      if (child.parent === me) return true;
      child = up;
    }
    return false;
  };
  const isChild = (pid: number) => passing.has(pid) || isBelow(pid);
  // Every program behind the lock stays below this app there, so those are all to look at. Docker is closed to them.
  if (process.platform === "linux" && childHolds(remotePort, isBelow, [...byPid.keys()])) return true;
  const callers = holders(direct, remotePort);
  if (callers.some(isChild)) return true;
  const frontPids = new Set(front.filter(({ name }) => name.endsWith(`:${VITE_DEV_PORT}`) && !name.includes("->")).map((r) => r.pid));
  return callers.some((pid) => frontPids.has(pid)) && front.some(({ pid, name }) => name.endsWith(`->127.0.0.1:${VITE_DEV_PORT}`) && isChild(pid));
}

/** Who opened a connection from this port. */
const holders = (listed: readonly { pid: number; name: string }[], port: number) => listed.filter(({ name }) => new RegExp(`:${port}->`).test(name)).map((r) => r.pid);

function rows(listed: string): { pid: number; name: string }[] {
  const out: { pid: number; name: string }[] = [];
  let pid = 0;
  for (const line of listed.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") out.push({ pid, name: line.slice(1) });
  }
  return out;
}
