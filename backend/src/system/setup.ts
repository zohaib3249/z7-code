// What setting the app up on a computer differs in: where installers put programs, how a shell is started and stopped,
// where sign-ins are kept, and the few names programs have on one system and not on another.
import { posix, win32 } from "node:path";
import { envOf } from "../lib/onWindows.ts";
import { system32 } from "../lib/powershell.ts";
import type { ShellKind, SystemId } from "./types.ts";

export interface SetupSide {
  /** How npm packages and downloads name this computer: "darwin-arm64", "win32-x64". */
  readonly target: string;
  /** A program's file: "claude.exe" on Windows. */
  programFile(name: string): string;
  /** File names ignore case: one folder in PATH may be written two ways (Windows). */
  readonly caseless: boolean;
  /** Processes take signals (SIGTERM, SIGHUP, process groups). Windows has none: what runs is ended as a tree. */
  readonly signals: boolean;
  /** Sign-ins and secrets go in the Keychain (macOS); elsewhere in a sealed file of the app. */
  readonly keychain: boolean;
  /** Where a saved secret is, in the user's words. */
  readonly keptIn: string;
  /** Where a company puts Claude Code's managed MCP list; its managed settings are beside it. */
  readonly managedMcpFile: string;
  /** What Python 3 is called, and whether a `python` found is only a stand-in that offers to install it: true, or a command that fails when it is one. */
  readonly python: { name: string; standIn(path: string): boolean | [command: string, args: string[]] };
  /** The folder of a Python environment its programs are in. */
  readonly venvPrograms: string;
  /** The tar that unpacks the app's downloads; Windows' own reads a .zip too. */
  tar(env?: NodeJS.ProcessEnv): string;
  /** Folders package managers put programs in, which an app started from the Dock or the Start menu may lack (Homebrew, GitHub CLI's installer). */
  packageFolders(home: string, env?: NodeJS.ProcessEnv): string[];
  /** Said when ssh-keygen is missing. */
  readonly noSshKeygen: string;
  /** The arguments that run one line in that shell without a terminal, and end. */
  quietLineArgs(line: string, kind: ShellKind): string[];
  /** The keys that empty what stands typed in a shell's line. */
  clearLine(kind: ShellKind): string;
  /** A program's name without its folder. */
  baseName(path: string): string;
  /** How the app is updated when it runs as the desktop app: a line in a terminal (macOS), its own installer (Windows). Null = by hand. */
  readonly appUpdate: "line" | "installer" | null;
}

export function makeSetup(id: SystemId, platform: NodeJS.Platform, arch: string = process.arch): SetupSide {
  const windows = id === "windows";
  return {
    target: `${platform}-${arch}`,
    programFile: (name) => (windows ? `${name}.exe` : name),
    caseless: windows,
    signals: !windows,
    keychain: id === "mac",
    keptIn: id === "mac" ? "the Keychain" : "the app’s saved sign-ins",
    // As Claude Code's docs name them for each system.
    managedMcpFile: { mac: "/Library/Application Support/ClaudeCode/managed-mcp.json", windows: "C:\\Program Files\\ClaudeCode\\managed-mcp.json", linux: "/etc/claude-code/managed-mcp.json" }[id],
    python: {
      name: windows ? "python" : "python3",
      // Windows: the Microsoft Store's, that only offers to install Python. A Mac: Apple's, which opens a window to install the developer tools.
      standIn: (path) => (windows ? /[\\/]WindowsApps[\\/]/i.test(path) : id === "mac" && path === "/usr/bin/python3" ? ["/usr/bin/xcode-select", ["-p"]] : false),
    },
    venvPrograms: windows ? "Scripts" : "bin",
    tar: (env = process.env) => (windows ? system32("tar.exe", env) : "tar"),
    packageFolders(home, env = process.env) {
      if (!windows) return ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/home/linuxbrew/.linuxbrew/bin", posix.join(home, ".local", "bin")];
      const programs = envOf(env, "ProgramFiles") ?? "C:\\Program Files";
      const local = envOf(env, "LOCALAPPDATA") ?? win32.join(home, "AppData", "Local");
      return [win32.join(programs, "GitHub CLI"), win32.join(local, "Microsoft", "WinGet", "Links"), win32.join(local, "Programs", "GitHub CLI")];
    },
    noSshKeygen: windows ? "This computer has no ssh-keygen. Turn on “OpenSSH Client” in Windows Settings → System → Optional features, then try again." : "This computer has no ssh-keygen. Install OpenSSH, then try again.",
    quietLineArgs: (line, kind) => (kind === "posix" ? ["-l", "-c", line] : kind === "powershell" ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", line] : ["/d", "/s", "/c", line]),
    // Ctrl-E Ctrl-U in bash and zsh; Escape in PowerShell and cmd.
    clearLine: (kind) => (kind === "posix" ? "\x05\x15" : "\x1b"),
    baseName: (path) => (windows ? path.split(/[\\/]/) : path.split("/")).at(-1)!,
    appUpdate: id === "mac" ? "line" : windows ? "installer" : null,
  };
}
