// A command line for the shell a terminal of the app runs: bash or zsh on a Mac and Linux, PowerShell (or cmd) on
// Windows. Each quotes, sets variables and starts a program in its own way: `env A=1 x` and `"C:\x.exe" arg` are
// errors in PowerShell.
import { win32 } from "node:path";
import { windowsShell } from "./onWindows.ts";

export type ShellKind = "posix" | "powershell" | "cmd";

export const shellKind = (platform: NodeJS.Platform = process.platform, shell: string = platform === "win32" ? windowsShell() : ""): ShellKind =>
  platform !== "win32" ? "posix" : /^(pwsh|powershell)(\.exe)?$/i.test(win32.basename(shell)) ? "powershell" : "cmd";

const posix = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);
const power = (w: string) => (/^[\w@%+=:,./\\-]+$/.test(w) ? w : `'${w.replaceAll("'", "''")}'`);
const cmd = (w: string) => (/^[\w@%+=:,./\\-]+$/.test(w) ? w : `"${w.replaceAll('"', '""')}"`);

const setVars = (vars: Record<string, string>, kind: ShellKind): string => {
  const all = Object.entries(vars);
  if (all.length === 0) return "";
  if (kind === "posix") return `env ${all.map(([k, v]) => `${k}=${posix(v)}`).join(" ")} `;
  if (kind === "powershell") return all.map(([k, v]) => `$env:${k}=${power(v)}; `).join("");
  return all.map(([k, v]) => `set "${k}=${v.replaceAll('"', "")}" && `).join("");
};

/** A program with its arguments, each quoted as that shell needs, with variables set for it. */
export function commandLine(words: readonly string[], vars: Record<string, string> = {}, kind: ShellKind = shellKind()): string {
  if (kind === "posix") return `${setVars(vars, kind)}${words.map(posix).join(" ")}`;
  // `&` runs what stands after it, also a quoted path: without it PowerShell takes that for a string.
  if (kind === "powershell") return `${setVars(vars, kind)}& ${words.map(power).join(" ")}`;
  return `${setVars(vars, kind)}${words.map(cmd).join(" ")}`;
}

/** Variables before a line as a maker wrote it ("codex login"). */
export function withVarsLine(line: string, vars: Record<string, string>, kind: ShellKind = shellKind()): string {
  return `${setVars(vars, kind)}${line}`;
}
