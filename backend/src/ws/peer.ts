import { exec } from "../lib/exec.ts";
import { childHolds } from "../lib/lockLinux.ts";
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
  // The page usually comes through the small web server in front: then those who talk to that one count.
  const [direct, front, tree] = await Promise.all([
    exec("lsof", ["-nP", "-a", `-iTCP:${remotePort}`, "-sTCP:ESTABLISHED", "-Fpn"], { timeoutMs: 5000 }),
    exec("lsof", ["-nP", "-a", `-iTCP:${VITE_DEV_PORT}`, "-Fpn"], { timeoutMs: 5000 }),
    exec("ps", ["-axo", "pid=,ppid=,comm="], { timeoutMs: 5000 }),
  ]);
  const all = [...tree.stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)];
  const parents = new Map(all.map((m) => [Number(m[1]), Number(m[2])]));
  const passing = new Set(all.filter((m) => PASSES_ON.test(m[3]!.split("/").at(-1)!)).map((m) => Number(m[1])));
  const isBelow = (pid: number) => {
    for (let at = parents.get(pid), n = 0; at !== undefined && at > 1 && n < 100; at = parents.get(at), n++) if (at === me) return true;
    return false;
  };
  const isChild = (pid: number) => passing.has(pid) || isBelow(pid);
  // Every program behind the lock stays below this app there, so those are all to look at. Docker is closed to them.
  if (process.platform === "linux" && childHolds(remotePort, isBelow, [...parents.keys()])) return true;
  const callers = holders(direct.stdout, remotePort);
  if (callers.some(isChild)) return true;
  const frontPids = new Set(rows(front.stdout).filter(({ name }) => name.endsWith(`:${VITE_DEV_PORT}`) && !name.includes("->")).map((r) => r.pid));
  return callers.some((pid) => frontPids.has(pid)) && rows(front.stdout).some(({ pid, name }) => name.endsWith(`->127.0.0.1:${VITE_DEV_PORT}`) && isChild(pid));
}

/** Who opened a connection from this port. */
const holders = (listed: string, port: number) => rows(listed).filter(({ name }) => new RegExp(`:${port}->`).test(name)).map((r) => r.pid);

function rows(listed: string): { pid: number; name: string }[] {
  const out: { pid: number; name: string }[] = [];
  let pid = 0;
  for (const line of listed.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n") out.push({ pid, name: line.slice(1) });
  }
  return out;
}
