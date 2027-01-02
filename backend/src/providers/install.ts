// Adapted from T3 Code (MIT, © 2026 T3 Tools Inc., docs/licences/t3code.txt): packages/shared/src/vendorCliInstall.ts.
import { homedir } from "node:os";
import { PROVIDER_IDS, type ProviderId, PROVIDERS, type SetUpStep } from "../../../shared/providers.ts";
import { type Installable, type InstallWay, system, type System } from "../system/index.ts";

/**
 * Every way each program is installed. The system keeps the ways it has the tools for, in this order, and the terminal
 * tries them until one works: the maker's script first, then WinGet, npm, Scoop and Chocolatey on Windows. On a Mac and
 * Linux it is the maker's line alone, as it always was. Read on 2 Jan 2027:
 * - Claude Code: code.claude.com/docs/en/setup (script, WinGet Anthropic.ClaudeCode, npm @anthropic-ai/claude-code);
 *   Scoop main "claude-code", Chocolatey "claude-code" (community)
 * - Codex: github.com/openai/codex (script, npm @openai/codex); WinGet OpenAI.Codex (by OpenAI); Scoop main "codex",
 *   Chocolatey "codex" (community)
 * - Cursor: the scripts served by cursor.com; Scoop main "cursor-cli" (community). Its docs now lead to Grok's, so it is shown and not run
 * - Gemini CLI: github.com/google-gemini/gemini-cli (npm @google/gemini-cli); Chocolatey "gemini-cli" (community)
 * - Antigravity: antigravity.google/docs/cli (script); WinGet Google.AntigravityCLI (by Google); Scoop main "antigravity-cli",
 *   Chocolatey "antigravity-cli" (community)
 * - Grok: docs.grok.com/build/overview (script); WinGet xAI.GrokBuild (by xAI); Scoop main "grok-cli" (community)
 * - OpenCode: opencode.ai/docs (script, WinGet Anomaly.OpenCode, npm @opencode/cli; "on Windows, the curl command needs
 *   bash"); Scoop main "opencode", Chocolatey "opencode" (community)
 * The server runs these and the page shows them, so both have them from here, and nothing else can be run.
 */
const WIN = ["windows"] as const;
const script = (posix: string, powershell?: string): InstallWay => ({ via: "script", posix, ...(powershell ? { powershell } : {}) });
/** The fallbacks Windows has: WinGet, npm, Scoop, Chocolatey, in that order. */
function onWindows({ winget, npm, scoop, choco }: { winget?: string; npm?: string; scoop?: string; choco?: string }): InstallWay[] {
  return [
    ...(winget ? [{ via: "winget", id: winget, on: WIN } as const] : []),
    ...(npm ? [{ via: "npm", id: npm, on: WIN } as const] : []),
    ...(scoop ? [{ via: "scoop", id: scoop, on: WIN } as const] : []),
    ...(choco ? [{ via: "choco", id: choco, on: WIN } as const] : []),
  ];
}

const OPENCODE: Installable = {
  name: PROVIDERS.opencode,
  page: "https://opencode.ai/docs",
  ways: [script("curl -fsSL https://opencode.ai/v2/install | bash"), ...onWindows({ winget: "Anomaly.OpenCode", npm: "@opencode/cli", scoop: "opencode", choco: "opencode" })],
};
export const PROGRAMS: Record<ProviderId, Installable> = {
  claude: {
    name: PROVIDERS.claude,
    page: "https://code.claude.com/docs/en/setup",
    ways: [script("curl -fsSL https://claude.ai/install.sh | bash", "irm https://claude.ai/install.ps1 | iex"), ...onWindows({ winget: "Anthropic.ClaudeCode", npm: "@anthropic-ai/claude-code", scoop: "claude-code", choco: "claude-code" })],
  },
  codex: {
    name: PROVIDERS.codex,
    page: "https://developers.openai.com/codex/cli",
    // CODEX_NON_INTERACTIVE skips the script's questions ("Replace it…?", "Start Codex now?"): in the app's terminal nobody answers, and it would wait forever.
    ways: [script("curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh", "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex"), ...onWindows({ winget: "OpenAI.Codex", npm: "@openai/codex", scoop: "codex", choco: "codex" })],
  },
  cursor: {
    name: PROVIDERS.cursor,
    page: "https://cursor.com/cli",
    ways: [script("curl -fsS https://cursor.com/install | bash", "irm 'https://cursor.com/install?win32=true' | iex"), ...onWindows({ scoop: "cursor-cli" })],
  },
  // npm is its maker's way everywhere. On a Mac and Linux it runs in a login shell, which finds npm where the user's own
  // terminal does, and this server may not: so there it is the maker's line, not a way that needs npm here.
  gemini: { name: PROVIDERS.gemini, page: "https://github.com/google-gemini/gemini-cli", ways: [script("npm install -g @google/gemini-cli"), ...onWindows({ npm: "@google/gemini-cli", choco: "gemini-cli" })] },
  antigravity: {
    name: PROVIDERS.antigravity,
    page: "https://antigravity.google/docs/cli",
    ways: [script("curl -fsSL https://antigravity.google/cli/install.sh | bash", "irm https://antigravity.google/cli/install.ps1 | iex"), ...onWindows({ winget: "Google.AntigravityCLI", scoop: "antigravity-cli", choco: "antigravity-cli" })],
  },
  grok: {
    name: PROVIDERS.grok,
    page: "https://docs.grok.com/build/overview",
    ways: [script("curl -fsSL https://x.ai/cli/unified/install.sh | bash", "irm https://x.ai/cli/unified/install.ps1 | iex"), ...onWindows({ winget: "xAI.GrokBuild", scoop: "grok-cli" })],
  },
  opencode: OPENCODE,
  // It runs them.
  api: OPENCODE,
};
const ONLY_SHOWN: readonly ProviderId[] = ["cursor"];
export const mayInstall = (id: ProviderId): boolean => !ONLY_SHOWN.includes(id);

/** Node.js, for what only npm installs when npm is not here. */
export const NODE: Installable = {
  name: "Node.js",
  page: "https://nodejs.org",
  ways: [
    { via: "winget", id: "OpenJS.NodeJS.LTS" },
    { via: "scoop", id: "nodejs-lts" },
    { via: "choco", id: "nodejs-lts" },
    { via: "brew", id: "node" },
  ],
};

/** The line that installs it here, in the shell it is meant for. Empty = nothing here can. */
export const installCommand = (id: ProviderId, sys: System = system, env: NodeJS.ProcessEnv = process.env): string => installStep(id, sys, env).command;

/**
 * How it is installed here: the line the terminal runs, the ways it tries, whether the app may run it, and what the
 * user must know first. When only npm could install it and npm is missing, the step installs Node.js first.
 */
export function installStep(id: ProviderId, sys: System = system, env: NodeJS.ProcessEnv = process.env): SetUpStep {
  const what = PROGRAMS[id];
  const plan = sys.installPlan(what, env);
  const shell = sys.shellKind() === "posix" ? ("terminal" as const) : ("powershell" as const);
  if (plan.line !== null) return { command: plan.line, tries: plan.tries, runs: mayInstall(id), shell };
  const node = what.ways.some((w) => w.via === "npm") ? sys.installPlan(NODE, env) : null;
  if (node?.line != null) return { command: node.line, tries: node.tries, runs: mayInstall(id), shell, says: `${what.name} is installed with npm, which comes with Node.js, and Node.js is not on this computer yet. Install Node.js first, then press Check again to install ${what.name}.` };
  return { command: "", tries: [], runs: false, shell, says: plan.note ?? `Install ${what.name} from ${what.page}, then press Check again.` };
}

/** PATH with the folders installers put programs in after it: none of them changes the PATH of this server, which is already running. */
export function withInstalled(env: NodeJS.ProcessEnv, home: string = homedir(), sys: System = system): string {
  const now = sys.splitPath(env[sys.pathKey(env)]);
  const same = (f: string) => (sys.setup.caseless ? f.toLowerCase() : f);
  const seen = new Set(now.map(same));
  const more = sys.installedFolders(home, env).filter((f) => !seen.has(same(f)));
  return sys.joinPath([...new Set([...now, ...more])]);
}

export const isProvider = (id: unknown): id is ProviderId => PROVIDER_IDS.includes(id as ProviderId);
