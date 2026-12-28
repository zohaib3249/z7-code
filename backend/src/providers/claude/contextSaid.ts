import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import type { ContextPart, ContextSaid } from "../../../../shared/context.ts";
import { partsOf } from "../../chats/instructionParts.ts";

type Said = SDKControlGetContextUsageResponse;
type Row = Said["categories"][number];

/** Rows by what they are, in words of the app. */
const NAMES: Partial<Record<NonNullable<Row["id"]>, string>> = {
  system_prompt: "Rules and instructions",
  system_tools: "Claude Code’s own tools",
  mcp_tools: "Connected tools",
  mcp_instructions: "Connected tools",
  custom_agents: "Agents",
  memory_files: "CLAUDE.md files",
  skills: "Skills",
};

/** What Claude Code says about its context. `instructions` = what the app wrote about this chat; the rest of the prompt is the same in all. */
export function contextSaid(said: Said, instructions: string): ContextSaid {
  const parts = new Map<string, number>();
  const add = (name: string, tokens: number) => tokens > 0 && parts.set(name, (parts.get(name) ?? 0) + tokens);
  for (const row of said.categories) {
    if (row.kind !== "used" || row.isDeferred) continue;
    if (row.id === "system_prompt") {
      let left = row.tokens;
      for (const p of partsOf(instructions)) {
        const tokens = Math.min(left, p.tokens);
        add(p.name, tokens);
        left -= tokens;
      }
      add(NAMES.system_prompt!, left);
    } else if (row.id === "messages") for (const p of talk(row.tokens, said.messageBreakdown)) add(p.name, p.tokens);
    else add((row.id && NAMES[row.id]) || row.name, row.tokens);
  }
  return {
    used: said.totalTokens,
    size: said.rawMaxTokens || said.maxTokens || null,
    shortensAt: said.isAutoCompactEnabled ? (said.autoCompactThreshold ?? null) : null,
    parts: [...parts].map(([name, tokens]) => ({ name, tokens })),
    whole: true,
  };
}

/** The talk, by who wrote it. The shares are Claude Code's estimate, so they are fitted to the row's total. */
function talk(total: number, by: Said["messageBreakdown"]): ContextPart[] {
  const rows: ContextPart[] = by
    ? [
        { name: "Your messages", tokens: by.userMessageTokens },
        { name: "Answers", tokens: by.assistantMessageTokens },
        { name: "Steps and what they showed", tokens: by.toolCallTokens + by.toolResultTokens },
        { name: "Files and notes added", tokens: by.attachmentTokens },
      ].filter((p) => p.tokens > 0)
    : [];
  const sum = rows.reduce((n, p) => n + p.tokens, 0);
  if (sum === 0) return [{ name: "The chat", tokens: total }];
  if (sum > total) return rows.map((p) => ({ ...p, tokens: Math.round((p.tokens * total) / sum) }));
  return total - sum > 0 ? [...rows, { name: "The rest of the chat", tokens: total - sum }] : rows;
}
