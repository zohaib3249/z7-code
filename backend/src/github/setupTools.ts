// What signing in to GitHub needs on this computer: GitHub's own program (gh), or an SSH key. Both for each OS.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { exec } from "../lib/exec.ts";
import { type InstallPlan, type Installable, system, type System } from "../system/index.ts";

export const GH_PAGE = "https://cli.github.com";
/** GitHub's program (gh): every way there is, the ones this computer has are tried in this order. */
export const GH: Installable = {
  name: "GitHub's program",
  page: GH_PAGE,
  ways: [
    { via: "winget", id: "GitHub.cli" },
    { via: "scoop", id: "gh" },
    { via: "choco", id: "gh" },
    { via: "brew", id: "gh" },
    { via: "apt", id: "gh" },
  ],
};
/** Git. On a Mac it comes with Apple's developer tools. */
export const GIT: Installable = {
  name: "Git",
  page: "https://git-scm.com/downloads",
  ways: [{ via: "winget", id: "Git.Git" }, { via: "scoop", id: "git" }, { via: "choco", id: "git" }, { via: "xcode" }, { via: "apt", id: "git" }],
};

/** `env` with the folders package managers put programs in after its PATH: an app started from the Dock or the Start menu may lack them. */
function withPackages(env: NodeJS.ProcessEnv, sys: System): NodeJS.ProcessEnv {
  const key = sys.pathKey(env);
  return { ...env, [key]: sys.joinPath([...sys.splitPath(env[key]), ...sys.setup.packageFolders(homedir(), env)]) };
}

/** The gh to run: the one on the PATH, else where an installer put it. Null = not on this computer. */
export function findGh(env: NodeJS.ProcessEnv = process.env, sys: System = system): string | null {
  return sys.findProgram("gh", withPackages(env, sys));
}

/** How Git or gh is installed here. */
export const installPlan = (what: Installable, env: NodeJS.ProcessEnv = process.env, sys: System = system): InstallPlan => sys.installPlan(what, withPackages(env, sys));

/** Runs the line of `plan`, without a terminal. Resolves to null when gh is here afterwards, else what went wrong in plain words. */
export async function installGh(plan: InstallPlan, sys: System = system): Promise<string | null> {
  if (plan.line === null) return plan.note;
  const shell = sys.shell();
  const r = await exec(shell, sys.setup.quietLineArgs(plan.line, sys.shellKind(shell)), { timeoutMs: 15 * 60_000 });
  await sys.refreshPath();
  if (findGh(process.env, sys) !== null) return null;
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
  if (r.missing) throw new Error(system.setup.noSshKeygen);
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
