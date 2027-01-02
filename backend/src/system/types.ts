// What differs from one kind of computer to another, in one place. Everything else in the app asks `system` (./index.ts)
// and never looks at the OS itself; system/guard.test.ts holds to that.
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { SetupSide } from "./setup.ts";
import type { ComputerSide } from "./computer.ts";
import type { FilesSide } from "./files.ts";
import type { PlacesSide } from "./places.ts";
import type { ProcessesSide } from "./processes.ts";
import type { ToolsSide } from "./tools.ts";

export type SystemId = "mac" | "windows" | "linux";
/** The shell a terminal of the app runs, and commands are written for. */
export type ShellKind = "posix" | "powershell" | "cmd";

/** One way to install a program. Each system takes the ways it knows, in the order given, and the first that is here. */
export type InstallWay = (
  | { via: "script"; posix?: string; powershell?: string }
  | { via: "winget"; id: string }
  | { via: "scoop"; id: string; bucket?: string }
  | { via: "choco"; id: string }
  | { via: "brew"; id: string; cask?: boolean }
  | { via: "apt"; id: string }
  | { via: "npm"; id: string }
  /** Apple's developer tools (Git comes with them): a Mac only. */
  | { via: "xcode" }
) & {
  /** Only on these systems: a fallback one system needs and the others don't. Left out = wherever it works. */
  on?: readonly SystemId[];
};

/** A program the app can install. */
export interface Installable {
  /** For the user: "Codex", "GitHub's program". */
  name: string;
  ways: readonly InstallWay[];
  /** Where the user installs it by hand when no way is here. */
  page: string;
}

/** What this system would do for an `Installable`. */
export interface InstallPlan {
  /** One line for the app's terminal that tries each way until one works, and says where to go when none did. Null = none is here. */
  line: string | null;
  /** The ways it tries, as the user would read them: "winget install --id GitHub.cli". */
  tries: string[];
  /** Plain words when nothing here can install it: what to install first, or the page. */
  note: string | null;
}

export interface System {
  readonly id: SystemId;
  /** "macOS", "Windows", "Linux". */
  readonly name: string;
  /** "Finder", "File Explorer", "the file manager". */
  readonly fileManager: string;
  /** macOS holds one program to single files and ports (lib/lock.ts); Linux with bubblewrap; Windows has nothing like it. */
  readonly hasFence: boolean;
  /** What agents run is held away from single ports of this computer by the lock (macOS). Elsewhere the app refuses the programs it started itself (ws/peer.ts). */
  readonly closesPorts: boolean;

  // ---------- shell and command lines ----------
  /** The program a terminal runs: zsh or bash, PowerShell, or cmd. */
  shell(env?: NodeJS.ProcessEnv): string;
  shellKind(shell?: string): ShellKind;
  /** The arguments that run one line in that shell and end. */
  runLineArgs(line: string, shell?: string): string[];
  /** A program and its arguments as one line for that shell, with variables set for it. */
  commandLine(words: readonly string[], vars?: Record<string, string>, kind?: ShellKind): string;
  /** Variables before a line as a maker wrote it. */
  withVars(line: string, vars: Record<string, string>, kind?: ShellKind): string;
  /** Typed before a line so it runs in that folder. */
  cdLine(folder: string, kind?: ShellKind): string;

  // ---------- programs and their environment ----------
  /** The full path of a program as this system finds it (.exe and .cmd on Windows). Null = not here. */
  findProgram(name: string, env?: NodeJS.ProcessEnv): string | null;
  /** Starts a program; on Windows a .cmd from npm goes through cmd.exe. */
  spawn(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess;
  /** What a started program needs at least, added to `env` (SystemRoot, TEMP… on Windows). */
  baseEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  /** The name of PATH in `env` ("Path" on Windows), and its parts. */
  pathKey(env: NodeJS.ProcessEnv): string;
  splitPath(value: string | undefined): string[];
  joinPath(parts: readonly string[]): string;
  /** Folders installers put programs in, which a running app's PATH may lack. */
  installedFolders(home: string, env?: NodeJS.ProcessEnv): string[];
  /** Reads the PATH installers wrote since the app started into `env` (Windows). Never rejects. */
  refreshPath(env?: NodeJS.ProcessEnv): Promise<void>;

  // ---------- installing ----------
  installPlan(what: Installable, env?: NodeJS.ProcessEnv): InstallPlan;

  // ---------- paths ----------
  /** "C:\x", "\\server\x" on Windows; "/x" elsewhere. */
  isFullPath(path: string): boolean;

  // ---------- this computer, its processes, and programs the app drives (system/computer.ts, processes.ts, tools.ts) ----------
  readonly computer: ComputerSide;
  readonly processes: ProcessesSide;
  readonly tools: ToolsSide;
  /** Installing, terminals and sign-ins (system/setup.ts). */
  readonly setup: SetupSide;
  /** Folders and files: copies, sizes, archives, the Trash, the file manager, and listening ports (system/files.ts, ports.ts). */
  readonly files: FilesSide;
  /** Where programs are, Python environments, shells for scripts, stand-ins, and words for this computer (system/places.ts). */
  readonly places: PlacesSide;
}
