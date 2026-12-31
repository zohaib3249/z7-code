import type { MethodName } from "../../../shared/protocol.ts";
import { CODE } from "./code.ts";
import { type Do, fact, type Look, str, wrong } from "./kinds.ts";
import { LOOKS } from "./looks.ts";
import { REST } from "./rest.ts";
import { SERVER_STEPS } from "./servers.ts";

/** Pages Claude can put a link to into the chat. */
const PAGES: Record<string, readonly [string, string]> = {
  inbox: ["/inbox", "Inbox"],
  automations: ["/settings/automations", "Settings, Automations"],
  repos: ["/repos", "Repos"],
  agents: ["/skills/agents", "Agents"],
  rules: ["/skills/rules", "Rules"],
  guardrails: ["/skills/guardrails", "Guardrails"],
  artifacts: ["/artifacts", "Artifacts"],
  databases: ["/databases", "Databases"],
  servers: ["/servers", "Servers"],
  limits: ["/limits", "Limits"],
  settings: ["/settings", "Settings"],
  providers: ["/settings/providers", "Settings, Providers"],
  github: ["/settings/github", "Settings, GitHub"],
  plugins: ["/settings/plugins", "Settings, Plugins"],
  shortcuts: ["/settings/shortcuts", "Settings, Shortcuts"],
  extensions: ["/settings/extensions", "Settings, Extensions"],
  skills: ["/settings/skills", "Settings, Skills"],
  memory: ["/settings/memory", "Settings, Memory"],
  code_map: ["/settings/general", "Settings, General"],
  mcp_servers: ["/settings/mcp", "Settings, MCP servers"],
  apps: ["/settings/apps", "Settings, Apps"],
  folders: ["/settings/folders", "Settings, Folders and copies"],
  appearance: ["/settings/appearance", "Settings, Appearance"],
  database_connections: ["/databases", "Databases"],
  skills_repo: ["/settings/team", "Settings, Skills repo"],
  this_computer: ["/settings/computer", "Settings, This computer"],
  devices: ["/settings/devices", "Settings, Phone and other devices"],
};
const TABS = { changes: "Changes", pull_request: "Pull request", preview: "Preview", plan: "Plan", agents_here: "Agents" } as const;
const TAB_OF: Record<string, string> = { pull_request: "pull", agents_here: "agents" };

const showPage: Do = {
  kind: "now",
  name: "show_page",
  group: "Pages",
  methods: [],
  about: "Put a link to a page of the app into the chat",
  takes: { page: `One of: ${[...Object.keys(PAGES), ...Object.keys(TABS)].join(", ")}` },
  prepare: async (given, ctx) => {
    const page = str(given, "page");
    const tab = Object.hasOwn(TABS, page) ? TABS[page as keyof typeof TABS] : null;
    const at = tab ? ([`/chat/${encodeURIComponent(ctx.threadId)}?tab=${TAB_OF[page] ?? page}`, tab] as const) : Object.hasOwn(PAGES, page) ? PAGES[page]! : null;
    if (!at) throw wrong(`There is no page "${page}". \`page\` is ${showPage.takes.page!.replace("One of", "one of")}`);
    return { words: `Open ${at[1]}`, yes: "Open", facts: [fact("Page", at[1])], with: { href: at[0], name: at[1] } };
  },
  run: async (step) => ({ said: step.with.name as string, href: step.with.href as string }),
};

/** All that can be asked for in a chat. What the app can do and is not here stands in `coverage.ts`. */
export const LIST: readonly (Look | Do)[] = [...LOOKS, ...CODE, ...REST, ...SERVER_STEPS, showPage];

/** Asked while a card is made. They look and change nothing of the user's. */
export const READS: ReadonlySet<MethodName> = new Set<MethodName>([...LOOKS.map((l) => l.method), "pull.from", "reviews.about", "ticket.of", "jira.attachable", "thread.leftover", "tools.read", "plugins.look", "extensions.look", "servers.list", "cluster.list", "docker.agents"]);

/** Told to Claude, so it can tell the user. */
export const BY_HAND = `Only the user does these, by hand; say where:
- Answer cards and questions, allow a command: on the card itself or in the Inbox.
- Change guardrails: the page Guardrails. Take back what was allowed in a chat: below its message field.
- Accounts and sign-ins, keys and passwords: Settings, under Providers, GitHub, Apps or MCP servers.
- Pair or remove a phone or computer: Settings, Phone and other devices.
- Databases and what agents may read there: the page Databases.
- Servers and clusters, their passwords, and letting agents do everything there: the page Servers.
- Let everything go on after a stop: the page Limits.
- Another way of working, another model or account for a chat: below its message field.
- Folders, models, own Claude Code settings: the page Settings. Raising a limit or taking it away: the page Limits.
- Start a preview: the tab Preview beside the chat. Agents and rules: their pages. Something to remember, also for every repo: the tool memory.
Reminders and looking again later: the tool later.`;
