import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import type { ServerTunnel } from "../../../shared/servers.ts";
import { LocalPort } from "../database/kube/localPort.ts";
import { SERVER_PORTS } from "../lib/databasePorts.ts";
import { AppError } from "../lib/errors.ts";
import { hasFence, isLocked } from "../lib/lock.ts";
import type { Master } from "./ssh.ts";

/**
 * Ports of servers and clusters, open on 127.0.0.1 here. Not with `ssh -L`: that lets in every program, agents and
 * containers too. So the app listens itself, on ports the lock closes to agents, and passes each connection on.
 */
export class Tunnels {
  private readonly all = new Map<string, { t: ServerTunnel; local: LocalPort; closed: () => void }>();
  private readonly who: ConstructorParameters<typeof LocalPort>[1];
  constructor(who?: ConstructorParameters<typeof LocalPort>[1]) {
    this.who = who;
  }

  list(): ServerTunnel[] {
    return [...this.all.values()].map(({ t }) => t);
  }
  /** `ready` = the way there works; it is only made when this port is not open yet. */
  async open(place: string, to: string, name: string | null, ready: () => Promise<{ lead: (theirs: Socket) => Promise<void>; close?: () => void }>): Promise<ServerTunnel> {
    if (!hasFence()) throw new AppError("conflict", "Ports can only be opened here on a Mac so far.");
    if (!isLocked()) throw new AppError("conflict", "Ports can only be opened here while agents are closed off from the app. Start Z7 Code without Z7_WITHOUT_LOCK.");
    const there = this.list().find((t) => t.place === place && t.to === to);
    if (there) return there;
    const way = await ready();
    const local = new LocalPort(way.lead, this.who);
    const here = await local.listen(null, new Set(this.list().map((t) => t.here)), SERVER_PORTS);
    if (here === null) {
      way.close?.();
      throw new AppError("conflict", `${SERVER_PORTS.length} ports are open already. Close one first.`);
    }
    const t: ServerTunnel = { id: randomUUID(), place, here, to, name };
    this.all.set(t.id, { t, local, closed: way.close ?? (() => {}) });
    return t;
  }
  close(id: string): void {
    const at = this.all.get(id);
    at?.local.close();
    at?.closed();
    this.all.delete(id);
  }
  closeAll(place?: string): void {
    for (const [id, { t }] of this.all) if (place === undefined || t.place === place) this.close(id);
  }
}

/** Through the connection that is there, as `ssh -W` does it. */
export function leadThrough(theirs: Socket, master: Master, host: string, port: number): Promise<void> {
  const child = master.start(["-W", host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`]);
  const end = () => {
    theirs.destroy();
    // The connection holds the other ends of these.
    child.stdin!.destroy();
    child.stdout!.destroy();
    child.kill("SIGTERM");
  };
  child.once("error", end).once("close", () => theirs.end());
  theirs.once("close", end);
  theirs.pipe(child.stdin!);
  child.stdout!.on("error", end).pipe(theirs);
  child.stderr!.resume();
  theirs.resume();
  return Promise.resolve();
}
export function checkPort(host: string, port: number): void {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$|^[0-9a-fA-F:]{2,45}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65_535) throw new AppError("bad_request", "This port can't be opened. Refresh the list and choose it again.");
}
