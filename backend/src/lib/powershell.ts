// What the app asks of Windows goes through Windows PowerShell, which every Windows 10 and 11 has. A script is given encoded,
// so no sign in it means anything on the command line, and what comes from outside (a path) stands in it only as a quoted text.
// All of it takes its environment, so it is tested on any computer.
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { exec } from "./exec.ts";

/** A variable whatever its spelling, as Windows reads them. */
const envOf = (env: NodeJS.ProcessEnv, name: string): string | undefined => env[name] ?? Object.entries(env).find(([k]) => k.toUpperCase() === name.toUpperCase())?.[1];
const windowsFolder = (env: NodeJS.ProcessEnv) => envOf(env, "SystemRoot") ?? "C:\\Windows";

/** A program of Windows itself, by its whole path: one of the same name in PATH (Git's `tar`, say) could be another. */
export const system32 = (program: string, env: NodeJS.ProcessEnv = process.env): string => win32.join(windowsFolder(env), "System32", program);
export const powershellPath = (env: NodeJS.ProcessEnv = process.env): string => win32.join(windowsFolder(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/** A text as PowerShell reads it, sign by sign: in single quotes, where only a quote means something. It takes the curly ones for quotes too. */
export const psText = (text: string): string => `'${text.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`;

/** Its output in UTF-8, and no progress bars as noise on stderr. */
const FIRST = "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ";

/** The arguments for `powershell.exe` that run this script. */
export const psArgs = (script: string): string[] => ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(FIRST + script, "utf16le").toString("base64")];

/** What `ConvertTo-Json` wrote: one alone is no list there, and nothing is nothing. */
export function psList<T>(said: string | null): T[] {
  const text = (said ?? "").trim();
  if (text === "") return [];
  try {
    const v = JSON.parse(text) as T | T[] | null;
    return v === null ? [] : Array.isArray(v) ? v : [v];
  } catch {
    return [];
  }
}

/** Opens a file, folder or shortcut with what Windows uses for it, as a double click does. Nothing in the path is run as a command. */
export const openScript = (path: string): string => `$i = New-Object System.Diagnostics.ProcessStartInfo; $i.FileName = ${psText(path)}; $i.UseShellExecute = $true; [void][System.Diagnostics.Process]::Start($i)`;

/**
 * Git for Windows' bash, which also runs what was written for `sh`. Not `bash.exe` of System32: that one goes into WSL.
 * Null when there is none.
 */
export function gitBash(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | null {
  const given = envOf(env, "CLAUDE_CODE_GIT_BASH_PATH");
  const roots = [envOf(env, "ProgramFiles"), envOf(env, "ProgramW6432"), envOf(env, "ProgramFiles(x86)"), envOf(env, "LOCALAPPDATA") && win32.join(envOf(env, "LOCALAPPDATA")!, "Programs")].filter((r): r is string => !!r).map((r) => win32.join(r, "Git"));
  // git.exe in PATH stands in Git\cmd, Git\bin or Git\mingw64\bin.
  for (const folder of (envOf(env, "PATH") ?? "").split(";").map((f) => f.replace(/^"(.*)"$/, "$1")).filter(Boolean)) {
    if (!exists(win32.join(folder, "git.exe"))) continue;
    const up = win32.dirname(folder);
    roots.push(/\\mingw64$/i.test(up) ? win32.dirname(up) : up);
  }
  return [...(given ? [given] : []), ...roots.map((r) => win32.join(r, "bin", "bash.exe"))].find((p) => !/\\system32\\/i.test(p) && exists(p)) ?? null;
}

/**
 * How one line of shell is run. Elsewhere with `unix` (/bin/sh or /bin/bash). On Windows with Git's bash when it is there,
 * as what was written for a shell mostly is; else PowerShell is the one there always is.
 */
export function shellLine(line: string, unix: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists?: (path: string) => boolean): [string, string[]] {
  if (platform !== "win32") return [unix, ["-c", line]];
  const bash = gitBash(env, exists);
  return bash !== null ? [bash, ["-c", line]] : [powershellPath(env), psArgs(line)];
}

/**
 * Installers write the PATH of the user and of the computer; a program that runs keeps the one it was started with. Here
 * both are read again and what is new is put in front of this server's own, so a program installed meanwhile is found.
 * Only on Windows; never rejects.
 */
export async function freshWindowsPath(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (process.platform !== "win32") return;
  const r = await exec(powershellPath(env), psArgs("[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"), { timeoutMs: 15_000 }).catch(() => null);
  if (!r || r.code !== 0) return;
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "Path";
  const now = (env[key] ?? "").split(";").filter(Boolean);
  const seen = new Set(now.map((p) => p.toLowerCase()));
  const added = r.stdout.trim().split(";").map((p) => p.trim()).filter((p) => p !== "" && !seen.has(p.toLowerCase()));
  if (added.length > 0) env[key] = [...added, ...now].join(";");
}
