import { join } from "node:path";
import type { ProviderId } from "../../../../shared/providers.ts";
import type { Fence } from "../../lib/lock.ts";
import { type ApiAccess, KEY_VAR } from "../api/connections.ts";
import { apiFailure, apiGivesUp } from "../api/words.ts";
import { gitBash } from "../../lib/powershell.ts";
import { OWN_SERVER } from "./ownTools.ts";

export type OtherId = Exclude<ProviderId, "claude">;

/** Where a program finds its things. */
export interface Place {
  home: string;
  /** A folder of the app for this program alone; what we set is in here. */
  own: string;
  /** Another account than the one of this computer: its folder, what tells the program so, and the folder that its links lead to. */
  account?: { folder: string; vars: NodeJS.ProcessEnv; usual: string };
  /** Only for `api`: the service of the chat's model. */
  api?: ApiAccess;
}

/** An agent program besides Claude Code: how it is started so that it asks for everything, and what it needs to work at all. */
export interface OtherProgram {
  id: OtherId;
  command: string;
  args(place: Place): string[];
  /** The protocol it is talked to with. ACP = Agent Client Protocol. */
  speaks: "acp" | "codex";
  /** In a terminal of the user. */
  signIn: string;
  /** The same, when it has to be told where its folder is. */
  signInAt?(place: Place): string;
  /** Said to it right after hello: it does nothing before. */
  authMethod?: string;
  env(place: Place): NodeJS.ProcessEnv;
  /** Written before each start, so nobody else's settings let it do something without asking. */
  files?(place: Place): Record<string, string>;
  /** It keeps things of its own in those files and stops when it can't. They are still written anew before each start. */
  writesFiles?: boolean;
  /** Where it keeps its sign-in and its chats. `but` = in there, but not to be changed. */
  keeps(place: Place): string[];
  but?(place: Place): string[];
  needs?: Fence["needs"];
  /** It was seen to ask before each tool. From others "ask me first" of the guardrails is a no: nobody knows if they would wait. */
  asks: boolean;
  /** Its way of only answering questions, when it has one. */
  lookMode?: string;
  /** What it is called by the program, when that is not said in words. */
  toolName?(call: { toolCallId?: string; name?: string; title?: string }): string | null;
  /** Without a sign-in it says nothing at all. */
  quietWithoutSignIn?: boolean;
  /** The title of a command is the whole command, as far as it was seen. */
  titled?: boolean;
  /** It is signed in and its maker still says no: what the user should know. Null = it is something else. */
  refused?(why: string): string | null;
  /** Its own words for what went wrong. Left out = the usual ones, about its sign-in. */
  failed?(said: string, code: number): string;
  /** It tries again by itself without an end: from here on that is a failure, in these words. Null = it may go on. */
  givesUp?(meta: unknown): string | null;
  /** Its sign-in command goes on when the user is signed in, so the app ends it. */
  signInStays?: boolean;
  /** What it calls a tool of the app (`ownTools.ts`). Left out = it gets none of them. */
  shows?(tool: string): string;
  /** It connects to them at once and asks which there are only when it answers. */
  listsLate?: boolean;
  /** Free models work without a sign-in; then this is said. */
  says?(models: readonly { id: string }[]): string | null;
}

const AGY_DATA = "antigravity-acp";
const agyFolder = (own: string) => ["--gemini-dir", join(own, "home"), "--app-data-dir", AGY_DATA];
const quoted = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);
const NO = { allow: [], deny: [] };
const underscored = (tool: string) => `${OWN_SERVER}_${tool}`;
const shellIn = (own: string) => join(own, "shell/zsh");
/**
 * The shell for OpenCode's commands, which must not get the key. On a Mac a script drops it, then starts zsh. On Windows Git's
 * bash drops it from the file in BASH_ENV, which it reads before each command. Without Git OpenCode takes its own shell.
 */
export function keyless(own: string, platform: NodeJS.Platform = process.platform, bash: () => string | null = gitBash): { shell?: string; env: NodeJS.ProcessEnv; files: Record<string, string> } {
  if (platform !== "win32") return { shell: shellIn(own), env: {}, files: { [shellIn(own)]: `#!/bin/sh\nunset ${KEY_VAR}\nexec /bin/zsh "$@"\n` } };
  const found = bash();
  const first = join(own, "shell", "first.sh");
  return found === null ? { env: {}, files: {} } : { shell: found, env: { BASH_ENV: first.replaceAll("\\", "/") }, files: { [first]: `unset ${KEY_VAR}\n` } };
}

/** `more` = settings beside the ones that make it ask. */
const openCodeEnv = (own: string, more: object = {}): NodeJS.ProcessEnv => ({
  XDG_CONFIG_HOME: join(own, "config"),
  XDG_STATE_HOME: join(own, "s"),
  XDG_CACHE_HOME: join(own, "cache"),
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
  // The last one that fits counts. A list of what there is, as it has tools that start work on their own.
  OPENCODE_CONFIG_CONTENT: JSON.stringify({ autoupdate: false, share: "disabled", experimental: { todo: true } /* its list, for the checklist: off unless it is asked for */, permission: { "*": "deny", ...Object.fromEntries(["read", "list", "glob", "grep", "edit", "write", "patch", "shell", "bash", "webfetch", "websearch", "external_directory"].map((t) => [t, "ask"])), todowrite: "allow", todoread: "allow", [`${OWN_SERVER}_*`]: "allow" /* the app checks each call when it comes in */ }, ...more }),
});

export const OTHER_PROGRAMS: readonly OtherProgram[] = [
  {
    id: "codex",
    command: "codex",
    // Its own sandbox doesn't start inside of ours, which holds more.
    args: () => ["app-server"],
    speaks: "codex",
    signIn: "codex login",
    env: () => ({}),
    keeps: ({ home }) => [join(home, ".codex")],
    but: ({ home }) => [join(home, ".codex/config.toml"), join(home, ".codex/rules"), join(home, ".codex/hooks.json")],
    asks: false,
    shows: (tool) => `mcp__${OWN_SERVER}__${tool}`,
  },
  {
    id: "cursor",
    command: "cursor-agent",
    args: () => ["acp"],
    speaks: "acp",
    signIn: "cursor-agent login",
    env: ({ own }) => ({ CURSOR_CONFIG_DIR: join(own, "config"), NODE_COMPILE_CACHE: join(own, "cache/node"), NO_OPEN_BROWSER: "1" }),
    files: ({ own }) => ({ [join(own, "config/cli-config.json")]: JSON.stringify({ version: 1, editor: { vimMode: false }, permissions: NO }) }),
    writesFiles: true,
    keeps: ({ home }) => [join(home, ".cursor")],
    but: ({ home }) => [join(home, ".cursor/mcp.json"), join(home, ".cursor/cli-config.json"), join(home, ".cursor/hooks.json"), join(home, ".cursor/extensions")],
    needs: ["security"],
    asks: false,
    lookMode: "ask",
    shows: (tool) => `${OWN_SERVER}: ${tool}`,
    listsLate: true,
  },
  {
    id: "gemini",
    command: "gemini",
    args: ({ own }) => ["--acp", "--admin-policy", join(own, "ask-first.toml"), "-e", "none", "--approval-mode", "default"],
    speaks: "acp",
    signIn: "gemini",
    // No NO_BROWSER here: it would take our first words for a code from Google and send them there.
    env: ({ own }) => ({ GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(own, "settings.json") }),
    files: ({ own }) => ({
      [join(own, "settings.json")]: JSON.stringify({ general: { enableAutoUpdate: false, enableAutoUpdateNotification: false }, security: { disableYoloMode: true, disableAlwaysAllow: true, enablePermanentToolApproval: false, folderTrust: { enabled: true } }, hooksConfig: { enabled: false }, mcp: { allowed: [OWN_SERVER] }, tools: { sandbox: false }, experimental: { enableAgents: false }, telemetry: { enabled: false } }),
      [join(own, "ask-first.toml")]: [
        ["*", "ask_user", 900],
        ["update_topic", "allow", 950],
        ["mcp_*", "deny", 960],
        [`mcp_${OWN_SERVER}_*`, "allow", 970],
        ...["invoke_agent", "activate_skill", "enter_plan_mode", "exit_plan_mode", "save_memory", "ask_user"].map((t): [string, string, number] => [t, "deny", 960]),
      ].map(([tool, decision, priority]) => `[[rule]]\ntoolName = "${tool}"\ndecision = "${decision}"\npriority = ${priority}\n`).join("\n"),
    }),
    keeps: ({ home }) => [join(home, ".gemini")],
    but: ({ home }) => ["settings.json", "policies", "extensions", "commands", "skills", "GEMINI.md", "trustedFolders.json"].map((f) => join(home, ".gemini", f)),
    asks: true,
    shows: (tool) => `mcp_${OWN_SERVER}_${tool}`,
    titled: true,
    quietWithoutSignIn: true,
    signInStays: true,
    refused: (why) => (/no longer supported|migrate to/i.test(why) ? "You are signed in, but Google no longer lets personal accounts use Gemini in programs like this one. Use Antigravity, right below: it is what Google made for them. A paid Gemini API key or a company licence still works here: sign in again and pick that." : null),
    toolName: ({ toolCallId }) => /^([a-z_]+?)__/.exec(toolCallId ?? "")?.[1] ?? null,
  },
  {
    // Google's own program, unchanged, over the protocol: their terms allow that, but not to use its sign-in elsewhere
    // (antigravity.google/docs/faq). How it is started is adapted from T3 Code (MIT, © 2026 T3 Tools Inc.,
    // docs/licences/t3code.txt): antigravityAuthSupport.ts.
    id: "antigravity",
    command: "agy",
    args: ({ own }) => ["acp", ...agyFolder(own)],
    speaks: "acp",
    signIn: "agy acp --login",
    signInAt: ({ own }) => `env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 AGY_ACP_FORCE_FILE_STORAGE=1 AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp ${agyFolder(own).map(quoted).join(" ")} --login`,
    authMethod: "oauth-personal",
    env: ({ own }) => ({
      GEMINI_HOME: join(own, "home"),
      // Its sign-in stays in the app's folder: the Keychain has only one for all, and that is behind the fence.
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      // Without a sign-in it says so then, and doesn't wait for a browser.
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      // These would win over the account.
      GEMINI_API_KEY: undefined,
      GOOGLE_API_KEY: undefined,
      GOOGLE_APPLICATION_CREDENTIALS: undefined,
    }),
    files: ({ own }) => ({ [join(own, "home", AGY_DATA, "settings.json")]: JSON.stringify({ auth: { type: "oauth-personal" }, permissions: { allow: [], ask: ["command(*)", "write_file(*)"], deny: ["mcp(*)"] } }) }),
    writesFiles: true,
    // All in the app's own folder, so no hooks, tools or rules of the user's ~/.gemini either.
    keeps: () => [],
    asks: false,
    quietWithoutSignIn: true,
    refused: (why) => (/SUBSCRIPTION_REQUIRED|not eligible|account.{0,40}(restricted|not supported)/i.test(why) ? "You are signed in, but Google says this account can't use Antigravity. Sign in again with another Google account." : null),
    // "Run view_file?", "Running view_file"
    toolName: ({ title }) => (title === "Run command" ? "run_command" : (/^(?:Run |Running )?([a-z]+(?:_[a-z]+)+)\??$/.exec(title ?? "")?.[1] ?? null)),
  },
  {
    id: "grok",
    command: "grok",
    args: () => ["agent", "stdio"],
    speaks: "acp",
    signIn: "grok login",
    env: () => ({}),
    keeps: ({ home }) => [join(home, ".grok")],
    asks: false,
    shows: (tool) => `${OWN_SERVER}__${tool}`,
  },
  {
    id: "opencode",
    command: "opencode",
    args: () => ["acp"],
    speaks: "acp",
    signIn: "opencode auth login",
    // Its state is its own: commands run in a second process of it that is found there, and one the user started is not behind the lock.
    env: ({ own }) => openCodeEnv(own),
    keeps: ({ home }) => [join(home, ".local/share/opencode")],
    asks: true,
    shows: underscored,
    says: (models) => (models.length > 0 && models.every((m) => /-free$|\/big-pickle$/.test(m.id)) ? "Only its free models are here. To add yours, sign in below." : null),
  },
  {
    // The user's own services for models. OpenCode runs them, in a folder of its own: no sign-in of the user is in there.
    id: "api",
    command: "opencode",
    args: () => ["acp"],
    speaks: "acp",
    signIn: "",
    env: ({ own, api }) => ({
      ...openCodeEnv(own, { enabled_providers: Object.keys(api?.provider ?? {}), provider: api?.provider ?? {}, ...(keyless(own).shell === undefined ? {} : { shell: keyless(own).shell }) }),
      ...keyless(own).env,
      XDG_DATA_HOME: join(own, "d"),
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      ...api?.vars,
    }),
    // Commands don't get the key: `env` would show it to the model.
    files: ({ own }) => keyless(own).files,
    keeps: () => [],
    asks: true,
    shows: underscored,
    failed: apiFailure,
    givesUp: apiGivesUp,
  },
];

/** It takes the app's own tools. Claude always does; of the others those that say how they name them. */
export const takesTools = (id: ProviderId): boolean => id === "claude" || OTHER_PROGRAMS.some((p) => p.id === id && p.shows !== undefined);
