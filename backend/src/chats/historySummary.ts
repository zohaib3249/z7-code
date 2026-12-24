import type { Item } from "./types.ts";

const MAX_MESSAGE = 1_500;
const MAX_TOTAL = 12_000;

/**
 * The chat so far as text for a Claude that has lost its own history: what was said, newest kept, long
 * messages cut. Null when Claude never answered (then there is nothing to continue).
 */
export function historySummary(items: readonly Item[]): string | null {
  const said = items.filter((i) => (i.type === "user_message" || i.type === "assistant_message") && i.text?.trim());
  if (!said.some((i) => i.type === "assistant_message")) return null;
  const lines: string[] = [];
  let size = 0;
  for (const item of said.reverse()) {
    const text = item.text!.trim();
    const line = `${item.type === "user_message" ? "User" : "You"}: ${text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)} […]` : text}`;
    if (size + line.length > MAX_TOTAL) break;
    size += line.length;
    lines.unshift(line);
  }
  return lines.join("\n\n");
}

/** The user's message with that summary in front. Only Claude sees this; the chat shows what the user typed. */
export function withHistory(summary: string, text: string): string {
  return `<earlier_conversation>
Your own record of this conversation is lost. These are its last messages, shortened. Use them as background and answer only the message after this block.

${summary}
</earlier_conversation>

${text}`;
}
