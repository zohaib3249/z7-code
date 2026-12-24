/** One line of a session file, as far as we look at it. Every version of Claude Code writes a little differently, so all of it may be missing. */
export interface SessionRow {
  type?: string;
  subtype?: string;
  uuid?: string;
  parentUuid?: string | null;
  /** After a compaction: what really came before. */
  logicalParentUuid?: string | null;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
  entrypoint?: string;
  origin?: { kind?: string } | null;
  turnPosition?: { promptIndex?: number };
  message?: { id?: string; role?: string; model?: string; content?: unknown; stop_reason?: string | null };
  attachment?: { type?: string; prompt?: unknown; commandMode?: string; origin?: { kind?: string } | null };
  toolUseResult?: unknown;
  customTitle?: unknown;
  aiTitle?: unknown;
  lastPrompt?: unknown;
  summary?: unknown;
}

export interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  source?: { type?: string; media_type?: string; data?: string };
}

export function blocksOf(content: unknown): Block[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.filter((b): b is Block => typeof b === "object" && b !== null) : [];
}

const STOPPED = /^\[Request interrupted by user(?: for tool use)?\]$/;
/** What Claude Code itself puts between the user's messages. */
const NOT_SAID = /^\s*<(local-command-stdout|local-command-stderr|local-command-caveat|bash-stdout|bash-stderr|task-notification|system-reminder|user-prompt-submit-hook|command-message)>/;
const NOTES = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const part = (text: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim() ?? "";

/** The user's words in a text of theirs: a command as it was typed, without what was put around it. */
function said(text: string): string {
  if (/^\s*<command-(name|message)>/.test(text)) return `${part(text, "command-name")} ${part(text, "command-args")}`.trim();
  if (/^\s*<bash-input>/.test(text)) return `! ${part(text, "bash-input")}`;
  if (NOT_SAID.test(text)) return "";
  return text.replace(NOTES, "").trim();
}

export const isStop = (row: SessionRow): boolean => {
  const blocks = row.type === "user" ? blocksOf(row.message?.content) : [];
  return blocks.length > 0 && blocks.every((b) => b.type === "text" && STOPPED.test(b.text ?? ""));
};

/** What the user wrote, when this row is a message of theirs. Null = it is something else. */
export function promptOf(row: SessionRow): string | null {
  if (row.type !== "user" || row.isMeta === true || row.isSidechain === true || row.isCompactSummary === true) return null;
  if (row.origin?.kind !== undefined && row.origin.kind !== "human") return null;
  const blocks = blocksOf(row.message?.content);
  if (blocks.some((b) => b.type === "tool_result") || isStop(row)) return null;
  const text = blocks.map((b) => (b.type === "text" ? said(b.text ?? "") : "")).filter(Boolean).join("\n\n");
  return text !== "" ? text : blocks.some((b) => b.type === "image") ? "" : null;
}

/** A message the user sent while Claude was answering. */
export function queuedPrompt(row: SessionRow): string | null {
  const a = row.type === "attachment" ? row.attachment : undefined;
  if (a?.type !== "queued_command" || (a.commandMode !== undefined && a.commandMode !== "prompt") || (a.origin?.kind !== undefined && a.origin.kind !== "human")) return null;
  return blocksOf(a.prompt).map((b) => (b.type === "text" ? said(b.text ?? "") : "")).filter(Boolean).join("\n\n") || null;
}

export interface Picture {
  mediaType: string;
  data: string;
}
export const picturesOf = (content: unknown): Picture[] => blocksOf(content).flatMap((b) => (b.type === "image" && b.source?.type === "base64" && b.source.media_type && b.source.data ? [{ mediaType: b.source.media_type, data: b.source.data }] : []));
