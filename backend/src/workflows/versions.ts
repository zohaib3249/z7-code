import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { exec } from "../lib/exec.ts";
import { system } from "../system/index.ts";
import { realPath } from "../lib/realPath.ts";
import { withInstalled } from "../providers/install.ts";

// Workflows ask for a certain Node or Python. Nothing is downloaded: they get the one on this computer that fits best.

/** Where programs are, also when the app was opened from the Dock. */
export function searchPath(): string[] {
  const all = [...withInstalled(process.env, homedir()).split(delimiter), ...system.places.usualFolders()];
  return [...new Set(all.filter((d) => isAbsolute(d) && !/[\\/]node_modules[\\/]/.test(d)))];
}
const isProgram = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
/** On Windows also with the endings a program has there (.exe, .cmd). */
export function find(name: string): string | null {
  const files = system.places.programFiles(name);
  for (const d of searchPath()) for (const f of files) if (isProgram(join(d, f))) return join(d, f);
  return null;
}

/** What a run says on Windows when Git Bash is not there. */
export const NO_GIT_BASH = "Workflows need Git for Windows. Install it from git-scm.com, then run again.";
/**
 * On Windows: the Bash that comes with Git for Windows, which runs the steps. Null = not there, and on a Mac and Linux,
 * where bash and sh are in PATH. The `bash.exe` of Windows itself starts Linux (WSL) and is left out.
 */
export const gitBash = (): string | null => (system.places.runsShebang ? null : system.places.bash({ ...process.env, PATH: searchPath().join(delimiter) }));

const inEach = (folder: string, rest: string, only = /./) => {
  try {
    return readdirSync(folder).filter((n) => only.test(n)).map((n) => join(folder, n, rest));
  } catch {
    return [];
  }
};
/** Where installers and version managers put them, as this system has them. */
const placesOf = (kind: Kind): string[] =>
  system.places.runtimePlaces(kind, homedir(), searchPath()).flatMap((p) => (typeof p === "string" ? [p] : inEach(p.in, p.then, p.only).map((f) => (p.then === "" ? f.replace(/[\\/]$/, "") : f))));
export type Kind = "node" | "python" | "java" | "go";
const PROGRAM: Record<Kind, string> = { node: "node", python: system.places.pythonName, java: "java", go: "go" };
const ASK: Record<Kind, string> = { node: "--version", python: "--version", java: "-version", go: "version" };

export interface Installed {
  program: string;
  version: string;
}
const known = new Map<string, string | null>();

/** The usual one of this computer first. */
export async function installed(kind: Kind): Promise<Installed[]> {
  const usual = searchPath().map((d) => join(d, system.places.programFile(PROGRAM[kind])));
  // The python.exe of WindowsApps only offers the Store.
  const programs = [...new Map([...usual, ...placesOf(kind)].filter((p) => isProgram(p) && !/[\\/]WindowsApps[\\/]/i.test(p)).map((p) => [realPath(p), p])).entries()];
  const all = await Promise.all(programs.map(async ([real, program]) => {
    // Asking `/usr/bin/java` with no Java there opens a window of macOS.
    if (kind === "java" && dirname(program) === "/usr/bin") return null;
    if (!known.has(real)) {
      const r = await exec(program, [ASK[kind]], { timeoutMs: 10_000 });
      known.set(real, r.code === 0 ? (/(\d+(?:\.\d+)+|\b\d+\b)/.exec(r.stdout + r.stderr)?.[1] ?? null) : null);
    }
    const version = known.get(real);
    return version ? { program, version } : null;
  }));
  return all.filter((x) => x !== null);
}

const parts = (v: string) => v.split(".").map((p) => Number.parseInt(p, 10));
function order(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
const begins = (version: string, with_: string) => parts(with_).every((p, i) => Number.isNaN(p) || parts(version)[i] === p);

/** "20", "3.11.x", ">=18 <21", "^20.1", "18 || 20". What can't be read fits nothing. */
export function fits(version: string, wanted: string): boolean {
  const text = wanted.trim().replace(/([<>=~^]+)\s+/g, "$1");
  if (/^(|\*|x|latest|current|node|lts\/\*|lts|stable|3\.x)$/i.test(text)) return true;
  return text.split("||").some((any) => any.trim().split(/[\s,]+/).every((one) => {
    const m = /^(>=|<=|>|<|\^|~=?|={0,3})v?(\d+(?:\.(?:\d+|x|\*))*)(-.*)?$/i.exec(one);
    if (!m) return false;
    const [, how, v] = m as unknown as [string, string, string];
    if (how === ">=") return order(version, v) >= 0;
    if (how === "<=") return order(version, v) <= 0 || begins(version, v);
    if (how === ">") return order(version, v) > 0 && !begins(version, v);
    if (how === "<") return order(version, v) < 0;
    if (how === "^") return order(version, v) >= 0 && begins(version, v.split(".")[0]!);
    if (how.startsWith("~")) return order(version, v) >= 0 && begins(version, v.split(".").slice(0, 2).join("."));
    return begins(version, v);
  }));
}

/** `exact` = false when it is another one than was asked for. Null = there is none at all. */
export async function best(kind: Kind, wanted: string): Promise<(Installed & { exact: boolean }) | null> {
  const all = await installed(kind);
  const free = fits("0", wanted);
  const right = all.filter((v) => fits(v.version, wanted));
  const found = free ? all[0] : [...right].sort((a, b) => order(b.version, a.version))[0];
  if (found) return { ...found, exact: true };
  return all[0] ? { ...all[0], exact: false } : null;
}

/** The version of one program the user picked. Null = it doesn't answer. */
export async function versionOf(kind: Kind, program: string): Promise<string | null> {
  return (await installed(kind)).find((i) => realPath(i.program) === realPath(program))?.version ?? (await exec(program, [ASK[kind]], { timeoutMs: 10_000 }).then((r) => (r.code === 0 ? (/(\d+(?:\.\d+)+)/.exec(r.stdout + r.stderr)?.[1] ?? null) : null)));
}
