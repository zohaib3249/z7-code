import type { Item } from "./types.ts";

const MAX_MESSAGE = 1_500;
const MAX_TOTAL = 12_000;
const MOST_FILES = 8;
const MOST_COMMANDS = 4;
const MAX_COMMAND = 100;

export interface SummaryWays {
  /** Who gave an answer, as it is named in the summary. Left out = "You". */
  who?: (item: Item) => string;
  /** A short account of what was done in each answer too: files changed, commands, plans, helpers and steps. */
  steps?: boolean;
}

/**
 * The chat so far as text for a program that does not have its own history of it: what was said, newest kept, long messages
 * cut. Null when nobody answered yet (then there is nothing to continue).
 */
export function historySummary(items: readonly Item[], ways: SummaryWays = {}): string | null {
  if (!items.some((i) => i.type === "assistant_message" && i.text?.trim())) return null;
  return summaryOf(items, ways);
}

/** The same for the turns a program missed while another one answered. Null = nothing happened in them. */
export function missedSummary(items: readonly Item[], ways: SummaryWays = {}): string | null {
  return summaryOf(items, { ...ways, steps: true });
}

function summaryOf(items: readonly Item[], { who = () => "You", steps = false }: SummaryWays): string | null {
  const lines: string[] = [];
  let done: Done = fresh(null);
  const flush = () => {
    const line = doneLine(done);
    if (line !== null) lines.push(line);
    done = fresh(null);
  };
  for (const item of items) {
    const text = item.text?.trim() ?? "";
    if (item.type === "user_message" || item.type === "assistant_message") {
      if (steps) flush();
      if (text === "") continue;
      lines.push(`${item.type === "user_message" ? "User" : who(item)}: ${text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)} […]` : text}`);
      continue;
    }
    if (!steps) continue;
    if (done.runId !== item.runId) {
      flush();
      done.runId = item.runId;
    }
    took(done, item, text);
  }
  if (steps) flush();
  if (lines.length === 0) return null;
  const kept: string[] = [];
  let size = 0;
  for (const line of lines.reverse()) {
    if (size + line.length > MAX_TOTAL) break;
    size += line.length;
    kept.unshift(line);
  }
  return kept.join("\n\n");
}

interface Done {
  runId: string | null;
  files: string[];
  commands: string[];
  more: number;
  plans: string[];
  helpers: string[];
  steps: string[];
}
const fresh = (runId: string | null): Done => ({ runId, files: [], commands: [], more: 0, plans: [], helpers: [], steps: [] });

function took(done: Done, item: Item, text: string): void {
  const payload = (item.payload ?? {}) as { auto?: unknown; task?: unknown; title?: unknown };
  if (item.type === "file_change" && text !== "") {
    if (!done.files.includes(text)) done.files.push(text);
  } else if (item.type === "command" && text !== "") {
    done.commands.push(text.length > MAX_COMMAND ? `${text.slice(0, MAX_COMMAND)}…` : text);
  } else if (item.type === "proposed_plan" && text !== "") done.plans.push(text);
  else if (item.type === "subagent" && item.parentItemId === null) {
    const task = typeof payload.task === "string" ? payload.task : text;
    if (task !== "") done.helpers.push(task.length > MAX_COMMAND ? `${task.slice(0, MAX_COMMAND)}…` : task);
  } else if (item.type === "notice" && payload.auto !== undefined && text !== "") done.steps.push(text);
  else if (item.type === "tool_call") done.more += 1;
}

/** One line for what an answer did, or null when it did nothing worth telling. */
function doneLine({ files, commands, more, plans, helpers, steps }: Done): string | null {
  const parts = [
    files.length === 0 ? "" : `changed ${list(files, MOST_FILES)}`,
    commands.length === 0 ? "" : `ran ${list(commands.slice(-MOST_COMMANDS).map((c) => `\`${c}\``), MOST_COMMANDS)}${commands.length > MOST_COMMANDS ? ` (the last ${MOST_COMMANDS} of ${commands.length} commands)` : ""}`,
    plans.length === 0 ? "" : `showed the plan “${plans.at(-1)}”`,
    helpers.length === 0 ? "" : `started ${helpers.length === 1 ? "a helper" : `${helpers.length} helpers`}: ${list(helpers.map((h) => `“${h}”`), 3)}`,
    steps.length === 0 ? "" : `steps: ${steps.slice(-3).join(" ")}`,
    more > 0 && files.length + commands.length === 0 ? `used ${more === 1 ? "a tool" : `${more} tools`}` : "",
  ].filter(Boolean);
  return parts.length === 0 ? null : `(Done: ${parts.join("; ")}.)`;
}

const list = (all: readonly string[], most: number) => (all.length <= most ? all.join(", ") : `${all.slice(0, most).join(", ")} and ${all.length - most} more`);

/** The user's message with that summary in front. Only the program sees this; the chat shows what the user typed. */
export function withHistory(summary: string, text: string): string {
  return `<earlier_conversation>
You don't have your own record of this conversation: it is lost, or another program answered until now. These are its last messages, shortened, with what was done. Use them as background and answer only the message after this block.

${summary}
</earlier_conversation>

${text}`;
}

/** The same, for a program that goes on in its own conversation after another one answered in between. */
export function withMissed(summary: string, text: string): string {
  return `<while_you_were_away>
Since your last answer in this conversation the user went on with another program in this chat. This is what was said and done there, shortened. It happened: build on it, check files again before you rely on what you read earlier, and answer only the message after this block.

${summary}
</while_you_were_away>

${text}`;
}
