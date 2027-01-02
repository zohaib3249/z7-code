import { createServer, type Server, type Socket } from "node:net";
import { DATABASE_PORTS } from "../../lib/databasePorts.ts";
import { exec } from "../../lib/exec.ts";
import type { Held } from "../../lib/netstat.ts";
import { system } from "../../system/index.ts";
import { programOnWindows as onWindows } from "../../system/processes.ts";
import { isOwnChild } from "../../ws/peer.ts";
import { HERE } from "./door.ts";

const MOST = 20;
/** They pass on what comes from a container or another computer. An agent can start a container, and gets no nearer that way. */
const PASSES_ON = /docker|vpnkit|wslrelay|wslhost|colima|lima|qemu|orbstack|orbital|podman|gvproxy|rancher|krun|vfkit|virtualization|\bvz|ssh|kubectl|socat|\bnc\b|ncat/i;

/** The program at the other end of a connection to `port`, or null. Those of other users of this computer are not seen. */
export const programAt = (from: number, port: number): Promise<string | null> => system.processes.programAt(HERE, from, port, (program, args, timeoutMs) => exec(program, args, { timeoutMs }));

/** Windows: the program whose connection from `from` goes to `port`, by the name of its program. */
export const programOnWindows = (found: { held: readonly Held[]; names: ReadonlyMap<number, string> }, from: number, port: number): string | null => onWindows(found, HERE, from, port);

/**
 * A program that Z7 Code started, like a command of an agent. On a Mac the lock holds those away from these ports; Linux's
 * lock can't close single ports and Windows has none, so there the port itself refuses them.
 */
const startedByUs = (from: number): Promise<boolean> => (system.closesPorts ? Promise.resolve(false) : isOwnChild(from));

/** One fixed port on this computer that leads to a database or into a server, for programs of the user like DBeaver or the browser. */
export class LocalPort {
  private readonly server: Server;
  private readonly open = new Set<Socket>();
  port = 0;

  constructor(lead: (theirs: Socket) => Promise<void>, who: typeof programAt = programAt, ours: (from: number) => Promise<boolean> = startedByUs) {
    this.server = createServer({ pauseOnConnect: true, noDelay: true }, (theirs) => {
      theirs.on("error", () => {});
      if (this.open.size >= MOST || theirs.remoteAddress !== HERE) return void theirs.destroy();
      this.open.add(theirs);
      theirs.once("close", () => this.open.delete(theirs));
      const from = theirs.remotePort!;
      void Promise.all([who(from, this.port), ours(from)])
        .then(([program, us]) => (program === null || us || PASSES_ON.test(program) ? void theirs.destroy() : lead(theirs)))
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
