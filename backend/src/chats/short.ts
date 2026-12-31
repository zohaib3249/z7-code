import { readResult } from "../../../shared/checkResult.ts";
import type { ChatEvent, Item, ToolPayload } from "./types.ts";

/** This much of a long answer goes along when a chat is opened. */
const START = 300;
/** Below this there is nothing to win. */
const LONG = 1_000;
/** Of others the page may look in what they said. */
const CUT = new Set(["Bash", "Read", "Grep", "Glob", "WebFetch", "mcp__user__chat_notes"]);

/** What was written into a file. */
function shortInput(input: ToolPayload["input"]): ToolPayload["input"] {
  if (!Object.values(input).some((v) => typeof v === "string" && v.length > LONG)) return input;
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, START) : v]));
}

/**
 * What a tool got and gave back is most of a long chat (12 of 14 MB in one with many agents) and is only seen when its step
 * is opened. So the page gets the beginning, marked with `more`, and asks for the rest then (`thread.step`).
 */
export function shortStep(item: Item): Item {
  if (item.status === "running" || (item.type !== "tool_call" && item.type !== "command" && item.type !== "file_change")) return item;
  const p = item.payload as ToolPayload;
  const text = item.type === "command" && item.text === p.input.command ? null : item.text;
  const input = item.type === "file_change" ? shortInput(p.input) : p.input;
  const long = CUT.has(p.tool) && typeof p.output === "string" && p.output.length > LONG;
  if (!long && input === p.input) return text === item.text ? item : { ...item, text };
  return { ...item, text, payload: { ...p, input, more: true, ...(long ? { output: p.output!.slice(0, START), ...(item.type === "command" ? { said: readResult(p.output!) } : {}) } : {}) } satisfies ToolPayload };
}

export const shortEvent = (e: ChatEvent): ChatEvent => (e.type === "item.upserted" ? { ...e, payload: shortStep(e.payload) } : e);
