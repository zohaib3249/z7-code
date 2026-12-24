// Where a second account of a program lives. Each one has a folder of its own that only holds its sign-in; all else in
// there is a link to the folder the program has anyway. So a chat goes on with another account, the skills and settings
// are the same everywhere, and two chats can work with two accounts at once. As T3 Code does it (MIT, © 2026 T3 Tools
// Inc., docs/licences/t3code.txt): ClaudeHome, CodexHomeLayout.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import type { ProviderId } from "../../../shared/providers.ts";

export interface Home {
  /** The folder the program has anyway. */
  usual(env: NodeJS.ProcessEnv): string;
  /** Where the same is, inside the folder of an account. */
  inside: string;
  /** Tells the program to look there. */
  vars(folder: string, usual: string): Record<string, string>;
  /** The file with the sign-in. Claude Code only has one when there is no Keychain. */
  signIn: string;
  /** Linked, when it is there. */
  shares(name: string): boolean;
  /** Made when it is not there yet: else the first chat would put it into the account's own folder. */
  makes: readonly string[];
}

const CLAUDE_SHARES = new Set(["projects", "sessions", "file-history", "tasks", "todos", "plans", "session-env", "shell-snapshots", "paste-cache", "history.jsonl", "settings.json", "settings.local.json", "CLAUDE.md", "rules", "skills", "agents", "commands", "plugins", "hooks", "output-styles", "keybindings.json"]);
const SQLITE_PARTS = /\.(db|sqlite)-(wal|shm|journal)$/;

const inHome = (env: NodeJS.ProcessEnv, ...parts: string[]) => join(env.HOME || homedir(), ...parts);

/** Cursor and Grok are not here: they have no way to be told where another sign-in is. */
export const HOMES: Partial<Record<ProviderId, Home>> = {
  claude: {
    usual: (env) => env.CLAUDE_CONFIG_DIR || inHome(env, ".claude"),
    inside: "",
    // Never HOME: the Keychain would be another one.
    vars: (folder) => ({ CLAUDE_CONFIG_DIR: folder }),
    signIn: ".credentials.json",
    shares: (name) => CLAUDE_SHARES.has(name),
    makes: ["projects", "sessions", "file-history", "tasks", "plans", "session-env", "shell-snapshots"],
  },
  codex: {
    usual: (env) => env.CODEX_HOME || inHome(env, ".codex"),
    inside: "",
    vars: (folder, usual) => ({ CODEX_HOME: folder, CODEX_SQLITE_HOME: usual }),
    signIn: "auth.json",
    shares: (name) => !/^(auth\.(json|lock)|models_cache.*\.json|log|memories|tmp|\.DS_Store)$/.test(name) && !/\.sqlite/.test(name),
    makes: ["sessions", "archived_sessions", "shell_snapshots", "skills"],
  },
  gemini: {
    usual: (env) => join(env.GEMINI_CLI_HOME || inHome(env), ".gemini"),
    inside: ".gemini",
    vars: (folder) => ({ GEMINI_CLI_HOME: folder }),
    signIn: "oauth_creds.json",
    shares: (name) => !/^(oauth_creds\.json|google_accounts\.json|gemini-credentials\.json|installation_id|\.DS_Store)$/.test(name),
    makes: ["tmp", "history"],
  },
  opencode: {
    usual: (env) => join(env.XDG_DATA_HOME || inHome(env, ".local/share"), "opencode"),
    inside: "opencode",
    vars: (folder) => ({ XDG_DATA_HOME: folder }),
    signIn: "auth.json",
    shares: (name) => !/^(auth\.json|log|\.DS_Store)$/.test(name) && !SQLITE_PARTS.test(name),
    makes: ["snapshot"],
  },
};

/**
 * Before each start. `closed` = what the program may not change in its usual folder: something of that name that is no
 * link was put there by an agent, and is moved away.
 */
export function link(home: Home, folder: string, usual: string, closed: readonly string[] = []): void {
  const at = join(folder, home.inside);
  mkdirSync(at, { recursive: true, mode: 0o700 });
  // An agent can write in there. A link in the place of the folder would make the app change other files.
  const real = join(realpathSync(dirname(dirname(folder))), basename(dirname(folder)), basename(folder), home.inside);
  if (realpathSync(at) !== real) throw new Error("the folder of an account leads somewhere else");
  for (const name of home.makes) mkdirSync(join(usual, name), { recursive: true });
  const shared = readdirSync(usual).filter((n) => home.shares(n));
  for (const name of [...new Set([...readdirSync(at), ...closed])]) {
    if (shared.includes(name) || !home.shares(name)) continue;
    if (kindOf(join(at, name)) === "link" && !existsSync(join(at, name))) rmSync(join(at, name));
    else if (closed.includes(name) && kindOf(join(at, name)) !== null) putAside(join(at, name));
  }
  for (const name of shared) {
    const [from, to] = [join(at, name), join(usual, name)];
    const kind = kindOf(from);
    if (kind === "link" && readlinkSync(from) === to) continue;
    if (kind === "link") rmSync(from);
    else if (kind === "own") putAside(from);
    symlinkSync(to, from);
  }
}

/** A sign-in in the environment wins over the one of the account, so it is left out for one of the app's accounts. */
const WINS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_REFRESH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR"];
/** What Claude Code is started with, so that it works with this account. No `vars` = the computer's own. */
export function claudeAs(env: NodeJS.ProcessEnv, vars: Record<string, string> = {}): NodeJS.ProcessEnv {
  return Object.keys(vars).length === 0 ? { ...env } : { ...Object.fromEntries(Object.entries(env).filter(([k]) => !WINS.includes(k))), ...vars };
}

/** Whether an account that goes has something in it that is only there: put aside, or made before there was a usual folder. */
export function hasOwn(home: Home, folder: string): boolean {
  const at = join(folder, home.inside);
  return existsSync(at) && readdirSync(at).some((n) => kindOf(join(at, n)) === "own" && (home.shares(n) || n.includes(".aside-")) && !home.makes.includes(n));
}

const kindOf = (path: string): "link" | "own" | null => {
  const s = lstatSync(path, { throwIfNoEntry: false });
  return s === undefined ? null : s.isSymbolicLink() ? "link" : "own";
};
/** Nothing of the user is thrown away. */
const putAside = (path: string) => renameSync(path, `${path}.aside-${Date.now()}`);

/** Claude Code keeps the user's own tool servers beside who is signed in, so they can't be a link. */
export function sameServers(folder: string, env: NodeJS.ProcessEnv): void {
  const from = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : inHome(env, ".claude.json");
  const to = join(folder, ".claude.json");
  const [usual, own] = [readJson(from), readJson(to)];
  const servers = usual?.mcpServers ?? {};
  if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("the settings of an account lead somewhere else");
  if (own !== null && JSON.stringify(own.mcpServers ?? {}) === JSON.stringify(servers)) return;
  if (own === null && existsSync(to)) return; // it is being written
  writeJson(to, { ...own, mcpServers: servers });
}

export function readJson(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
/** Complete or as before; only for the user's eyes. */
export function writeJson(path: string, value: unknown): void {
  writePrivate(path, `${JSON.stringify(value, null, 2)}\n`);
}
export function writePrivate(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // A new file with a name nobody knows: an agent may have put a link there.
  const next = `${path}.${randomUUID()}`;
  writeFileSync(next, text, { mode: 0o600, flag: "wx" });
  renameSync(next, path);
}
