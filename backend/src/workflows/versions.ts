import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { exec } from "../lib/exec.ts";
import { findProgram } from "../lib/onWindows.ts";
import { realPath } from "../lib/realPath.ts";
import { withInstalled } from "../providers/install.ts";

// Workflows ask for a certain Node or Python. Nothing is downloaded: they get the one on this computer that fits best.

/** Where programs are, also when the app was opened from the Dock. */
export function searchPath(): string[] {
  const all = [...withInstalled(process.env, homedir()).split(delimiter), "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  return [...new Set(all.filter((d) => isAbsolute(d) && !d.includes("/node_modules/")))];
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
export const find = (name: string): string | null => (process.platform === "win32" ? findProgram(name, { ...process.env, PATH: searchPath().join(delimiter) }) : (searchPath().map((d) => join(d, name)).find(isProgram) ?? null));

/** What a run says on Windows when Git Bash is not there. */
export const NO_GIT_BASH = "Workflows need Git for Windows. Install it from git-scm.com, then run again.";
/**
 * On Windows: the Bash that comes with Git for Windows, which runs the steps. Null = not there. The `bash.exe` of Windows
 * itself starts Linux (WSL) and is left out.
 */
export function gitBash(): string | null {
  if (process.platform !== "win32") return null;
  const roots = [process.env.ProgramFiles, process.env.ProgramW6432, process.env["ProgramFiles(x86)"], "C:\\Program Files", process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs")].filter((r): r is string => typeof r === "string" && r !== "");
  const known = roots.map((r) => join(r, "Git", "bin", "bash.exe"));
  const onPath = searchPath().map((d) => join(d, "bash.exe")).filter((f) => !/[\\/]system32[\\/]/i.test(f) && !/[\\/]WindowsApps[\\/]/i.test(f));
  return [...known, ...onPath].find(isProgram) ?? null;
}
/** On Windows: the folders of Git for Windows with its Bash, `cp`, `tar` and the rest, for the path of a step. */
export function gitBashPath(): string[] {
  const bash = gitBash();
  if (bash === null) return [];
  const git = dirname(dirname(bash));
  return [dirname(bash), join(git, "usr", "bin"), join(git, "mingw64", "bin")];
}

const inEach = (folder: string, rest: string, only = /./) => {
  try {
    return readdirSync(folder).filter((n) => only.test(n)).map((n) => join(folder, n, rest));
  } catch {
    return [];
  }
};
const home = (path: string) => join(homedir(), path);
const PLACES: Record<Kind, () => string[]> = {
  node: () => [...["/opt/homebrew/opt", "/usr/local/opt"].flatMap((d) => inEach(d, "bin/node", /^node/)), ...inEach(home(".nvm/versions/node"), "bin/node"), ...inEach(home(".local/share/fnm/node-versions"), "installation/bin/node"), ...inEach(home(".local/share/mise/installs/node"), "bin/node"), ...inEach(home(".asdf/installs/nodejs"), "bin/node"), ...inEach(home(".volta/tools/image/node"), "bin/node")],
  python: () => [
    ...searchPath().flatMap((d) => inEach(d, "", /^python3\.\d+$/).map((p) => p.replace(/\/$/, ""))),
    ...["/opt/homebrew/opt", "/usr/local/opt"].flatMap((d) => inEach(d, "libexec/bin/python3", /^python@/)),
    ...inEach("/Library/Frameworks/Python.framework/Versions", "bin/python3", /^3/),
    ...inEach(home(".pyenv/versions"), "bin/python3"),
    ...inEach(home(".local/share/uv/python"), "bin/python3", /^cpython/),
    ...inEach(home(".local/share/mise/installs/python"), "bin/python3"),
    ...inEach(home(".asdf/installs/python"), "bin/python3"),
  ],
  java: () => [...["/opt/homebrew/opt", "/usr/local/opt"].flatMap((d) => inEach(d, "libexec/openjdk.jdk/Contents/Home/bin/java", /^openjdk/)), ...inEach("/Library/Java/JavaVirtualMachines", "Contents/Home/bin/java"), ...inEach(home("Library/Java/JavaVirtualMachines"), "Contents/Home/bin/java")],
  go: () => ["/opt/homebrew/opt", "/usr/local/opt"].flatMap((d) => inEach(d, "bin/go", /^go(@|$)/)),
};
export type Kind = "node" | "python" | "java" | "go";
const PROGRAM: Record<Kind, string> = { node: "node", python: "python3", java: "java", go: "go" };
const ASK: Record<Kind, string> = { node: "--version", python: "--version", java: "-version", go: "version" };

export interface Installed {
  program: string;
  version: string;
}
const known = new Map<string, string | null>();

/** The usual one of this computer first. */
export async function installed(kind: Kind): Promise<Installed[]> {
  const usual = searchPath().map((d) => join(d, PROGRAM[kind]));
  const programs = [...new Map([...usual, ...PLACES[kind]()].filter(isProgram).map((p) => [realPath(p), p])).entries()];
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
