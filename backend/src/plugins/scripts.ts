import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { AppError } from "../lib/errors.ts";
import type { SessionAgent, SessionSkills } from "../providers/types.ts";
import { ownServer, OwnToolError } from "../tools/ownServer.ts";
import type { Plugins, Where } from "./plugins.ts";
import type { Script, SessionPlugin } from "./types.ts";

// The scripts of plugins as tools for agents: `mcp__plugin-<id>__<script>`. No tool of the user can have such a name.

const SERVER = "plugin-";
export const serverOf = (id: string) => `${SERVER}${id}`;
const toolOf = (p: SessionPlugin, s: Script) => `${serverOf(p.id)}__${s.name}`;

/** The script behind a tool, from what the app gave this chat, not from the name alone. Null = it is none. */
export function scriptOf(plugins: SessionSkills["plugins"], tool: string): Script | null {
  if (!tool.startsWith(`mcp__${SERVER}`)) return null;
  for (const p of plugins ?? []) for (const s of p.scripts) if (`mcp__${toolOf(p, s)}` === tool) return s;
  return null;
}

/** Those that fit what an agent may do: reading ones for who reads, others for who may change files and run commands. */
export const scriptsFor = (plugins: readonly SessionPlugin[], uses: SessionAgent["uses"]): string[] =>
  plugins.flatMap((p) => p.scripts.filter((s) => (s.changes ? uses.includes("change") && uses.includes("commands") : uses.includes("read"))).map((s) => toolOf(p, s)));
export const changingOf = (plugins: readonly SessionPlugin[]): string[] => plugins.flatMap((p) => p.scripts.filter((s) => s.changes).map((s) => toolOf(p, s)));

/** What an agent is told: the names only, Claude looks up the rest when it needs one. */
export const scriptLines = (plugins: readonly SessionPlugin[], uses: SessionAgent["uses"]): string[] => {
  const mine = new Set(scriptsFor(plugins, uses));
  return plugins.flatMap((p) => {
    const some = p.scripts.filter((s) => mine.has(toolOf(p, s)));
    return some.length === 0 ? [] : [`mcp__${serverOf(p.id)}__…, scripts of the plugin ${p.title}: ${some.map((s) => s.name).join(", ")}`];
  });
};

const TYPES = { text: "string", number: "number", yesno: "boolean", pick: "string" } as const;

export function scriptServer(plugins: Plugins, p: SessionPlugin, where: Where, threadId: string): McpServerConfig {
  return ownServer(
    serverOf(p.id),
    p.scripts.map((s) => ({
      name: s.name,
      about: `${s.about} (From the plugin ${p.title}. It ${s.changes ? "can change files in the chat's folder" : "only reads"} and ends after ${s.seconds} seconds.)`,
      takes: {},
      shape: { type: "object", properties: Object.fromEntries(s.fields.map((f) => [f.name, { type: TYPES[f.type], description: f.about, ...(f.type === "pick" ? { enum: f.options } : {}) }])), required: s.fields.filter((f) => !f.optional).map((f) => f.name) },
      changes: s.changes,
      run: async (given: Record<string, unknown>, _: string | undefined, signal: AbortSignal | undefined) => {
        try {
          const { ok, text } = await plugins.script(p.id, s.name, given, where, threadId, signal);
          if (!ok) throw new OwnToolError(text);
          return text;
        } catch (err) {
          throw err instanceof AppError ? new OwnToolError(err.message) : err;
        }
      },
    })),
  );
}
