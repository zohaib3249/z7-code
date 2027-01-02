// What signing in to GitHub needs on this computer: GitHub's own program (gh), or an SSH key. Both for each OS.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { exec } from "../lib/exec.ts";
import { envOf, findProgram } from "../lib/onWindows.ts";

type Platform = NodeJS.Platform;

/** Where installers put gh, which the PATH of this running server may not have yet. */
export function ghPlaces(platform: Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === "win32") {
    const program = envOf(env, "ProgramFiles") ?? "C:\\Program Files";
    const local = envOf(env, "LOCALAPPDATA") ?? join(homedir(), "AppData", "Local");
    return [join(program, "GitHub CLI", "gh.exe"), join(local, "Microsoft", "WinGet", "Links", "gh.exe"), join(local, "Programs", "GitHub CLI", "gh.exe")];
  }
  return ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh", "/home/linuxbrew/.linuxbrew/bin/gh", join(homedir(), ".local", "bin", "gh")];
}

/** The gh to run: the one on the PATH, else where an installer put it. Null = not on this computer. */
export function findGh(platform: Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | null {
  return findProgram("gh", env, platform) ?? ghPlaces(platform, env).find(exists) ?? null;
}

export interface GhInstall {
  /** What is run, and shown. */
  program: string;
  args: string[];
  shown: string;
}

/** How gh is installed here, the way this OS does it. Null = by hand, from GitHub's page. */
export function ghInstall(platform: Platform = process.platform, has: (program: string) => boolean = (p) => findProgram(p) !== null): GhInstall | null {
  if (platform === "win32" && has("winget")) {
    const args = ["install", "--id", "GitHub.cli", "--exact", "--silent", "--accept-source-agreements", "--accept-package-agreements"];
    return { program: "winget", args, shown: `winget ${args.join(" ")}` };
  }
  if ((platform === "darwin" || platform === "linux") && has("brew")) return { program: "brew", args: ["install", "gh"], shown: "brew install gh" };
  return null;
}
export const GH_PAGE = "https://cli.github.com";

/** Runs it. Resolves to null when done, else what went wrong in plain words. */
export async function installGh(plan: GhInstall): Promise<string | null> {
  const r = await exec(plan.program, plan.args, { timeoutMs: 15 * 60_000 });
  if (r.code === 0) return null;
  const last = `${r.stderr}\n${r.stdout}`.trim().split("\n").filter(Boolean).at(-1) ?? "";
  return `GitHub's program could not be installed${last ? `: ${last.slice(0, 300)}` : ""}. Install it from ${GH_PAGE}, then press Check again.`;
}

/** The key git and ssh use by themselves. */
const keyFile = (home = homedir()) => join(home, ".ssh", "id_ed25519");

export interface SshKey {
  /** Null = there is none yet. */
  publicKey: string | null;
  path: string;
}

export function sshKey(home = homedir()): SshKey {
  const path = `${keyFile(home)}.pub`;
  let publicKey: string | null = null;
  try {
    publicKey = readFileSync(path, "utf8").trim() || null;
  } catch {
    // none yet
  }
  return { publicKey, path };
}

/** Makes one, never over one that is there. Resolves to the key, or throws in plain words. */
export async function makeSshKey(home = homedir()): Promise<SshKey> {
  const file = keyFile(home);
  if (existsSync(file) || existsSync(`${file}.pub`)) return sshKey(home);
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  const r = await exec("ssh-keygen", ["-t", "ed25519", "-N", "", "-C", `z7-code@${hostname()}`, "-f", file], { timeoutMs: 30_000 });
  if (r.missing) throw new Error(process.platform === "win32" ? "This computer has no ssh-keygen. Turn on “OpenSSH Client” in Windows Settings → System → Optional features, then try again." : "This computer has no ssh-keygen. Install OpenSSH, then try again.");
  if (r.code !== 0) throw new Error("The key could not be made. Check that your home folder can be written to, then try again.");
  return sshKey(home);
}

/** Asks GitHub who this key is. */
export async function checkSshKey(host = "github.com"): Promise<{ login: string | null; message: string }> {
  const r = await exec("ssh", ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=15", `git@${host}`], { timeoutMs: 30_000 });
  const said = `${r.stderr}\n${r.stdout}`;
  const login = /Hi ([\w.-]+)!/.exec(said)?.[1] ?? null;
  if (login) return { login, message: `It works: GitHub knows this key as ${login}.` };
  if (r.missing) return { login: null, message: "This computer has no ssh program. Install OpenSSH, then check again." };
  if (/Permission denied/i.test(said)) return { login: null, message: "GitHub doesn't know this key yet. Copy it, add it on GitHub's page, then check again." };
  return { login: null, message: "GitHub could not be reached. Check the internet connection, then check again." };
}
