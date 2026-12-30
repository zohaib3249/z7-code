import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { realPath } from "../lib/realPath.ts";

// Claude Code gives each conversation a folder of its own under /tmp, gone after a restart, and tells the agent to put
// its scripts there. The next chat, or the next helper, then writes the same script again. So each repo has one that stays.

/** Where the scripts of a repo lie, for all its chats and copies. */
export function scriptsAt(dataDir: string, repo: { id: string; title: string }): string {
  const name = repo.title.split("/").at(-1)!.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+/, "") || "repo";
  return join(dataDir, "scripts", `${name}-${repo.id.replace(/[^a-zA-Z0-9]/g, "").slice(-6)}`);
}
/** Made when it is not there yet. */
export function scriptsOf(dataDir: string, repo: { id: string; title: string }): string {
  const folder = scriptsAt(dataDir, repo);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // The lock and Claude Code both go by where it really is.
  return realPath(folder);
}

export const scriptsText = (folder: string): string => `# Scripts
A script that somebody could need again (runs the tests with their settings, makes test data, checks something) goes into ${folder}. All agents, chats and copies of this repo share that folder. It stays, and is not part of the repo.
- Look there first (\`ls\`), and use or change what fits instead of writing a second one. If the repo has a script of its own for it, use that.
- Its first comment line says what it does and how it is called. It takes the folder, ports and names as arguments, as other chats work in other copies. No passwords in it.
- Only what nobody needs again goes into a temporary folder. The user finds a script by its full path, so name that when you mention it.`;
