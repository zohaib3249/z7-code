import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findSession } from "./sessions/files.ts";
import { endBefore, lastMessages } from "./sessions/read.ts";

/** The part of a stored message we look at. */
export interface StoredMessage {
  type: string;
  uuid: string;
  /** Sent while Claude was answering; Claude Code can't resume at such a message. */
  isQueuedCommand?: unknown;
  message: unknown;
}

const INTERRUPTED = "[Request interrupted by user]";
const INTERRUPTED_IN_TOOL = "[Request interrupted by user for tool use]";
const TOOL_REFUSED = "The user doesn't want to proceed with this tool use.";

type Block = { type?: unknown; text?: unknown; is_error?: unknown; content?: unknown };

/**
 * A stopped answer leaves "[Request interrupted by user]" rows at the end of Claude's history. Resume at
 * the message before them, or Claude takes them for something you said. Undefined = resume at the end.
 * (T3 ClaudeAdapter.ts:1444-1505)
 */
export function resumePoint(messages: readonly StoredMessage[]): string | undefined {
  let end = messages.length;
  let toolInterrupted = false;
  for (; end > 0; end--) {
    const last = messages[end - 1]!;
    const blocks = blocksOf(last);
    if (last.type !== "user" || blocks.length === 0) break;
    if (blocks.every((b) => b.type === "text" && (b.text === INTERRUPTED || b.text === INTERRUPTED_IN_TOOL))) {
      toolInterrupted ||= blocks.some((b) => b.text === INTERRUPTED_IN_TOOL);
    } else if (!toolInterrupted || !blocks.every((b) => b.type === "tool_result" && b.is_error === true && typeof b.content === "string" && b.content.startsWith(TOOL_REFUSED))) {
      break;
    }
  }
  if (end === messages.length) return undefined;
  while (end > 0 && (messages[end - 1]!.isQueuedCommand === true || isHalfThought(messages[end - 1]!))) end--;
  return messages[end - 1]?.uuid;
}

/** Stopped while it was still thinking. Claude Code drops such a message when it opens the chat, so it can't go on there. */
export function isHalfThought(m: Pick<StoredMessage, "type" | "message">): boolean {
  const blocks = blocksOf(m);
  return m.type === "assistant" && blocks.every((b) => b.type === "thinking" || b.type === "redacted_thinking" || (b.type === "text" && typeof b.text === "string" && b.text.trim() === ""));
}

function blocksOf(m: Pick<StoredMessage, "message">): Block[] {
  const content = (m.message as { content?: unknown } | null)?.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as Block[]) : [];
}

/** Looks at the end of Claude's stored history, wherever the session began. If that fails, Claude resumes at the end and reports a missing history itself. */
export async function findResumePoint(sessionId: string, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  try {
    const file = await findSession(sessionId, env);
    return file === null ? undefined : resumePoint(await lastMessages(file));
  } catch (err) {
    console.error(`could not read claude's history ${sessionId}; resuming at its end`, err);
    return undefined;
  }
}

/**
 * A stop used to mark every helper that worked as stopped by the user, and Claude Code then never wakes it again, though all it did is
 * there. In this app the user or the main agent decides that, so the mark goes. Only while no Claude has the session open.
 */
export async function mayGoOn(sessionId: string, env?: NodeJS.ProcessEnv): Promise<void> {
  try {
    const file = await findSession(sessionId, env);
    if (file === null) return;
    const folder = join(file.path.replace(/\.jsonl$/, ""), "subagents");
    for (const name of await readdir(folder).catch(() => [])) {
      if (!name.endsWith(".meta.json")) continue;
      const path = join(folder, name);
      const { stoppedByUser, ...about } = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
      if (stoppedByUser !== true) continue;
      await writeFile(`${path}.z7`, JSON.stringify(about));
      await rename(`${path}.z7`, path);
    }
  } catch (err) {
    console.error(`could not look at the helpers of ${sessionId}; one that was stopped may not go on`, err);
  }
}

/** Where to go on so that Claude no longer has these messages of the user and what came of them. "start" = nothing is left before them; null = they are not at its end. */
export type Cut = { at: string } | "start" | null;

/**
 * Only the end of the history is looked at: a message that Claude answered after them stays, and so do they. Null too when the
 * history is gone, which Claude reports itself. When it can't be read, "start": then nothing of them can come back.
 */
export async function cutBefore(sessionId: string, turnIds: readonly string[], env?: NodeJS.ProcessEnv): Promise<Cut> {
  try {
    const file = await findSession(sessionId, env);
    return file === null ? null : await endBefore(file, new Set(turnIds));
  } catch (err) {
    console.error(`could not read claude's history ${sessionId}; it starts anew without what was taken out`, err);
    return "start";
  }
}
