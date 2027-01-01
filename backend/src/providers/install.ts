// Adapted from T3 Code (MIT, © 2026 T3 Tools Inc., docs/licences/t3code.txt): packages/shared/src/vendorCliInstall.ts.
import { join } from "node:path";
import { joinPath, pathOf, splitPath } from "../lib/onWindows.ts";
import { PROVIDER_IDS, type ProviderId } from "../../../shared/providers.ts";

/**
 * The makers' own commands. The server runs these and the page shows them, so both have them from here, and nothing else
 * can be run. Read on 24 Dec 2026 in the makers' docs; Grok's in docs.grok.com, OpenCode's in opencode.ai/docs.
 */
const OPENCODE = "curl -fsSL https://opencode.ai/v2/install | bash";
const INSTALL: Record<ProviderId, string> = {
  claude: "curl -fsSL https://claude.ai/install.sh | bash",
  // CODEX_NON_INTERACTIVE skips the script's "Start Codex now?".
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
  // Served by Cursor, but its docs no longer name it: they lead to Grok's. So it is shown and not run.
  cursor: "curl -fsS https://cursor.com/install | bash",
  gemini: "npm install -g @google/gemini-cli",
  antigravity: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  grok: "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
  opencode: OPENCODE,
  // It runs them.
  api: OPENCODE,
};
const ONLY_SHOWN: readonly ProviderId[] = ["cursor"];

export const installCommand = (id: ProviderId): string => INSTALL[id];
export const mayInstall = (id: ProviderId): boolean => !ONLY_SHOWN.includes(id);

/** Where these put their programs. None of them changes the PATH of this server, which is already running. */
export function withInstalled(env: NodeJS.ProcessEnv, home: string): string {
  const folders = [".local/bin", ".opencode/bin", ".grok/bin"].map((f) => join(home, f));
  return joinPath([...new Set([...splitPath(pathOf(env)), ...folders])]);
}

export const isProvider = (id: unknown): id is ProviderId => PROVIDER_IDS.includes(id as ProviderId);
