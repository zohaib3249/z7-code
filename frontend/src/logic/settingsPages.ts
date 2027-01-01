import type { IconName } from "../ui/icons.tsx";
import { HREF, type Route } from "./route.ts";

/** The pages of Settings, in the order the left bar has them. `find` = other words for what is on it. */
export const SETTINGS_PAGES = [
  { id: "general", title: "General", icon: "sliders", about: "How chats start, what the app tells you, and what agents may do.", find: "no questions mode ask asking decide alone autonomous bypass permissions restrictions allow everything passwords secrets env redact hidden raw context debug debugger system prompt notices notifications browser start mode flagged refused safety messages keep remove privacy saved snippets templates prompts version update newest download code map index graph symbols functions classes docstrings" },
  { id: "appearance", title: "Appearance", icon: "contrast", about: "Colours, text and movement. Everything counts at once.", find: "light dark theme look color colour glow contrast font letters text size corners round width animation motion" },
  { id: "shortcuts", title: "Shortcuts", icon: "keyboard", about: "The keys are those of VS Code. Each can be changed; it counts at once, in this window and browser.", find: "keys keyboard keybindings hotkeys vscode vs code" },
  { id: "extensions", title: "Extensions", icon: "ui", about: "Colours, icons, snippets and languages made for VS Code, for your code page.", find: "vscode vs code theme themes dracula monokai material icons snippets syntax open vsx marketplace add install" },
  { id: "providers", title: "Providers", icon: "spark", about: "The programs and models your chats can work with.", find: "claude codex cursor gemini antigravity google grok opencode api key base url openai anthropic openrouter ollama local model sign in account own settings" },
  { id: "limits", title: "Limits", icon: "gauge", about: "How much is used, and where all agents stop.", find: "usage percent stop weekly 5-hour cost minutes" },
  { id: "github", title: "GitHub", icon: "branch", about: "Accounts and the repo list in the left bar.", find: "accounts repos refresh pull request push" },
  { id: "plugins", title: "Plugins", icon: "archive", about: "A plugin brings skills, agents, MCP servers or programs. What you add works in every repo.", find: "install marketplace claude code tools" },
  { id: "skills", title: "Skills", icon: "brainstorm", about: "A skill tells agents how to do one kind of work. They open it when a task needs it, or you pick it in a chat with “/”.", find: "install claude code slash commands" },
  { id: "agents", title: "Agents and rules", icon: "book", about: "Who works for you, what they are told in every chat, and what they may never do.", find: "agent subagent helpers guardrails coder reviewer planner forbidden" },
  { id: "memory", title: "Memory", icon: "archive", about: "What agents remember for every repo, for one repo and in single chats, the most important first.", find: "remember remembered facts decisions forget learn notes priority knowledge" },
  { id: "automations", title: "Automations", icon: "auto", about: "What agents start by themselves, and what they did. Tickets and pull requests are in the Inbox.", find: "schedule trigger every day when mention review checks activity runs jira github" },
  { id: "mcp", title: "MCP servers", icon: "plug", about: "Programs and web services Claude can use as tools.", find: "install tools connect api key claude code" },
  { id: "apps", title: "Apps", icon: "flows", about: "Read and used for you, each with its own sign-in.", find: "connected connect jira slack google meet tickets" },
  { id: "artifacts", title: "Artifacts", icon: "artifact", about: "All pages, documents and diagrams your agents made.", find: "reports charts files pictures deleted" },
  { id: "team", title: "Skills repo", icon: "map", about: "Your team’s rules, skills and agents.", find: "rules skills agents terminal hooks merge" },
  { id: "folders", title: "Folders and copies", icon: "folder", about: "Where repos and the agents’ copies are kept, and backups of your chats.", find: "working folder worktree disk clean backup restore history lost damaged" },
  { id: "computer", title: "This computer", icon: "laptop", about: "What is in use and what runs on it, sleep, battery and internet.", find: "resources usage cpu processor ram disk memory space awake battery network display volume apps processes services running quit force terminate kill open" },
  { id: "devices", title: "Phone and other devices", icon: "phone", about: "Use Z7 Code from your phone or another computer, over your own private network.", find: "mobile iphone android tablet remote tailscale qr code pair link connect" },
] as const satisfies readonly { id: string; title: string; icon: IconName; about: string; find: string }[];
export type SettingsPage = (typeof SETTINGS_PAGES)[number]["id"];

/** Dialogs have an address too: the page each one opens over. */
const OVER: Record<string, SettingsPage> = {
  "working-folder": "folders",
  "copies-folder": "folders",
  copies: "folders",
  "skills-repo": "team",
  // An address from before.
  "team-rules": "team",
  // It stands beside each chat now.
  "code-map": "general",
  jira: "apps",
  slack: "apps",
  google: "apps",
};

/** Those that are a whole page have an address of their own. */
const OWN: Partial<Record<SettingsPage, string>> = { general: HREF.settings, limits: HREF.limits, agents: HREF.agents, artifacts: HREF.artifacts };
export const settingsHref = (page: SettingsPage): string => OWN[page] ?? `${HREF.settings}/${page}`;
const ROUTES: Partial<Record<Route["page"], SettingsPage>> = { limits: "limits", agents: "agents", rules: "agents", guardrails: "agents", artifacts: "artifacts", repos: "team" };
/** Which of them is open. Null = none, the app is somewhere else. */
export const settingsPageOf = (route: Route): SettingsPage | null => (route.page === "settings" ? readSettings(route.rest).page : (ROUTES[route.page] ?? null));

/** `dialog` = what is open over the page, `which` = the one it is about. */
export function readSettings([first, which]: readonly string[]): { page: SettingsPage; dialog: string | null; which: string | undefined } {
  if (first !== undefined && Object.hasOwn(OVER, first)) return { page: OVER[first]!, dialog: first, which };
  // They were one page before.
  if (first === "tools") return { page: "plugins", dialog: null, which: undefined };
  return { page: SETTINGS_PAGES.find((p) => p.id === first)?.id ?? "general", dialog: null, which: undefined };
}

/** Every word begins a word of the title, or of what is on the page. */
export function findSettings(query: string): readonly (typeof SETTINGS_PAGES)[number][] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return SETTINGS_PAGES.filter((p) => {
    const text = ` ${p.title} ${p.about} ${p.find}`.toLowerCase();
    return words.every((w) => text.includes(` ${w}`));
  });
}
