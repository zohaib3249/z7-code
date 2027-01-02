// Adapted from T3 Code (MIT, © 2026 T3 Tools Inc., docs/licences/t3code.txt): packages/shared/src/vendorCliInstall.ts.
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { envOf, hasProgram, isWindows, joinPath, pathOf, splitPath, withPath } from "../lib/onWindows.ts";
import { PROVIDER_IDS, type ProviderId, PROVIDERS, type SetUpStep } from "../../../shared/providers.ts";

type Platform = NodeJS.Platform;

/**
 * The makers' own commands, for each system. The server runs these and the page shows them, so both have them from here,
 * and nothing else can be run. Read on 2 Jan 2027 in the makers' docs:
 * - Claude Code: code.claude.com/docs/en/setup
 * - Codex: developers.openai.com/codex/cli (its Windows tab)
 * - Cursor: cursor.com/docs/cli now leads to Grok's docs; the scripts are still served by cursor.com
 * - Gemini CLI: github.com/google-gemini/gemini-cli (npm on every system)
 * - Antigravity: antigravity.google/docs/cli
 * - Grok: docs.grok.com/build/overview
 * - OpenCode: opencode.ai/docs ("On Windows, the curl command needs bash": WinGet or npm there)
 * On Windows they run in PowerShell (the terminal of `Terminals.run`), on a Mac and Linux in the user's shell.
 */
interface Ways {
  unix: string;
  /** PowerShell lines, the first one that can run here. `needs` = a program that must be here for it. */
  windows: readonly { line: string; needs?: string }[];
}
const OPENCODE: Ways = {
  unix: "curl -fsSL https://opencode.ai/v2/install | bash",
  windows: [
    // Agreed to beforehand: the user pressed Install, and WinGet would stop to ask.
    { line: "winget install --id Anomaly.OpenCode --exact --accept-source-agreements --accept-package-agreements", needs: "winget" },
    { line: "npm install -g @opencode/cli", needs: "npm" },
  ],
};
const WAYS: Record<ProviderId, Ways> = {
  claude: { unix: "curl -fsSL https://claude.ai/install.sh | bash", windows: [{ line: "irm https://claude.ai/install.ps1 | iex" }] },
  // CODEX_NON_INTERACTIVE skips the script's "Start Codex now?". On Windows it asks in the terminal, and Enter is a no.
  codex: { unix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh", windows: [{ line: "irm https://chatgpt.com/codex/install.ps1 | iex" }] },
  // Served by Cursor, but its docs no longer name them: they lead to Grok's. So they are shown and not run.
  cursor: { unix: "curl -fsS https://cursor.com/install | bash", windows: [{ line: "irm 'https://cursor.com/install?win32=true' | iex" }] },
  gemini: { unix: "npm install -g @google/gemini-cli", windows: [{ line: "npm install -g @google/gemini-cli", needs: "npm" }] },
  antigravity: { unix: "curl -fsSL https://antigravity.google/cli/install.sh | bash", windows: [{ line: "irm https://antigravity.google/cli/install.ps1 | iex" }] },
  grok: { unix: "curl -fsSL https://x.ai/cli/unified/install.sh | bash", windows: [{ line: "irm https://x.ai/cli/unified/install.ps1 | iex" }] },
  opencode: OPENCODE,
  // It runs them.
  api: OPENCODE,
};
const ONLY_SHOWN: readonly ProviderId[] = ["cursor"];
const NODE = "Node.js from nodejs.org";

/** The command that installs it here, in the shell it is meant for. */
export const installCommand = (id: ProviderId, platform: Platform = process.platform, has: (program: string) => boolean = hereHas): string => installStep(id, platform, has).command;
export const mayInstall = (id: ProviderId): boolean => !ONLY_SHOWN.includes(id);

/**
 * How it is installed on this system: the command, the shell it is for, whether the app may run it, and what the user must
 * know first. `has` = whether a program is on this computer; npm and WinGet are not everywhere.
 */
export function installStep(id: ProviderId, platform: Platform = process.platform, has: (program: string) => boolean = hereHas): SetUpStep {
  const ways = WAYS[id];
  const name = PROVIDERS[id];
  // It runs in a login shell there, which finds npm where the user's own terminal does; this server may not.
  if (!isWindows(platform)) return { command: ways.unix, runs: mayInstall(id), shell: "terminal" };
  const way = ways.windows.find((w) => w.needs === undefined || has(w.needs));
  if (way !== undefined) return { command: way.line, runs: mayInstall(id), shell: "powershell" };
  const last = ways.windows.at(-1)!;
  const says =
    ways.windows.length > 1
      ? `${name} is installed on Windows with WinGet or with npm, and neither is on this computer. Install ${NODE} (it brings npm), then press Check again.`
      : `${name} is installed with npm, which comes with ${NODE}. Install Node.js first, then press Check again.`;
  return { command: last.line, runs: false, shell: "powershell", says };
}

/**
 * Where these put their programs. None of them changes the PATH of this server, which is already running, so a program
 * installed a minute ago is found only here. On Windows also where npm, WinGet and Scoop put theirs.
 */
export function installedFolders(env: NodeJS.ProcessEnv, home: string, platform: Platform = process.platform): string[] {
  if (!isWindows(platform)) return [".local/bin", ".opencode/bin", ".grok/bin"].map((f) => posix.join(home, f));
  const local = envOf(env, "LOCALAPPDATA") ?? win32.join(home, "AppData", "Local");
  const roaming = envOf(env, "APPDATA") ?? win32.join(home, "AppData", "Roaming");
  return [
    win32.join(home, ".local", "bin"), // Claude Code
    win32.join(local, "Programs", "OpenAI", "Codex", "bin"),
    win32.join(local, "cursor-agent"),
    win32.join(local, "agy", "bin"), // Antigravity
    win32.join(home, ".grok", "bin"),
    win32.join(home, ".opencode", "bin"),
    win32.join(roaming, "npm"), // npm install -g: Gemini, and the npm ways of the others
    win32.join(envOf(env, "ProgramFiles") ?? "C:\\Program Files", "nodejs"), // npm itself, when Node.js came after the app
    win32.join(local, "Microsoft", "WinGet", "Links"),
    win32.join(local, "Microsoft", "WindowsApps"), // winget itself
    win32.join(envOf(env, "SCOOP") ?? win32.join(home, "scoop"), "shims"),
  ];
}

/** PATH with the folders of `installedFolders` after it. */
export function withInstalled(env: NodeJS.ProcessEnv, home: string, platform: Platform = process.platform): string {
  const now = splitPath(pathOf(env, platform), platform);
  const seen = new Set(now.map((f) => (isWindows(platform) ? f.toLowerCase() : f)));
  const more = installedFolders(env, home, platform).filter((f) => !seen.has(isWindows(platform) ? f.toLowerCase() : f));
  return joinPath([...new Set([...now, ...more])], platform);
}

/** Whether a program is here, also in the folders that installs put theirs in. */
const hereHas = (program: string): boolean => hasProgram(program, withPath(process.env, withInstalled(process.env, homedir())));

export const isProvider = (id: unknown): id is ProviderId => PROVIDER_IDS.includes(id as ProviderId);
