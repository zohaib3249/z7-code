// What Windows does differently when programs are started: PATH is split on ";" and may be spelled "Path", a command
// name may need ".exe" or ".cmd", and a .cmd (what npm installs, like codex.cmd or pnpm.cmd) runs only through cmd.exe.
// Everything takes the platform, so the Windows side can be tested on any computer.
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type SpawnOptions } from "node:child_process";
import { lstatSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";

type Platform = NodeJS.Platform;
const here = (): Platform => process.platform;

// Windows keeps PATH as "Path", and `{ ...process.env, PATH }` then gives a program both, of which it may read the old
// one. Spelled PATH once here, every copy of the environment has it under that name; Windows reads it either way.
if (process.platform === "win32") {
  const value = process.env.PATH;
  delete process.env.PATH;
  if (value !== undefined) process.env.PATH = value;
}

export const isWindows = (platform: Platform = here()): boolean => platform === "win32";
export const delimiterOf = (platform: Platform = here()): string => (isWindows(platform) ? win32.delimiter : posix.delimiter);

/** The name PATH has in this environment. On Windows it is often "Path". */
export function pathKey(env: NodeJS.ProcessEnv, platform: Platform = here()): string {
  if (!isWindows(platform)) return "PATH";
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
}

export const pathOf = (env: NodeJS.ProcessEnv, platform: Platform = here()): string => env[pathKey(env, platform)] ?? "";
export const splitPath = (value: string | undefined, platform: Platform = here()): string[] => (value ?? "").split(delimiterOf(platform)).filter(Boolean);
export const joinPath = (folders: readonly string[], platform: Platform = here()): string => folders.filter(Boolean).join(delimiterOf(platform));

/** A copy of `env` with this PATH, under one name only: two spellings of it on Windows leave the child with either one. */
export function withPath(env: NodeJS.ProcessEnv, value: string, platform: Platform = here()): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!(isWindows(platform) && k.toUpperCase() === "PATH")) out[k] = v;
  out[isWindows(platform) ? pathKey(env, platform) : "PATH"] = value;
  return out;
}

/** A variable of `env` whatever its spelling, as Windows reads them. */
export const envOf = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[name] ?? Object.entries(env).find(([k]) => k.toUpperCase() === name.toUpperCase())?.[1];

/** What Windows itself needs in any environment; a program started without these may not start at all. */
export function windowsBasics(env: NodeJS.ProcessEnv = process.env, platform: Platform = here()): NodeJS.ProcessEnv {
  if (!isWindows(platform)) return {};
  const out: NodeJS.ProcessEnv = {};
  for (const k of ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"]) {
    const v = envOf(env, k);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch (err) {
    // A program from the Microsoft Store (winget, python) is an app alias in WindowsApps: a link nobody may follow, yet it runs.
    return (err as NodeJS.ErrnoException).code === "EACCES" && isAppAlias(path);
  }
};
const isAppAlias = (path: string): boolean => {
  try {
    return /[\\/]WindowsApps[\\/][^\\/]+\.exe$/i.test(path) && lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Where a command is, as Windows looks for it: each folder of PATH with each ending of PATHEXT. A name with a folder in it
 * is only given its ending. Null when it is nowhere. Elsewhere it only looks in PATH.
 */
export function findProgram(command: string, env: NodeJS.ProcessEnv = process.env, platform: Platform = here(), exists: (path: string) => boolean = isFile): string | null {
  // git alone runs a hundred times a second while agents work. What is not found is looked for again: it may be installed now.
  const key = exists === isFile ? `${platform}\0${command}\0${pathOf(env, platform)}\0${envOf(env, "PATHEXT") ?? ""}` : null;
  const known = key === null ? undefined : found.get(key);
  if (known !== undefined) return known;
  const where = lookFor(command, env, platform, exists);
  if (key !== null && where !== null) {
    if (found.size > 500) found.clear();
    found.set(key, where);
  }
  return where;
}
const found = new Map<string, string>();

function lookFor(command: string, env: NodeJS.ProcessEnv, platform: Platform, exists: (path: string) => boolean): string | null {
  const p = isWindows(platform) ? win32 : posix;
  const endings = isWindows(platform) ? (envOf(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [];
  const hasEnding = isWindows(platform) && p.extname(command) !== "" && endings.some((e) => e.toLowerCase() === p.extname(command).toLowerCase());
  const tries = (base: string) => (hasEnding || !isWindows(platform) ? [base] : endings.map((e) => base + e.toLowerCase()));
  const hasFolder = isWindows(platform) ? /[\\/]/.test(command) : command.includes("/");
  if (hasFolder) return tries(command).find(exists) ?? null;
  for (const folder of splitPath(pathOf(env, platform), platform)) {
    const found = tries(p.join(folder.replace(/^"(.*)"$/, "$1"), command)).find(exists);
    if (found) return found;
  }
  return null;
}

/** True when the command can be started here. */
export const hasProgram = (command: string, env: NodeJS.ProcessEnv = process.env, platform: Platform = here()): boolean => findProgram(command, env, platform) !== null;

// cmd.exe's own characters. A ^ before them makes them plain.
const META = /([()\][%!^"`<>&|;, *?])/g;

/**
 * One argument for cmd.exe: quoted the way programs read their command line, then every special character of cmd.exe
 * made plain. `twice` for a .cmd or .bat: those read their arguments a second time (%* or %1), which takes one ^ away again.
 */
export function quoteForCmd(arg: string, twice = false): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  a = `"${a}"`.replace(META, "^$1");
  return twice ? a.replace(META, "^$1") : a;
}

export interface Start {
  command: string;
  args: string[];
  /** Node must not quote the arguments again: they are ready for cmd.exe. */
  verbatim: boolean;
}

/**
 * How to start `command` with `args` so it also starts on Windows. There an .exe is started by its full path, and a .cmd or
 * .bat through cmd.exe. When it is not found it is left as it is, so the start fails as "not on this computer".
 */
export function startOf(command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env, platform: Platform = here(), exists?: (path: string) => boolean): Start {
  if (!isWindows(platform)) return { command, args: [...args], verbatim: false };
  const found = findProgram(command, env, platform, exists);
  if (found === null) return { command, args: [...args], verbatim: false };
  if (!/\.(cmd|bat)$/i.test(found)) return { command: found, args: [...args], verbatim: false };
  const line = [found.replace(META, "^$1"), ...args.map((a) => quoteForCmd(a, true))].join(" ");
  const shell = envOf(env, "ComSpec") ?? "cmd.exe";
  return { command: shell, args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/** `spawn`, with what Windows needs: the program found, a .cmd through cmd.exe, and no console window of its own. */
export function spawnProgram(command: string, args: readonly string[], options: SpawnOptions & { stdio: ["pipe", "pipe", "pipe"] }): ChildProcessWithoutNullStreams;
export function spawnProgram(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess;
export function spawnProgram(command: string, args: readonly string[], options: SpawnOptions = {}): ChildProcess {
  if (!isWindows()) return spawn(command, args, options);
  const s = startOf(command, args, options.env ?? process.env);
  return spawn(s.command, s.args, { ...options, windowsHide: true, ...(s.verbatim ? { windowsVerbatimArguments: true } : {}) });
}

/** The shell for a terminal: on Windows PowerShell 7 when it is there, else Windows PowerShell, else cmd.exe. */
export function windowsShell(env: NodeJS.ProcessEnv = process.env, exists?: (path: string) => boolean): string {
  return findProgram("pwsh.exe", env, "win32", exists) ?? findProgram("powershell.exe", env, "win32", exists) ?? envOf(env, "ComSpec") ?? "cmd.exe";
}

/** The arguments for `powershell.exe` that run this script. Given encoded, so no sign in it means anything to the command line. */
export const powershellArgs = (script: string): string[] => ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`, "utf16le").toString("base64")];

/** A text as PowerShell reads it: in single quotes, where only a quote means something (the curly ones too). */
export const psText = (text: string): string => `'${text.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;
