import { spawn } from "node:child_process";
import { powershellPath, psArgs } from "../lib/powershell.ts";

const TOOL = "/usr/bin/caffeinate";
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

/** macOS's own program for it. It watches our process and ends with it, however that ends. */
export const caffeinate: StartHolder = (display) => {
  const child = spawn(TOOL, [display ? "-di" : "-i", "-w", String(process.pid)], { stdio: "ignore" });
  const gone = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  child.unref();
  return { end: () => void child.kill(), gone };
};

/** Windows' own switch: it holds while the thread that set it lives. So PowerShell sets it and then waits for our process to end, or to be ended. */
export const awakeScript = (display: boolean, pid: number): string => {
  // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, and ES_DISPLAY_REQUIRED for the screen. As a plain number: 0x80000000 would be negative there.
  const flags = (0x80000000 | 0x1 | (display ? 0x2 : 0)) >>> 0;
  return `Add-Type -Namespace Z7 -Name Awake -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
if ([Z7.Awake]::SetThreadExecutionState(${flags}) -eq 0) { exit 1 }
Wait-Process -Id ${pid}`;
};

export const stayAwakeWindows: StartHolder = (display) => {
  const child = spawn(powershellPath(), psArgs(awakeScript(display, process.pid)), { stdio: "ignore", windowsHide: true });
  const gone = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  child.unref();
  return { end: () => void child.kill(), gone };
};

/** For a made-up computer (`Z7_COMPUTER_FILE`): looks held and holds nothing. */
export const pretend: StartHolder = () => {
  let end = (): void => {};
  const gone = new Promise<void>((resolve) => (end = resolve));
  return { end, gone };
};

/** Keeps the Mac awake with at most one program at a time. */
export class Awake {
  private readonly startHolder: StartHolder | null;
  private readonly now: () => number;
  private held: { holder: Holder; display: boolean; since: number; ending: boolean } | null = null;
  private deaths = 0;
  private notBefore = 0;
  private want: { on: boolean; display: boolean } = { on: false, display: false };
  private readonly changed: () => void;
  private readonly failed: string;

  /** `start` null = not on this computer. */
  constructor(start: StartHolder | null, now: () => number, changed: () => void, failed = process.platform === "win32" ? "This computer can’t be kept awake right now. It is tried again in a few minutes. Until then turn off sleep in the power settings of Windows if you need it awake." : "This Mac can’t be kept awake right now. It is tried again in a few minutes. Until then turn off sleep in System Settings if you need it awake.") {
    this.startHolder = start;
    this.now = now;
    this.changed = changed;
    this.failed = failed;
  }

  get on(): boolean {
    return this.held !== null && !this.held.ending;
  }
  get problem(): string | null {
    if (this.startHolder === null) return "The app can do this only on a Mac or on Windows.";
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
