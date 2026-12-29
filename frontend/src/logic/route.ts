import type { ChatMode } from "../../../shared/protocol.ts";
import { notHere, readNotHere } from "../../../shared/notHere.ts";

/** What the page shows, kept in the address so it can be reloaded and opened in another tab. */
export type Route =
  | { page: "home" }
  | { page: "chat"; threadId: string }
  /** `projectId` = `notHere(…)` for a repo that is on GitHub and not on this computer. */
  | { page: "new"; projectId: string }
  | { page: "setup" }
  /** `rest` = what comes after the page's own address, for the page to use. */
  | { page: "inbox" | "automations" | "artifacts" | "databases" | "servers" | "repos" | "agents" | "rules" | "guardrails" | "limits" | "settings"; rest: string[] }
  | { page: "unknown" };

export const HREF = {
  home: "/",
  setup: "/setup",
  inbox: "/inbox",
  automations: "/automations",
  artifacts: "/artifacts",
  databases: "/databases",
  servers: "/servers",
  repos: "/repos",
  agents: "/skills/agents",
  rules: "/skills/rules",
  guardrails: "/skills/guardrails",
  limits: "/limits",
  settings: "/settings",
  /** A part of Settings. */
  computer: "/settings/computer",
} as const;

export function readRoute(path: string): Route {
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { page: "unknown" };
  }
  const [first, second, ...rest] = parts;
  if (first === undefined) return { page: "home" };
  switch (first) {
    case "setup":
      return second === undefined ? { page: "setup" } : { page: "unknown" };
    case "chat":
      return second !== undefined && rest.length === 0 ? { page: "chat", threadId: second } : { page: "unknown" };
    case "new": {
      const [owner, name, more] = rest;
      if (second === undefined || more !== undefined || (owner !== undefined && name === undefined)) return { page: "unknown" };
      return { page: "new", projectId: owner !== undefined && name !== undefined ? notHere({ host: second, owner, name }) : second };
    }
    // "reviews", "jira" and "automations/workflows" were pages of their own; links from then still work.
    case "automations":
      if (second === "workflows") return { page: "automations", rest: [] };
    // falls through
    case "reviews":
      return { page: "automations", rest: second === undefined ? [] : [watchedKey(second)] };
    case "jira":
      return { page: "automations", rest: second === undefined ? [] : [watchedKey(`ticket:${second}`)] };
    case "inbox":
    case "artifacts":
    case "databases":
    case "servers":
    case "repos":
    case "limits":
    case "settings":
      return { page: first, rest: parts.slice(1) };
    case "skills":
      // Plugins and skills stood here before they went to Settings.
      if (second === undefined || second === "library") return { page: "settings", rest: ["plugins"] };
      return second === "agents" || second === "rules" || second === "guardrails" ? { page: second, rest } : { page: "unknown" };
    default:
      return { page: "unknown" };
  }
}

export const chatHref = (threadId: string) => `/chat/${encodeURIComponent(threadId)}`;
export const messageHref = (threadId: string, itemId: string) => `${chatHref(threadId)}?msg=${encodeURIComponent(itemId)}`;
/** A ticket or pull request in Automations: "ticket:APP-133" or "pull:host/owner/name#9". Null = none is open. */
export const watchedHref = (key: string | null) => (key === null ? HREF.automations : `${HREF.automations}/${encodeURIComponent(watchedKey(key))}`);
/** The parts of the page. "rules" has no name in the address. */
export const AUTO_TABS = ["rules", "activity", "pulls", "tickets"] as const;
export type AutoTab = (typeof AUTO_TABS)[number];
export const autoTabHref = (tab: AutoTab) => (tab === "rules" ? HREF.automations : `${HREF.automations}/${tab}`);
/** Which part is open, and what in it. */
export function readAutoPlace(rest: readonly string[]): { tab: AutoTab; key: string | null } {
  const [at] = rest;
  if (at === undefined) return { tab: "rules", key: null };
  const tab = AUTO_TABS.find((t) => t === at);
  return tab ? { tab, key: null } : { tab: at.startsWith("ticket:") ? "tickets" : "pulls", key: at };
}
export const ticketHref = (number: string) => watchedHref(`ticket:${number}`);
/** Names on GitHub and numbers in Jira are the same in capitals and without. */
const watchedKey = (key: string) => (key.startsWith("ticket:") ? `ticket:${key.slice(7).trim().toUpperCase()}` : key.toLowerCase());
/** Beside the chat, kept in the address. */
export const SIDE_TABS = ["steps", "checklist", "agents", "plan", "decisions", "changes", "map", "preview", "pull", "workflows", "artifacts", "resources"] as const;
/** Those of a chat without a repo. */
export const PLAIN_TABS: readonly string[] = ["checklist", "agents", "resources", "plan", "decisions", "artifacts"];
export type SideTab = (typeof SIDE_TABS)[number];
/** What a way of working is about. */
const FIRST_TAB: Record<ChatMode, SideTab> = { auto: "changes", brainstorm: "decisions", plan: "plan", investigate: "agents", debug: "changes" };
/** `steps` = the chat works by itself. */
export const firstTab = (mode: ChatMode | null, steps = false): SideTab => (steps && mode === "auto" ? "steps" : FIRST_TAB[mode ?? "auto"]);
export const CODE_LISTS = ["files", "search", "changes"] as const;
export type CodeList = (typeof CODE_LISTS)[number];
export interface ChatView {
  /** The two big tabs. What is open in one stays in the address while the other is looked at. */
  page: "agent" | "code";
  /** The file in the editor, and a line to go to. */
  open: string | null;
  at: number | null;
  /** What stands left of the editor. */
  list: CodeList;
  /** Two versions of a file beside each other in place of the open files: which ones, see `readDiff`. */
  diff: string | null;
  /** Which terminal is open below, by its number. */
  term: number | null;
  /** Null = beside the chat is something as soon as there is something. */
  view: "chat" | "both" | "side" | null;
  /** Null = what fits the way of working. */
  tab: SideTab | null;
  /** The preview: the page from before, as on a phone, and which page of it. */
  before: boolean;
  phone: boolean;
  url: string | null;
  /** An older version of the plan. */
  plan: number | null;
  /** The open artifact, and an older version of it. */
  artifact: string | null;
  version: number | null;
  /** The agent that is open in Agents; null = the list. */
  agent: string | null;
  /** Which of its repos is looked at in Changes, Pull request and Code, by the chat there. Null = the chat's own, or the list. */
  part: string | null;
  /** What the tab Pull request shows, see `readPullPlace` in logic/pull.ts. Missing = the one of the chat. */
  pr?: string | null;
  /** The run of a workflow that is open. Missing = the list. */
  flow?: string | null;
  /** The message to go to, once. */
  msg?: string | null;
}
export function readChatView(search: string): ChatView {
  const q = new URLSearchParams(search);
  const view = q.get("view");
  const number = (key: string) => {
    const n = Number(q.get(key));
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  // Files stood beside the chat once; links from then open them in Code.
  const old = q.get("tab") === "files";
  const open = q.get("open") || null;
  const file = open === null && old ? q.get("file") || null : null;
  return { page: old || q.get("page") === "code" ? "code" : "agent", open: open ?? file, at: number(file === null ? "at" : "line"), list: CODE_LISTS.find((l) => l === q.get("list")) ?? "files", diff: q.get("diff") || null, term: number("term"), view: view === "chat" || view === "side" || view === "both" ? view : null, tab: SIDE_TABS.find((t) => t === q.get("tab")) ?? null, before: q.has("before"), phone: q.has("phone"), url: q.get("url")?.startsWith("/") ? q.get("url") : null, plan: number("plan"), artifact: q.get("artifact") || null, version: number("version"), agent: q.get("agent") || null, part: q.get("part") || null, ...(q.get("pr") ? { pr: q.get("pr") } : {}), ...(q.get("flow") ? { flow: q.get("flow") } : {}), ...(q.get("msg") ? { msg: q.get("msg") } : {}) };
}
export function chatViewHref(threadId: string, { page, open, at, list, diff, term, view, tab, before, phone, url, plan, artifact, version, agent, part, pr, flow, msg }: ChatView): string {
  const q = new URLSearchParams();
  if (page === "code") q.set("page", page);
  if (open !== null) q.set("open", open);
  if (open !== null && at !== null) q.set("at", String(at));
  if (list !== "files") q.set("list", list);
  if (diff !== null) q.set("diff", diff);
  if (term !== null) q.set("term", String(term));
  if (view !== null) q.set("view", view);
  if (tab !== null) q.set("tab", tab);
  if (before) q.set("before", "1");
  if (phone) q.set("phone", "1");
  if (url !== null) q.set("url", url);
  if (plan !== null) q.set("plan", String(plan));
  if (artifact !== null) q.set("artifact", artifact);
  if (artifact !== null && version !== null) q.set("version", String(version));
  if (agent !== null) q.set("agent", agent);
  if (part !== null) q.set("part", part);
  if (pr) q.set("pr", pr);
  if (flow) q.set("flow", flow);
  if (msg) q.set("msg", msg);
  return chatHref(threadId) + (q.size === 0 ? "" : `?${q}`);
}

/** Another repo is looked at: what was open belongs to the one before. An open terminal stays open, there with the shells of that repo. */
export const toPart = (part: string | null): Partial<ChatView> => ({ part, open: null, at: null, diff: null, pr: null, flow: null });

/**
 * Two versions of a file. `now` = the next commit and the file as it is; `staged` = the last commit and the next one;
 * `branch` = where the branch began and the file as it is; else a commit and the one before it.
 */
export interface DiffOf {
  of: "now" | "staged" | "branch" | { commit: string };
  path: string;
  /** Its name before, when it was moved. */
  from: string | null;
}
export const diffText = ({ of, path, from }: DiffOf): string => [typeof of === "string" ? of : of.commit, path, ...(from === null ? [] : [from])].join("|");
export function readDiff(text: string): DiffOf | null {
  const [of = "", path = "", from = null] = text.split("|");
  if (path === "") return null;
  if (of === "now" || of === "staged" || of === "branch") return { of, path, from };
  return /^[0-9a-f]{40,64}$/.test(of) ? { of: { commit: of }, path, from } : null;
}

/** `branch` = already picked there, `ticket` = already connected. */
export function newChatHref(projectId: string, branch?: string | null, ticket?: string | null): string {
  const away = readNotHere(projectId);
  const path = (away ? [away.host, away.owner, away.name] : [projectId]).map(encodeURIComponent).join("/");
  const query = Object.entries({ branch, ticket }).flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : [])).join("&");
  return `/new/${path}${query && `?${query}`}`;
}
