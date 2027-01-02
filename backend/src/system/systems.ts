// The three systems. What they share is written once and told which system it is for; what differs stands apart.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { envOf, findProgram, joinPath, pathKey, spawnProgram, splitPath, windowsBasics, windowsShell } from "../lib/onWindows.ts";
import { freshWindowsPath } from "../lib/powershell.ts";
import { makeComputer } from "./computer.ts";
import { fileParts } from "./files.ts";
import { planInstall } from "./install.ts";
import { placeParts } from "./places.ts";
import { makeProcesses } from "./processes.ts";
import { makeSetup } from "./setup.ts";
import { makeTools } from "./tools.ts";
import type { ShellKind, System, SystemId } from "./types.ts";

type Platform = NodeJS.Platform;

const posixWord = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);
const psWord = (w: string) => (/^[\w@%+=:,./\\-]+$/.test(w) ? w : `'${w.replaceAll("'", "''")}'`);
const cmdWord = (w: string) => (/^[\w@%+=:,./\\-]+$/.test(w) ? w : `"${w.replaceAll('"', '""')}"`);

function setVars(vars: Record<string, string>, kind: ShellKind): string {
  const all = Object.entries(vars);
  if (all.length === 0) return "";
  if (kind === "posix") return `env ${all.map(([k, v]) => `${k}=${posixWord(v)}`).join(" ")} `;
  if (kind === "powershell") return all.map(([k, v]) => `$env:${k}=${psWord(v)}; `).join("");
  return all.map(([k, v]) => `set "${k}=${v.replaceAll('"', "")}" && `).join("");
}

const POSIX_FOLDERS = [".local/bin", ".opencode/bin", ".grok/bin"];

export function makeSystem(platform: Platform): System {
  const id: SystemId = platform === "win32" ? "windows" : platform === "darwin" ? "mac" : "linux";
  const windows = id === "windows";
  const kindOf = (shell: string): ShellKind => (!windows ? "posix" : /^(pwsh|powershell)(\.exe)?$/i.test(win32.basename(shell)) ? "powershell" : "cmd");
  const shell = (env: NodeJS.ProcessEnv = process.env): string => {
    if (windows) return windowsShell(env);
    const own = env.SHELL;
    return own && existsSync(own) ? own : (["/bin/zsh", "/bin/bash", "/bin/sh"].find((s) => existsSync(s)) ?? "/bin/sh");
  };
  const kindNow = (given?: ShellKind) => given ?? kindOf(shell());
  const system: System = {
    id,
    name: { mac: "macOS", windows: "Windows", linux: "Linux" }[id],
    fileManager: { mac: "Finder", windows: "File Explorer", linux: "the file manager" }[id],
    hasFence: id !== "windows",
    closesPorts: id === "mac",

    shell,
    shellKind: (s = shell()) => kindOf(s),
    runLineArgs: (line, s = shell()) => (!windows ? ["-l", "-i", "-c", line] : kindOf(s) === "powershell" ? ["-NoLogo", "-ExecutionPolicy", "Bypass", "-Command", line] : ["/d", "/s", "/c", line]),
    commandLine(words, vars = {}, kind) {
      const k = kindNow(kind);
      // `&` runs what stands after it, also a quoted path: without it PowerShell takes that for a string.
      if (k === "powershell") return `${setVars(vars, k)}& ${words.map(psWord).join(" ")}`;
      return `${setVars(vars, k)}${words.map(k === "posix" ? posixWord : cmdWord).join(" ")}`;
    },
    withVars: (line, vars, kind) => `${setVars(vars, kindNow(kind))}${line}`,
    cdLine(folder, kind) {
      const k = kindNow(kind);
      return k === "posix" ? `cd ${posixWord(folder)} && ` : k === "powershell" ? `Set-Location -LiteralPath ${psWord(folder)}; ` : `cd /d "${folder}" & `;
    },

    findProgram: (name, env = process.env) => findProgram(name, env, platform),
    spawn: (command, args, options = {}) => spawnProgram(command, args, options),
    baseEnv: (env = process.env) => windowsBasics(env, platform),
    pathKey: (env) => pathKey(env, platform),
    splitPath: (value) => splitPath(value, platform),
    joinPath: (parts) => joinPath(parts, platform),
    installedFolders(home, env = process.env) {
      if (!windows) return POSIX_FOLDERS.map((f) => posix.join(home, f));
      const local = envOf(env, "LOCALAPPDATA") ?? win32.join(home, "AppData", "Local");
      const roaming = envOf(env, "APPDATA") ?? win32.join(home, "AppData", "Roaming");
      const programs = envOf(env, "ProgramFiles") ?? "C:\\Program Files";
      return [
        win32.join(home, ".local", "bin"), // Claude Code
        win32.join(local, "Programs", "OpenAI", "Codex", "bin"),
        win32.join(local, "cursor-agent"),
        win32.join(local, "agy", "bin"), // Antigravity
        win32.join(home, ".grok", "bin"),
        win32.join(home, ".opencode", "bin"),
        win32.join(roaming, "npm"), // npm install -g
        win32.join(programs, "nodejs"), // npm itself, when Node.js came after the app
        win32.join(programs, "Git", "cmd"),
        win32.join(programs, "GitHub CLI"),
        win32.join(local, "Microsoft", "WinGet", "Links"),
        win32.join(local, "Microsoft", "WindowsApps"), // winget itself
        win32.join(envOf(env, "SCOOP") ?? win32.join(home, "scoop"), "shims"),
        win32.join(envOf(env, "ChocolateyInstall") ?? "C:\\ProgramData\\chocolatey", "bin"),
      ];
    },
    refreshPath: (env = process.env) => (windows ? freshWindowsPath(env) : Promise.resolve()),

    installPlan(what, env = process.env) {
      const path = joinPath([...splitPath(env[pathKey(env, platform)], platform), ...system.installedFolders(envOf(env, windows ? "USERPROFILE" : "HOME") ?? "", env)], platform);
      const has = (program: string) => findProgram(program, { ...env, [pathKey(env, platform)]: path }, platform) !== null;
      return planInstall(what, id, kindOf(shell(env)), has);
    },

    computer: makeComputer(id),
    files: fileParts(id),
    places: placeParts(id),
    processes: makeProcesses(id),
    tools: makeTools(id),
    setup: makeSetup(id, platform),

    isFullPath: (path) => (windows ? win32.isAbsolute(path) && /^([a-z]:[\\/]|\\\\)/i.test(path) : path.startsWith("/")),
  };
  return system;
}
