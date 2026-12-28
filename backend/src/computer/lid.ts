import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { AppError } from "../lib/errors.ts";
import { exec } from "../lib/exec.ts";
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
