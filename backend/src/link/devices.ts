import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DevicesView, WayState } from "../../../shared/link.ts";
import type { Changes } from "../lib/changes.ts";
import { AppError } from "../lib/errors.ts";
import { lockProblem } from "../lib/lock.ts";
import { system } from "../system/index.ts";
import { cleanName, Door, type DoorDeps } from "./door.ts";
import { Helper, type Said } from "./helper.ts";
import { hashOf, Pairing } from "./pairing.ts";

const ON = "devices_on";
const DAY = 86_400_000;
/** A device that never comes back does not stay for ever. */
const KEPT_DAYS = 60;

const PROBLEMS: Record<string, string> = {
  missing: "A part of Z7 Code for this is missing. In the folder of Z7 Code run: pnpm remote:build. Then switch this off and on again.",
  certificate: "Tailscale has not given out the certificate for this address yet. That can take a few minutes; it is tried again by itself.",
  status: "Tailscale does not answer. Check the internet connection of this computer; it is tried again by itself.",
};
const OTHER_PROBLEM = "The connection to Tailscale ended. It is tried again by itself. If it stays like this, switch this off and on again.";
/**
 * Devices come in through a port of this computer, and only the lock of a Mac keeps what agents run away from single
 * ports. So this stays on a Mac until another system can do that.
 */
const NO_LOCK = system.closesPorts
  ? "Devices can only be let in while agents are closed off from this app, and this Mac did not allow that. Start Z7 Code from a normal terminal window; if that does not help, restart the Mac."
  : `Your phone and other devices can be let in only on a Mac so far: only there can Z7 Code keep what agents run away from that connection. On ${system.name}, use Z7 Code on this computer itself.`;

interface Row {
  id: string;
  name: string;
  hash: Uint8Array;
  added_at: string;
  seen_at: string;
}

export interface DevicesDeps {
  db: DatabaseSync;
  changes: Changes;
  dataDir: string;
  /** Of the listener on 127.0.0.1. */
  port: number;
  helper: string;
}

/** The phone and other devices of the user. See "Phone and other devices" in docs/design.md. */
export class Devices {
  private readonly deps: DevicesDeps;
  private readonly pairing: Pairing;
  private readonly helper: Helper;
  private door: Door | null = null;
  private said: Said | null = null;
  private problem: string | null = null;
  private turning: Promise<void> = Promise.resolve();
  /** Given by the server once it listens. */
  app: DoorDeps["app"] | null = null;

  constructor(deps: DevicesDeps) {
    this.deps = deps;
    this.pairing = new Pairing(() => this.tell());
    this.helper = new Helper(deps.helper, deps.dataDir, (said) => {
      this.said = said;
      this.tell();
    });
  }

  /** As it was when the app was closed. */
  async start(): Promise<void> {
    if (this.isOn()) await this.inTurn(() => this.open()).catch((err: unknown) => console.error("devices could not be let in", err));
  }

  async stop(): Promise<void> {
    this.pairing.stop();
    await this.inTurn(() => this.shut());
  }

  view(): DevicesView {
    const on = this.isOn();
    const state: WayState = !on ? "off" : this.problem !== null ? "problem" : (this.said?.is ?? "starting");
    const { invite, ask, spoiled } = this.pairing.view();
    const host = this.host();
    const rows = this.deps.db.prepare("SELECT id, name, added_at, seen_at FROM linked_devices ORDER BY added_at").all() as unknown as Row[];
    return {
      on,
      signedIn: state !== "sign-in" && this.helper.hasPlace(),
      state,
      problem: this.problem ?? (state === "problem" ? (PROBLEMS[this.said?.text ?? ""] ?? OTHER_PROBLEM) : null),
      url: state === "sign-in" ? this.said!.url! : null,
      address: host && `https://${host}`,
      invite: host && invite ? { link: `https://${host}/#${invite.end}`, code: invite.code, until: invite.until } : null,
      spoiled,
      ask,
      devices: rows.map((r) => ({ id: r.id, name: r.name, here: this.door?.isHere(r.id) ?? false, addedAt: r.added_at, seenAt: r.seen_at })),
    };
  }

  turn(on: boolean): Promise<void> {
    if (on && (!system.closesPorts || lockProblem("The connection for your devices") !== null)) throw new AppError("conflict", NO_LOCK);
    this.setOn(on);
    this.tell();
    return this.inTurn(() => (on ? this.open() : this.shut())).finally(() => this.tell());
  }

  /** Out of the user's private network, and off. */
  leave(): Promise<void> {
    this.setOn(false);
    return this.inTurn(async () => {
      // First the way in, as in `shut`.
      await this.door?.close();
      await this.helper.leave();
      await this.shut();
    }).finally(() => this.tell());
  }

  invite(): void {
    if (this.host() === null) throw new AppError("conflict", "Your computer can't be reached from other devices yet. Finish the step above first.");
    this.pairing.open();
  }

  uninvite(): void {
    this.pairing.close();
  }

  answer(id: string, yes: boolean): void {
    if (!this.pairing.answer(id, yes)) throw new AppError("not_found", "This device no longer waits for an answer. Make a new link and code.");
  }

  rename(id: string, typed: string): void {
    const name = cleanName(typed);
    if (name === "") throw new AppError("bad_request", "Write a name for this device.");
    if (this.deps.db.prepare("UPDATE linked_devices SET name = ? WHERE id = ?").run(name, id).changes === 0) throw new AppError("not_found", "This device was removed already.");
    this.tell();
  }

  remove(id: string): void {
    this.deps.db.prepare("DELETE FROM linked_devices WHERE id = ?").run(id);
    this.door?.end(id);
    this.tell();
  }

  private async open(): Promise<void> {
    if (this.door !== null || !this.isOn()) return;
    this.problem = this.said = null;
    if (!system.closesPorts || lockProblem("The connection for your devices") !== null) {
      this.problem = NO_LOCK;
      return;
    }
    const secret = randomBytes(32).toString("base64url");
    const door = new Door({ secret, host: () => this.host(), pairing: this.pairing, known: (s) => this.known(s), add: (name) => this.add(name), app: this.app!, changed: () => this.tell() });
    try {
      const port = await door.listen(this.deps.port);
      this.door = door;
      this.helper.start(`http://127.0.0.1:${port}`, secret);
    } catch (err) {
      const taken = (err as NodeJS.ErrnoException).code === "EADDRINUSE";
      if (!taken) console.error("the listener for devices could not start", err);
      this.problem = `${taken ? `Port ${this.deps.port} of this computer is used by another program, maybe a second Z7 Code. Close it` : "This computer did not let Z7 Code listen for your devices. Restart Z7 Code"}, then switch this off and on again.`;
    }
  }

  private async shut(): Promise<void> {
    this.pairing.close();
    const door = this.door;
    this.door = null;
    this.problem = this.said = null;
    // First the way in: it ends every connection at once.
    await door?.close();
    await this.helper.stop();
    this.said = null;
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const next = this.turning.then(work);
    this.turning = next.catch(() => {});
    return next;
  }

  private host(): string | null {
    return this.isOn() && this.said?.is === "ready" ? this.said.name! : null;
  }

  private known(shown: string): string | null {
    const [id = "", secret = ""] = shown.split(".", 2);
    const row = this.deps.db.prepare("SELECT * FROM linked_devices WHERE id = ?").get(id) as Row | undefined;
    // Compared in any case: the time says nothing about which devices there are.
    const right = timingSafeEqual(hashOf(secret), row ? Buffer.from(row.hash) : randomBytes(32));
    if (!row || !right) return null;
    const ago = Date.now() - Date.parse(row.seen_at);
    if (ago > KEPT_DAYS * DAY) {
      this.remove(id);
      return null;
    }
    if (ago > 60_000) this.deps.db.prepare("UPDATE linked_devices SET seen_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    return id;
  }

  private add(name: string): string {
    const [id, secret, now] = [randomUUID(), randomBytes(32).toString("base64url"), new Date().toISOString()];
    this.deps.db.prepare("INSERT INTO linked_devices (id, name, hash, added_at, seen_at) VALUES (?, ?, ?, ?, ?)").run(id, name, hashOf(secret), now, now);
    this.tell();
    return `${id}.${secret}`;
  }

  private isOn(): boolean {
    return (this.deps.db.prepare("SELECT value FROM meta WHERE key = ?").get(ON) as { value: string } | undefined)?.value === "1";
  }

  private setOn(on: boolean): void {
    this.deps.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(ON, on ? "1" : "0");
  }

  private tell(): void {
    this.deps.changes.tell("devices");
  }
}
