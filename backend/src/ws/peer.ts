import { exec } from "../lib/exec.ts";
import { system } from "../system/index.ts";
import type { TreeProc } from "../system/processes.ts";
import { VITE_DEV_PORT } from "./origin.ts";

export { readWindowsTree, WINDOWS_TREE } from "../system/processes.ts";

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
  // Windows has no lock, so there this is the only look. A program whose parent ended is cut loose there, and counts as no.
  const { direct, front, procs } = await system.processes.peerLook(remotePort, VITE_DEV_PORT, (program, args, timeoutMs) => exec(program, args, { timeoutMs }));
  return decide(remotePort, direct, front, procs, me);
}
type Proc = TreeProc;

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
  // Linux: every program behind the lock stays below this app there, so those are all to look at. Docker is closed to them.
  if (system.processes.childHolds(remotePort, isBelow, [...byPid.keys()])) return true;
  const callers = holders(direct, remotePort);
  if (callers.some(isChild)) return true;
  const frontPids = new Set(front.filter(({ name }) => name.endsWith(`:${VITE_DEV_PORT}`) && !name.includes("->")).map((r) => r.pid));
  return callers.some((pid) => frontPids.has(pid)) && front.some(({ pid, name }) => name.endsWith(`->127.0.0.1:${VITE_DEV_PORT}`) && isChild(pid));
}

/** Who opened a connection from this port. */
const holders = (listed: readonly { pid: number; name: string }[], port: number) => listed.filter(({ name }) => new RegExp(`:${port}->`).test(name)).map((r) => r.pid);
