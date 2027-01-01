import { clock } from "../../../../shared/clock.ts";
import type { SDKAssistantMessageError, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnFailure } from "../types.ts";

/** Claude Code's answer, on stderr and as a result, when the conversation to continue is gone. */
const CONVERSATION_NOT_FOUND = "No conversation found with session ID:";

export const START_FAILED_MESSAGE = "Claude couldn't start. Check that Claude Code works on this computer (run `claude` in a terminal), then send your message again.";
export const START_TIMEOUT_MESSAGE = "Claude took too long to start. Send your message again; if it keeps happening, restart this computer.";
export const HISTORY_GONE_MESSAGE =
  "Claude's earlier history for this chat is no longer on this computer. Send your message again: Claude will continue with a short summary of this chat.";
export const MONEY_LIMIT_MESSAGE = "Claude used far more than usual for this, so it was stopped. Try again.";
export const STOPPED_EARLY_MESSAGE = "Claude stopped before it finished answering. Send your message again to continue.";
export const FLAGGED_MESSAGE = "Claude’s safety check flagged this message, so it was not answered. Change it and send it again. If that happens more than once, start a new chat.";
export const HELPER_FLAGGED_MESSAGE = "Claude’s safety check flagged what a helper was doing, so that helper stopped. Nothing else was stopped.";
const SIGNED_OUT_MESSAGE = "The Claude account of this chat isn’t signed in any more. Open Settings, then Providers, and sign in to it again. Then send your message again.";
const UNREACHABLE_MESSAGE = "Claude couldn’t be reached for a few minutes, so it stopped. Check the internet connection, then send “go on”.";
const BUSY_MESSAGE = "Claude is busy right now. Wait a minute, then send your message again.";

/** What Claude Code says when nobody answered, after it tried again for minutes. */
const NOT_REACHED = /API Error:.*(\((E[A-Z_]{3,}|ConnectionRefused|FailedToOpenSocket)\)|Connection (error|refused|closed)|Unable to connect|Can't reach the API|fetch failed)/i;

export function isConversationNotFound(text: string): boolean {
  return text.includes(CONVERSATION_NOT_FOUND);
}

/** It doesn't have the message it was told to go on from. */
export const isPointNotFound = (text: string): boolean => text.includes("No message found with message.uuid");

/** The process failed before it was ready. `detail` = the error text plus what it wrote to stderr. */
export function startFailure(detail: string, timedOut: boolean): TurnFailure {
  if (isConversationNotFound(detail)) return { kind: "conversation_not_found", message: HISTORY_GONE_MESSAGE };
  return { kind: "startup", message: timedOut ? START_TIMEOUT_MESSAGE : START_FAILED_MESSAGE };
}

/** What the turn's messages said before the failed result. */
export interface FailureHints {
  /** Error on Claude's last message of the turn. */
  assistantError?: SDKAssistantMessageError;
  /** Seconds since 1970, from the last "limit reached" notice. */
  limitResetsAt?: number;
  /** The last try got no answer at all. */
  unreached?: boolean;
}

/** A failed result → what the user reads. Claude's own error text goes to the log only. */
export function resultFailure(msg: SDKResultMessage, hints: FailureHints): TurnFailure {
  const status = msg.subtype === "success" ? (msg.api_error_status ?? null) : null;
  if (msg.subtype !== "success" && msg.errors.some(isConversationNotFound)) return { kind: "conversation_not_found", message: HISTORY_GONE_MESSAGE };
  if (msg.stop_reason === "refusal") return { kind: "flagged", message: FLAGGED_MESSAGE };
  if (msg.subtype === "error_max_budget_usd") return { kind: "money_limit", message: MONEY_LIMIT_MESSAGE };
  if (hints.assistantError === "authentication_failed" || status === 401) return { kind: "auth", message: SIGNED_OUT_MESSAGE };
  if (hints.assistantError === "rate_limit" || status === 429) return usageLimit(hints.limitResetsAt);
  if (hints.assistantError === "overloaded" || status === 529) return { kind: "overloaded", message: BUSY_MESSAGE };
  if (msg.subtype === "success" && status === null && (hints.unreached || NOT_REACHED.test(msg.result))) return { kind: "unreachable", message: UNREACHABLE_MESSAGE };
  return { kind: "provider_error", message: STOPPED_EARLY_MESSAGE };
}

function usageLimit(resetsAt: number | undefined): TurnFailure {
  if (resetsAt === undefined) return { kind: "usage_limit", message: "Your Claude usage limit is reached, and Claude didn't say when it ends. Send a message when you can use Claude again." };
  const at = new Date(resetsAt * 1000);
  // Server and browser are the same computer, so this is the user's own clock.
  const when = `${at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} at ${clock(at)}`;
  return { kind: "usage_limit", message: `Your Claude usage limit is reached. It ends on ${when}.`, resetAt: at.toISOString() };
}
