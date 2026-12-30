import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { permissionResultFromDecision } from "../../tools/permissions.ts";
import type { ProviderEvent, ToolCall } from "../types.ts";

// These texts are read by Claude, not by the user.
const NOBODY_THERE = "Nobody can answer this request any more, so it was refused.";

type ApprovalEvent = Extract<ProviderEvent, { type: "approval.requested" | "approval.closed" }>;

/** Claude's open questions "may I do this?" of one process. Each waits until the user answers or Claude takes it back. */
export class Approvals {
  private readonly open = new Map<string, { toolName: string; input: Record<string, unknown>; settle: (result: PermissionResult) => void }>();
  private ending = false;
  private readonly tell: (event: ApprovalEvent) => void;
  private readonly inTurn: () => boolean;
  private readonly whereOf: (callId: string) => Pick<ToolCall, "cwd" | "helper" | "above">;

  /** `whereOf` = in which folder and by which helper a call is made. */
  constructor(tell: (event: ApprovalEvent) => void, inTurn: () => boolean, whereOf: (callId: string) => Pick<ToolCall, "cwd" | "helper" | "above">) {
    this.tell = tell;
    this.whereOf = whereOf;
    this.inTurn = inTurn;
  }

  /** Claude calls this for anything its permission mode does not already allow. */
  readonly canUseTool: CanUseTool = async (toolName, input, { toolUseID, signal, blockedPath }) => {
    const deny = (message: string): PermissionResult => ({ behavior: "deny", message, toolUseID });
    if (this.ending) return new Promise(() => {});
    if (signal.aborted || !this.inTurn() || this.open.has(toolUseID)) return deny(NOBODY_THERE);
    return new Promise<PermissionResult>((resolve) => {
      const withdraw = () => {
        if (!this.open.delete(toolUseID)) return;
        resolve(deny(NOBODY_THERE));
        this.tell({ type: "approval.closed", requestId: toolUseID });
      };
      signal.addEventListener("abort", withdraw, { once: true });
      const settle = (result: PermissionResult) => {
        signal.removeEventListener("abort", withdraw);
        this.open.delete(toolUseID);
        resolve(result);
      };
      this.open.set(toolUseID, { toolName, input, settle });
      this.tell({ type: "approval.requested", requestId: toolUseID, tool: toolName, input, blockedPath: blockedPath ?? null, ...this.whereOf(toolUseID) });
    });
  };

  /** False when the request is not open any more. */
  answer(requestId: string, allow: boolean, text?: string, input?: Record<string, unknown>): boolean {
    const asked = this.open.get(requestId);
    if (!asked) return false;
    asked.settle(permissionResultFromDecision({ toolName: asked.toolName, toolInput: input ?? asked.input, toolUseID: requestId, decision: allow ? "accept" : "decline", ...(text === undefined ? {} : { feedback: text }) }));
    return true;
  }

  /** Say no to everything that is open: the user pressed Stop, or the process is ending. */
  closeAll(): void {
    for (const [requestId, { settle }] of [...this.open]) {
      settle({ behavior: "deny", message: NOBODY_THERE, toolUseID: requestId, interrupt: true });
      this.tell({ type: "approval.closed", requestId });
    }
  }

  /** The process is about to end: the user sees no question any more, and who asked gets no answer. With a "no" it would go on. */
  leave(): void {
    this.ending = true;
    const asked = [...this.open.keys()];
    this.open.clear();
    for (const requestId of asked) this.tell({ type: "approval.closed", requestId });
  }
}
