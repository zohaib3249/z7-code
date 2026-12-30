import type { Item, ToolPayload } from "../../../shared/protocol.ts";
import type { IconName } from "../ui/icons.tsx";
import type { Step } from "./timeline.ts";
import { toolTitle, visible } from "./tools.ts";

// Which of the app's parts and of the user's MCP servers an agent asked: said by name at each step, so that it is seen
// at a glance whether the code map or a server was used, and whether that worked.

export interface Source {
  name: string;
  icon: IconName;
  /** Of the user: an MCP server or a plugin. */
  from?: "server" | "plugin";
}

const OURS: Record<string, Source> = {
  code_map: { name: "Code map", icon: "map" },
  memory: { name: "Memory", icon: "book" },
  chat_notes: { name: "Chat notes", icon: "comment" },
  connections: { name: "Connected repos", icon: "flows" },
  servers: { name: "Servers", icon: "server" },
  workflows: { name: "Workflows", icon: "flows" },
  look: { name: "Preview", icon: "eye" },
  use_page: { name: "Preview", icon: "eye" },
};
const SERVERS: Record<string, Source> = {
  Artifacts: { name: "Artifacts", icon: "artifact" },
  Notes: { name: "Notes", icon: "file" },
  jira: { name: "Jira", icon: "ticket" },
};

/** Null = one of the usual tools, or one that says all in its line. */
export function sourceOf(tool: string): Source | null {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  if (server === undefined || name === undefined) return null;
  if (server === "user") return OURS[name] ?? null;
  const plugin = /^plugin-(.+)$/.exec(server)?.[1];
  return SERVERS[server] ?? { name: visible(plugin ?? server), icon: "plug", from: plugin ? "plugin" : "server" };
}

const ICONS: Record<string, IconName> = { Read: "file", Edit: "code", Write: "code", NotebookEdit: "code", Bash: "terminal", Grep: "search", Glob: "search", WebFetch: "open", WebSearch: "open" };
export const stepIcon = ({ item }: Pick<Step, "item">): IconName => {
  if (item.type === "reasoning") return "brainstorm";
  const { tool } = item.payload as ToolPayload;
  return sourceOf(tool)?.icon ?? ICONS[tool] ?? "gear";
};

/** What a step did, for behind the name of its source: "Get issue: APP-1". */
export function stepTitle(tool: string, input: Record<string, unknown>, folder: string | null): string {
  if (sourceOf(tool)?.from === undefined) return toolTitle(tool, input, folder);
  const words = visible(tool.replace(/^mcp__.+?__/, "")).replace(/[-_]+/g, " ").trim();
  const what = Object.values(input).find((v) => typeof v === "string" && v.trim() !== "") as string | undefined;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${what === undefined ? "" : `: ${visible(what).replace(/\s+/g, " ").slice(0, 200)}`}`;
}

/** How often each was asked, and how often that did not work. The one asked first comes first. */
export function sourcesOf(steps: readonly Step[]): (Source & { times: number; failed: number })[] {
  const all = new Map<string, Source & { times: number; failed: number }>();
  for (const { item, asked } of steps) {
    const source = asked === "refused" || item.type !== "tool_call" ? null : sourceOf((item.payload as ToolPayload).tool);
    if (!source) continue;
    const one = all.get(source.name) ?? { ...source, times: 0, failed: 0 };
    all.set(source.name, { ...one, times: one.times + 1, failed: one.failed + (item.status === "failed" ? 1 : 0) });
  }
  return [...all.values()];
}

/** Said beside a step that is over: what the code map found, or why something did not work. */
export function outcomeOf({ status, payload }: Pick<Item, "status" | "payload">): { text: string; bad: boolean } | null {
  const { tool, input, output } = payload as ToolPayload;
  if (sourceOf(tool) === null || !output) return null;
  if (status === "failed") return { text: visible(output).trim().split("\n")[0]!.slice(0, 240), bad: true };
  if (tool !== "mcp__user__code_map" || !["find", "uses", "apis", "pages", "unused"].includes(String(input.do))) return null;
  const found = output.split("\n").slice(input.do === "uses" ? 1 : 0).filter((l) => /:\d+/.test(l)).length;
  return found === 0 ? null : { text: `${found} ${found === 1 ? "place" : "places"}`, bad: false };
}

/** "Read files 12 times, code map 4 times (1 did not work)": all an agent used. */
export function usedWords(steps: readonly Step[]): string {
  const count = (...tools: string[]) => steps.filter((s) => s.asked !== "refused" && tools.includes((s.item.payload as Partial<ToolPayload> | null)?.tool ?? "")).length;
  const times = (n: number) => (n === 1 ? "once" : `${n} times`);
  const usual = [["Read files", count("Read")], ["Searched files", count("Grep", "Glob")], ["Ran commands", count("Bash")], ["Changed files", count("Edit", "Write", "NotebookEdit")], ["Looked on the web", count("WebFetch", "WebSearch")]] as const;
  return [...sourcesOf(steps).map((s) => `${s.name} ${times(s.times)}${s.failed === 0 ? "" : ` (${s.failed} did not work)`}`), ...usual.filter(([, n]) => n > 0).map(([what, n]) => `${what} ${times(n)}`)].join(", ");
}

/** What a server answers is often JSON on one line. */
export function readable(output: string): string {
  if (!/^\s*[[{]/.test(output)) return output;
  try {
    return JSON.stringify(JSON.parse(output), null, 2);
  } catch {
    return output;
  }
}
