import type { CanUseTool, PermissionMode, PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import type { InteractionMode, RuntimeMode } from "../providers/types.ts";

export interface PermissionPolicy {
  permissionMode: PermissionMode;
  /** Claude only accepts `bypassPermissions` together with this flag. */
  allowDangerouslySkipPermissions: boolean;
}

/**
 * The chat's mode → Claude's permission mode. "plan" is ours alone (`readOnly`): Claude Code's own plan mode lets commands
 * through as it likes and writes its plan to ~/.claude/plans.
 */
export function permissionPolicy(runtimeMode: RuntimeMode, interactionMode: InteractionMode): PermissionPolicy {
  if (interactionMode === "plan") return { permissionMode: "default", allowDangerouslySkipPermissions: false };
  switch (runtimeMode) {
    case "full-access":
      return { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true };
    case "auto-accept-edits":
      return { permissionMode: "acceptEdits", allowDangerouslySkipPermissions: false };
    default: // "approval-required", and any value we don't know: ask, never widen
      return { permissionMode: "default", allowDangerouslySkipPermissions: false };
  }
}

export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

export interface DecisionInput {
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseID: string;
  decision: ApprovalDecision;
  suggestions?: Parameters<CanUseTool>[2]["suggestions"];
  /** What the user typed when declining. */
  feedback?: string;
}

/** The user's answer → what Claude is told (T3 ClaudeAdapter.ts:5158-5222). */
export function permissionResultFromDecision(i: DecisionInput): PermissionResult {
  if (i.decision === "accept") {
    return { behavior: "allow", updatedInput: i.toolInput, toolUseID: i.toolUseID, decisionClassification: "user_temporary" };
  }
  if (i.decision === "acceptForSession") {
    return {
      behavior: "allow",
      updatedInput: i.toolInput,
      toolUseID: i.toolUseID,
      decisionClassification: "user_permanent",
      updatedPermissions: sessionPermissionUpdates(i.toolName, i.suggestions),
    };
  }
  const feedback = i.feedback?.trim();
  return {
    behavior: "deny",
    message: feedback
      ? `The user declined this tool call and said:\n${feedback}`
      : i.decision === "cancel"
        ? "User cancelled tool execution."
        : "User declined tool execution.",
    toolUseID: i.toolUseID,
    decisionClassification: "user_reject",
    ...(i.decision === "cancel" ? { interrupt: true } : {}),
  };
}

/** "Allow for this chat" must never land in a settings file, whatever Claude suggested. */
function sessionPermissionUpdates(toolName: string, suggestions: readonly PermissionUpdate[] | undefined): PermissionUpdate[] {
  if (suggestions && suggestions.length > 0) return suggestions.map((s) => ({ ...s, destination: "session" }));
  return [{ type: "addRules", rules: [{ toolName }], behavior: "allow", destination: "session" }];
}
