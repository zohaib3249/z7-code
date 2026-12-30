import { type ChildProcess, spawn } from "node:child_process";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";

// On Windows only the window is a program of Windows. The backend, its agents and the user's repos are in Linux inside of it (WSL 2), where the
// lock around agents can be made (backend/src/lib/lockLinux.ts). See README.md, "Windows".

/** What an own `docker` or `podman` brings along is no place to work in. */
const NOT_THESE = /^(docker-desktop|rancher-desktop|podman)/i;
/** Every one of them is there after `NEEDS`. `gh` may be missing: the app says how to get it. */
const COMMANDS = ["bwrap", "lsof", "git", "ps", "tar"];
/** What the Node of the app is linked to. A fresh Ubuntu does not have all of it. */
const LIBRARIES = { "libatomic.so.1": "libatomic1", "libstdc++.so.6": "libstdc++6" };
const PACKAGES = `bubblewrap lsof git procps tar libarchive-tools ca-certificates zip ${Object.values(LIBRARIES).join(" ")}`;

/** For the user: what is wrong, what to do, and what this app can do about it. */
export class Missing extends Error {
  readonly fix: "install" | "open" | null;
  readonly detail: string;
  readonly linux: string | undefined;
  constructor(message: string, detail: string, fix: "install" | "open" | null = null, linux?: string) {
    super(message);
    this.detail = detail;
    this.fix = fix;
    this.linux = linux;
  }
}

export interface Linux {
  name: string;
  home: string;
}
export interface Look {
  home: string;
  uid: number;
  kernel: string;
  missing: string[];
  apt: boolean;
  gh: boolean;
  unpacked: string[];
}

/** The names out of `wsl --list --quiet`, the usual one first. Older Windows writes them with two bytes a letter. */
export const readNames = (out: string): string[] =>
  out.replaceAll("\0", "").replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && /^[\w.-]+$/.test(l) && !NOT_THESE.test(l));

/** `name=value` lines between whatever else a shell says. */
export function readLook(out: string): Look | null {
  const at = new Map([...out.matchAll(/^z7-(\w+)=(.*?)\r?$/gm)].map((m) => [m[1]!, m[2]!]));
  const words = (name: string) => (at.get(name) ?? "").split(" ").filter(Boolean);
  const home = at.get("home");
  if (!home?.startsWith("/") || at.get("end") === undefined) return null;
  return { home, uid: Number(at.get("uid")), kernel: at.get("kernel") ?? "", missing: words("missing"), apt: at.get("apt") === "yes", gh: at.get("gh") === "yes", unpacked: words("unpacked") };
}

const LOOK = `
echo "z7-home=$HOME"
echo "z7-uid=$(id -u)"
echo "z7-kernel=$(uname -r)"
missing=
for c in ${COMMANDS.join(" ")}; do command -v $c >/dev/null 2>&1 || missing="$missing $c"; done
libs=$(/sbin/ldconfig -p 2>/dev/null)
for l in ${Object.keys(LIBRARIES).join(" ")}; do case "$libs" in ""|*"$l"*) ;; *) missing="$missing $l" ;; esac; done
echo "z7-missing=$missing"
command -v apt-get >/dev/null 2>&1 && echo z7-apt=yes
command -v gh >/dev/null 2>&1 && echo z7-gh=yes
echo "z7-unpacked=$(ls "$HOME/.z7-code-app" 2>/dev/null | tr '\\n' ' ')"
echo z7-end=
`;
const NEEDS = `
export DEBIAN_FRONTEND=noninteractive
apt-get update -q || exit 1
apt-get install -yq --no-install-recommends ${PACKAGES} || exit 1
apt-get install -yq --no-install-recommends gh || true
`;

/** Only what this app was built with: never an id from elsewhere. */
export const packedId = (resources: string): string => {
  const id = (JSON.parse(readFileSync(join(resources, "linux.json"), "utf8")) as { id: string }).id;
  if (!/^[\w.-]+$/.test(id)) throw new Error("bad id");
  return id;
};

const WSL = join(process.env.SystemRoot ?? "C:\\Windows", "System32\\wsl.exe");
const start = (args: string[]): ChildProcess => spawn(WSL, args, { env: { ...process.env, WSL_UTF8: "1" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

interface Said {
  code: number | null;
  out: string;
}
/** `input` goes in through its input: `wsl.exe` changes quotes and dollar signs on a command line. */
function wsl(args: string[], input = "", waitMs = 120_000): Promise<Said> {
  return new Promise((done) => {
    const child = start(args);
    let out = "";
    const timer = setTimeout(() => child.kill(), waitMs);
    for (const from of [child.stdout!, child.stderr!]) from.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.once("error", () => done({ code: null, out }));
    child.once("close", (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}
const sh = (name: string, script: string, more: string[] = [], waitMs?: number) => wsl(["-d", name, ...more, "--exec", "sh", "-s"], script, waitMs);

/**
 * Finds the Linux to work in and puts there what is needed. `say` = what goes on, for the user.
 * Throws `Missing` where the user has to do something.
 */
export async function prepare(resources: string, say: (text: string) => void, log: (text: string) => void): Promise<Linux> {
  const id = packedId(resources);
  say("Looking for Linux inside of Windows…");
  const list = await wsl(["--list", "--quiet"]);
  const name = list.code === 0 ? readNames(list.out)[0] : undefined;
  log(`wsl --list: ${list.code} ${list.out.replaceAll("\0", "")}`);
  if (name === undefined) throw new Missing("Z7 Code needs Linux inside of Windows", "Agents work in there, closed off from the rest of your computer. Windows can install it by itself: it asks for your permission, downloads Ubuntu, and then the computer has to be restarted.", "install");

  const look = async (): Promise<Look> => {
    const said = await sh(name, LOOK);
    const at = readLook(said.out);
    if (at) return at;
    log(`the look into ${name} failed: ${said.code} ${said.out}`);
    throw new Missing(`${name} does not start`, `Z7 Code works inside of ${name}, the Linux of this computer. Open ${name} from the start menu to see what is wrong, then try again. If it was just installed, restart the computer first.`, "open", name);
  };
  let at = await look();
  // The first kind has no kernel of its own, and nothing can be closed off in it.
  if (/-Microsoft$/.test(at.kernel)) throw new Missing(`${name} is of an older kind`, `Agents can't be closed off in it. Open PowerShell, enter “wsl --set-version ${name} 2”, and try again when that is through.`);
  if (at.uid === 0) throw new Missing(`${name} has no user yet`, `Open ${name} once. It asks for a name and a password for you. Then come back here and try again.`, "open", name);
  if (at.missing.length > 0) {
    if (!at.apt) throw new Missing(`Some programs are missing in ${name}`, `Install these in ${name}, then try again: ${PACKAGES}`, "open", name);
    say(`Getting a few programs for ${name}…`);
    const got = await sh(name, NEEDS, ["-u", "root"], 15 * 60_000);
    log(got.out);
    at = await look();
    if (at.missing.length > 0) throw new Missing(`Some programs could not be installed in ${name}`, "Look at your internet connection and try again.");
  }

  const folder = `${at.home}/.z7-code-app`;
  if (!at.unpacked.includes(id)) {
    say("Putting Z7 Code into Linux… This takes a minute or two after an update.");
    const made = await sh(name, `rm -rf "${folder}/.new" && mkdir -p "${folder}/.new" && echo z7-made`);
    const unpack = start(["-d", name, "--exec", "tar", "-xf", "-", "-C", `${folder}/.new`]);
    let said = "";
    for (const from of [unpack.stdout!, unpack.stderr!]) from.setEncoding("utf8").on("data", (text: string) => (said += text));
    const ended = new Promise<number | null>((done) => unpack.once("close", done).once("error", () => done(null)));
    await pipeline(createReadStream(join(resources, "linux.tar.zst")), createZstdDecompress(), unpack.stdin!).catch(() => {});
    const code = await ended;
    // Only now is it called by its name, so one that is there is whole. Those of before are not needed any more.
    const kept = code === 0 && made.out.includes("z7-made") ? await sh(name, `cd "${folder}" && mv .new "${id}" && for old in *; do [ "$old" = "${id}" ] || rm -rf "$old"; done; echo z7-kept`) : null;
    if (!kept?.out.includes("z7-kept")) {
      log(`unpacking failed: ${code} ${said} ${kept?.out}`);
      throw new Missing(`Z7 Code could not be put into ${name}`, "Most often the disk is full: it needs 2 GB. Make room and try again.");
    }
  }
  return { name, home: `${folder}/${id}` };
}

/** Its output is read in lines, and it is told things the same way. */
export const startIn = ({ name, home }: Linux): ChildProcess => start(["-d", name, "--exec", "sh", `${home}/start.sh`]);

/** The user is asked by Windows. Gives false when they said no. */
export const install = (): Promise<boolean> =>
  new Promise((done) => {
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command", `$p = Start-Process -FilePath '${WSL}' -ArgumentList '--install','-d','Ubuntu' -Verb RunAs -Wait -PassThru; exit $p.ExitCode`], { stdio: "ignore", windowsHide: true });
    child.once("error", () => done(false));
    child.once("close", (code) => done(code === 0));
  });

/** In a window of its own, to be used by the user. */
export const openLinux = (name: string): void => {
  spawn(join(process.env.SystemRoot ?? "C:\\Windows", "System32\\cmd.exe"), ["/c", "start", "", WSL, "-d", name, "--cd", "~"], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
};
