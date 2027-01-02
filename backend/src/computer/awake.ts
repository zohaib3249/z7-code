import { spawn } from "node:child_process";
import { system } from "../system/index.ts";
import { awakeScript } from "../system/computer.ts";

export { awakeScript };
/** It died by itself: wait this long before the next one, then twice as long, up to the most. */
const AGAIN_MS = 5000;
const MOST_MS = 5 * 60_000;
/** After so many in a row the user is told. */
const TOLD_AFTER = 3;
/** It lived this long, so it works. */
const FINE_MS = 60_000;

export interface Holder {
  /** Ends it. */
  end(): void;
  readonly gone: Promise<void>;
}
/** Never throws: one that can't start is gone at once. */
export type StartHolder = (display: boolean) => Holder;

/** Starts the program that holds it, and is gone when that ends. */
const holderOf = (command: string, args: string[]): Holder => {
  const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
  const gone = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  child.unref();
  return { end: () => void child.kill(), gone };
};

/**
 * The system's own program for it, for this process: caffeinate on a Mac, SetThreadExecutionState on Windows,
 * systemd-inhibit on Linux. Each watches our process and ends with it, however that ends. Null = this system has none.
 */
export const keepAwake: StartHolder | null = system.computer.stayAwake(false, process.pid) === null ? null : (display) => holderOf(...system.computer.stayAwake(display, process.pid)!);
/** The same by their old names. */
export const caffeinate: StartHolder = (display) => holderOf(...system.computer.stayAwake(display, process.pid)!);
export const stayAwakeWindows: StartHolder = caffeinate;

/** For a made-up computer (`Z7_COMPUTER_FILE`): looks held and holds nothing. */
export const pretend: StartHolder = () => {
  let end = (): void => {};
  const gone = new Promise<void>((resolve) => (end = resolve));
  return { end, gone };
};

/** Keeps this computer awake with at most one program at a time. */
export class Awake {
  private readonly startHolder: StartHolder | null;
  private readonly now: () => number;
  private held: { holder: Holder; display: boolean; since: number; ending: boolean } | null = null;
  private deaths = 0;
  private notBefore = 0;
  private want: { on: boolean; display: boolean } = { on: false, display: false };
  private readonly changed: () => void;
  private readonly failed: string;
  private readonly none: string;

  /** `start` null = not on this computer; `none` says so. */
  constructor(start: StartHolder | null, now: () => number, changed: () => void, failed = system.computer.awakeFailed, none = `Z7 Code can’t keep the computer awake on ${system.name} yet. Turn off sleep in the power settings if you need it awake.`) {
    this.startHolder = start;
    this.now = now;
    this.changed = changed;
    this.failed = failed;
    this.none = none;
  }

  get on(): boolean {
    return this.held !== null && !this.held.ending;
  }
  get problem(): string | null {
    if (this.startHolder === null) return this.none;
    return this.want.on && this.deaths >= TOLD_AFTER ? this.failed : null;
  }

  /** What runs now has ended. */
  async ended(): Promise<void> {
    await this.held?.holder.gone;
  }

  /** Call it as often as you like. */
  set(on: boolean, display: boolean): void {
    this.want = { on, display };
    const { held } = this;
    if (held?.ending) return; // Its end looks again.
    if (held && (!on || held.display !== display)) {
      held.ending = true;
      return held.holder.end();
    }
    if (held) {
      if (this.now() - held.since >= FINE_MS) this.deaths = 0;
      return;
    }
    if (!on || this.startHolder === null || this.now() < this.notBefore) return;
    const next = { holder: this.startHolder(display), display, since: this.now(), ending: false };
    this.held = next;
    void next.holder.gone.then(() => {
      this.held = null;
      if (!next.ending) {
        this.deaths = this.now() - next.since >= FINE_MS ? 1 : this.deaths + 1;
        this.notBefore = this.now() + Math.min(MOST_MS, AGAIN_MS * 2 ** (this.deaths - 1));
      } else this.set(this.want.on, this.want.display);
      this.changed();
    });
  }
}
