import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
import { powershellPath, psArgs, psText, system32 } from "../lib/powershell.ts";
import { pretend, type StartHolder } from "./awake.ts";

// With the lid closed a Mac sleeps whatever `caffeinate` says. Only the system's own switch for sleep helps, and that needs an administrator.
// So macOS asks for the password once, and what is allowed then is no more than this switch, and giving the permission back.

const SUDO = "/usr/bin/sudo";
const PMSET = "/usr/bin/pmset";
const OFF = [PMSET, "-a", "disablesleep", "0"];
const ON = [PMSET, "-a", "disablesleep", "1"];
/** A name with a dot in it would be left out by `sudo`. */
const FILE = "/private/etc/sudoers.d/z7-code-sleep";
const REMOVE = ["/bin/rm", "-f", FILE];
/** The user types a password in that time. */
const ASK_MS = 5 * 60_000;

/** Keeps the Mac at work with its lid closed. */
export interface Lid {
  /** The user gave the permission on this Mac. */
  allowed(): boolean;
  /** Asks for it in a window of macOS. */
  ask(): Promise<void>;
  /** Sleep as usual again, and the permission is gone. */
  giveBack(): Promise<void>;
  /** What a power cut left behind: the switch stays as it was over a restart. */
  tidy(): Promise<void>;
  hold: StartHolder;
}

/** The one line that is allowed. The number is the user's. */
export const ruleFor = (uid: number): string => `#${uid} ALL=(root) NOPASSWD: ${[OFF, ON, REMOVE].map((c) => c.join(" ")).join(", ")}`;

/** Run by an administrator. It is looked over before it counts: a broken line there would lock everybody out of `sudo`. Until then its name has a dot. */
export const installScript = (uid: number, file = FILE): string =>
  `umask 077; T=$(/usr/bin/mktemp '${file}.XXXXXX') || exit 1; /usr/bin/printf '%s\\n' '${ruleFor(uid)}' > "$T" && /usr/sbin/visudo -cf "$T" > /dev/null && /usr/sbin/chown root:wheel "$T" && /bin/chmod 440 "$T" && /bin/mv -f "$T" '${file}' || { /bin/rm -f "$T"; exit 1; }`;

/**
 * It switches sleep off, waits until its input ends, and switches it on again. The input ends with the app, however that ends.
 * Then the Mac sleeps at once if the lid is closed and nothing else keeps it up (a display on a cable).
 */
export const HOLD = `trap '' HUP INT TERM
"$@" 1 || exit 1
/bin/cat > /dev/null
"$@" 0
/bin/sleep 2
S=$(/usr/sbin/ioreg -r -k AppleClamshellState -d 1)
case "$S" in *'"AppleClamshellState" = Yes'*) case "$S" in *'"AppleClamshellCausesSleep" = Yes'*) ${PMSET} sleepnow;; esac;; esac`;

export const startHold = (command: readonly string[]): StartHolder => () => {
  const child = spawn("/bin/sh", ["-c", HOLD, "sh", ...command], { stdio: ["pipe", "ignore", "ignore"], detached: true });
  child.stdin.on("error", () => {});
  const gone = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  child.unref();
  (child.stdin as unknown as { unref?: () => void }).unref?.();
  return { end: () => void child.stdin.end(), gone };
};

const asRoot = async (command: readonly string[]): Promise<boolean> => (await exec(SUDO, ["-n", ...command], { timeoutMs: 10_000 })).code === 0;

export const realLid: Lid = {
  allowed: () => existsSync(FILE),
  async ask() {
    const r = await exec(
      "/usr/bin/osascript",
      ["-e", "on run argv", "-e", "do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges", "-e", "end run", installScript(process.getuid!()), "Z7 Code wants to keep this Mac working while its lid is closed."],
      { timeoutMs: ASK_MS },
    );
    if (r.code === 0 && existsSync(FILE)) return;
    throw new AppError("conflict", /-128/.test(r.stderr) || r.timedOut ? "You did not give the permission, so nothing was changed. Switch it on again when you want to." : "macOS did not accept it, so nothing was changed. It needs the name and password of an administrator of this Mac. Switch it on to try again.");
  },
  async giveBack() {
    if (!existsSync(FILE)) return;
    const awake = await asRoot(OFF);
    if (!(await asRoot(REMOVE)) || !awake) throw new AppError("conflict", "The permission could not be given back. Restart the Mac and switch this on and off once more.");
  },
  async tidy() {
    if (existsSync(FILE)) await asRoot(OFF);
  },
  hold: startHold([SUDO, "-n", ...ON.slice(0, -1)]),
};

/** For a made-up computer: always gets the permission, and changes nothing. */
export function pretendLid(): Lid {
  let allowed = false;
  return { allowed: () => allowed, ask: async () => void (allowed = true), giveBack: async () => void (allowed = false), tidy: async () => {}, hold: pretend };
}

// On Windows closing the lid does what the power plan says, and a user may change that for their own plan without an
// administrator. So it is set to "Do nothing" while agents work, and what it was goes back afterwards: by a PowerShell that
// waits for its input to end, which it does with the app however that ends. What it was is also written down, so a power cut
// is tidied up at the next start.

/** The power plan that is on: `powercfg /getactivescheme` says its number in any language. */
export const readScheme = (said: string): string | null => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(said)?.[0]?.toLowerCase() ?? null;

export interface LidAction {
  scheme: string;
  /** 0 nothing, 1 sleep, 2 hibernate, 3 shut down: on power, and on battery. */
  ac: number;
  dc: number;
}
/** `powercfg /q <plan> SUB_BUTTONS LIDACTION`: the two numbers at its end are on power and on battery. Its words are in the language of Windows. */
export function readLidAction(scheme: string, said: string): LidAction | null {
  const all = [...said.matchAll(/\b0x([0-9a-f]{1,8})\b/gi)].map((m) => Number.parseInt(m[1]!, 16));
  if (all.length < 2) return null;
  const [ac, dc] = all.slice(-2) as [number, number];
  return ac <= 4 && dc <= 4 ? { scheme, ac, dc } : null;
}
/** The arguments for `powercfg`, one call each. The plan is set again so that it counts at once. */
export const lidCalls = ({ scheme, ac, dc }: LidAction): string[][] => [
  ["/setacvalueindex", scheme, "SUB_BUTTONS", "LIDACTION", String(ac)],
  ["/setdcvalueindex", scheme, "SUB_BUTTONS", "LIDACTION", String(dc)],
  ["/setactive", "SCHEME_CURRENT"],
];
/** Waits until its input ends, then puts back what was, and the note of it is gone. */
export const lidBackScript = (was: LidAction, note: string, powercfg: string): string =>
  ["[void][Console]::In.ReadToEnd()", ...lidCalls(was).map((a) => `& ${psText(powercfg)} ${a.join(" ")}`), `Remove-Item -LiteralPath ${psText(note)} -ErrorAction SilentlyContinue`].join("\n");

const LID_NOTE = "lid-windows.json";
const SET_BACK = "What closing the lid does could not be set back. Set it yourself: Control Panel, Power Options, “Choose what closing the lid does”.";

export function windowsLid(dataDir: string): Lid {
  const note = join(dataDir, LID_NOTE);
  const powercfg = system32("powercfg.exe");
  const call = async (args: readonly string[]) => exec(powercfg, args, { timeoutMs: 10_000 });
  const read = async (): Promise<LidAction | null> => {
    const scheme = readScheme((await call(["/getactivescheme"])).stdout);
    if (scheme === null) return null;
    const r = await call(["/q", scheme, "SUB_BUTTONS", "LIDACTION"]);
    return r.code === 0 ? readLidAction(scheme, r.stdout) : null;
  };
  const noted = (): LidAction | null => {
    try {
      const v = JSON.parse(readFileSync(note, "utf8")) as LidAction;
      return readScheme(v.scheme) !== null && Number.isInteger(v.ac) && Number.isInteger(v.dc) ? v : null;
    } catch {
      return null;
    }
  };
  const setAll = async (to: LidAction): Promise<boolean> => {
    for (const args of lidCalls(to)) if ((await call(args)).code !== 0) return false;
    return true;
  };
  /** True = nothing is left to set back. */
  const back = async (): Promise<boolean> => {
    const was = noted();
    if (was === null) return void rmSync(note, { force: true }), true;
    if (!(await setAll(was))) return false;
    rmSync(note, { force: true });
    return true;
  };
  return {
    allowed: () => true,
    ask: async () => {},
    async giveBack() {
      if (!(await back())) throw new AppError("conflict", SET_BACK);
    },
    async tidy() {
      await back();
    },
    hold: () => {
      let ended = false;
      let child: ChildProcess | null = null;
      let over = (): void => {};
      const gone = new Promise<void>((resolve) => (over = resolve));
      void (async () => {
        const now = await read();
        if (now === null || ended) return;
        // One from before a power cut knows best what it was.
        if (noted() === null) writeFileSync(note, JSON.stringify(now));
        const was = noted() ?? now;
        if (!(await setAll({ scheme: now.scheme, ac: 0, dc: 0 })) || ended) return void (await back());
        child = spawn(powershellPath(), psArgs(lidBackScript(was, note, powercfg)), { stdio: ["pipe", "ignore", "ignore"], detached: true, windowsHide: true });
        child.stdin!.on("error", () => {});
        const done = new Promise<void>((resolve) => {
          child!.once("exit", () => resolve());
          child!.once("error", () => resolve());
        });
        child.unref();
        (child.stdin as unknown as { unref?: () => void }).unref?.();
        if (ended) child.stdin!.end();
        await done;
        // It could not start, or was ended before it set it back.
        if (existsSync(note)) await back();
      })()
        .catch(() => {})
        .finally(() => over());
      return {
        end: () => {
          ended = true;
          child?.stdin?.end();
        },
        gone,
      };
    },
  };
}
