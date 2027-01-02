import { createServer, type Server, type Socket } from "node:net";
import { DATABASE_PORTS } from "../../lib/databasePorts.ts";
import { exec } from "../../lib/exec.ts";
import { type Held, heldOnWindows } from "../../lib/netstat.ts";
import { isWindows } from "../../lib/onWindows.ts";
import { HERE } from "./door.ts";

const MOST = 20;
/** They pass on what comes from a container or another computer. An agent can start a container, and gets no nearer that way. */
const PASSES_ON = /docker|vpnkit|wslrelay|wslhost|colima|lima|qemu|orbstack|orbital|podman|gvproxy|rancher|krun|vfkit|virtualization|\bvz|ssh|kubectl|socat|\bnc\b|ncat/i;

/** The program at the other end of a connection to `port`, or null. Those of other users of this Mac are not seen. */
export async function programAt(from: number, port: number): Promise<string | null> {
  if (isWindows()) return programOnWindows(await heldOnWindows((program, args) => exec(program, args, { timeoutMs: 5_000 })), from, port);
  const mac = process.platform === "darwin";
  const r = await exec(mac ? "/usr/sbin/lsof" : "lsof", ["-nP", "+c", "0", "-a", `-iTCP@${HERE}:${from}`, "-sTCP:ESTABLISHED", "-Fpcn"], { timeoutMs: 5_000 });
  let [pid, name] = ["", ""];
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("p")) pid = line.slice(1);
    else if (line.startsWith("c")) name = line.slice(1);
    else if (line === `n${HERE}:${from}->${HERE}:${port}`) {
      const { stdout } = await exec(mac ? "/bin/ps" : "ps", ["-o", "comm=", "-p", pid], { timeoutMs: 5_000 });
      return `${name} ${stdout.trim()}`;
    }
  }
  return null;
}

/** Windows: the program whose connection from `from` goes to `port`, by the name of its program. */
export function programOnWindows({ held, names }: { held: readonly Held[]; names: ReadonlyMap<number, string> }, from: number, port: number): string | null {
  const one = held.find((h) => h.name === `${HERE}:${from}->${HERE}:${port}`);
  return one === undefined ? null : (names.get(one.pid) ?? null);
}

/** One fixed port on this computer that leads to a database or into a server, for programs of the user like DBeaver or the browser. */
export class LocalPort {
  private readonly server: Server;
  private readonly open = new Set<Socket>();
  port = 0;

  constructor(lead: (theirs: Socket) => Promise<void>, who: typeof programAt = programAt) {
    this.server = createServer({ pauseOnConnect: true, noDelay: true }, (theirs) => {
      theirs.on("error", () => {});
      if (this.open.size >= MOST || theirs.remoteAddress !== HERE) return void theirs.destroy();
      this.open.add(theirs);
      theirs.once("close", () => this.open.delete(theirs));
      const from = theirs.remotePort!;
      void who(from, this.port)
        .then((program) => (program === null || PASSES_ON.test(program) ? void theirs.destroy() : lead(theirs)))
        .catch(() => void theirs.destroy());
    });
  }

  /** Takes `wanted`, or the next one that is free. Null = none is. */
  async listen(wanted: number | null, taken: ReadonlySet<number>, ports: readonly number[] = DATABASE_PORTS): Promise<number | null> {
    for (const port of [...(wanted === null ? [] : [wanted]), ...ports.filter((p) => p !== wanted && !taken.has(p))]) {
      if (await this.at(port)) return (this.port = port);
    }
    return null;
  }

  private at(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const no = () => resolve(false);
      this.server.once("error", no);
      this.server.listen({ port, host: HERE, exclusive: true }, () => {
        this.server.off("error", no);
        this.server.on("error", () => {});
        resolve(true);
      });
    });
  }

  close(): void {
    this.server.close();
    for (const s of this.open) s.destroy();
  }
}
