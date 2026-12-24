import { createServer, Socket, type Server } from "node:net";
import { AppError } from "../../lib/errors.ts";

export const HERE = "127.0.0.1";
const UNKNOWN_MS = 2_000;

/**
 * A port on this computer that only this app gets through. Every program here can knock, so a connection waits until it
 * is known to be one of our own sockets (by the port it comes from, which nobody else can have at the same time).
 */
export class Door {
  private readonly server: Server;
  private readonly lead: (theirs: Socket, mine: Socket) => Promise<void>;
  /** Our sockets that are connected, by the port they come from. */
  private readonly ours = new Map<number, Socket>();
  private readonly knocking = new Map<number, Socket>();
  private readonly open = new Set<Socket>();
  private readonly entered = new WeakMap<Socket, () => void>();
  private closed = false;
  port = 0;

  /** `lead` takes it on to the database, or throws what is wrong in plain words. `mine` is the end the driver holds. */
  constructor(lead: (theirs: Socket, mine: Socket) => Promise<void>) {
    this.lead = lead;
    this.server = createServer({ pauseOnConnect: true, noDelay: true }, (theirs) => this.knock(theirs));
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, HERE, resolve);
    });
    this.server.on("error", () => {});
    this.port = (this.server.address() as { port: number }).port;
  }

  socket(): Socket {
    const mine = new Socket();
    // The driver listens too; without anyone a broken line would end the app.
    mine.on("error", () => {});
    mine.once("connect", () => {
      const from = mine.localPort;
      if (from === undefined || mine.remotePort !== this.port) return;
      this.ours.set(from, mine);
      mine.once("close", () => this.ours.delete(from));
      const theirs = this.knocking.get(from);
      if (theirs) this.enter(theirs, mine);
    });
    return mine;
  }

  connect(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(lost());
      const mine = this.socket();
      const failed = (err?: Error) => reject(err instanceof AppError ? err : lost());
      mine.once("error", failed);
      mine.once("close", () => failed());
      this.entered.set(mine, () => {
        mine.off("error", failed);
        resolve(mine);
      });
      mine.connect(this.port, HERE);
    });
  }

  close(why?: AppError): void {
    this.closed = true;
    this.server.close();
    for (const mine of this.ours.values()) mine.destroy(why);
    for (const s of this.open) s.destroy();
  }

  private knock(theirs: Socket): void {
    const from = theirs.remotePort;
    theirs.on("error", () => {});
    // Another address of this computer could come from the same port as one of ours.
    if (from === undefined || theirs.remoteAddress !== HERE) return void theirs.destroy();
    this.open.add(theirs);
    theirs.once("close", () => this.open.delete(theirs));
    const mine = this.ours.get(from);
    if (mine) return this.enter(theirs, mine);
    this.knocking.set(from, theirs);
    const timer = setTimeout(() => theirs.destroy(), UNKNOWN_MS);
    theirs.once("close", () => {
      clearTimeout(timer);
      if (this.knocking.get(from) === theirs) this.knocking.delete(from);
    });
    this.entered.set(theirs, () => clearTimeout(timer));
  }

  private enter(theirs: Socket, mine: Socket): void {
    this.entered.get(theirs)?.();
    this.knocking.delete(theirs.remotePort!);
    this.lead(theirs, mine).then(
      () => this.entered.get(mine)?.(),
      (err: unknown) => {
        mine.destroy(err instanceof AppError ? err : lost());
        theirs.destroy();
      },
    );
  }
}

export const lost = () => new AppError("conflict", "The connection to the cluster was closed. Connect again.");
