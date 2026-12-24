import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { ModelChoice } from "../types.ts";

export type Effort = NonNullable<Options["effort"]>;

const ALL: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];
const NO_XHIGH: readonly Effort[] = ["low", "medium", "high", "max"];

export interface ClaudeModel {
  /** What Claude Code takes as the model: an alias (moves with its updates) or a full id. */
  id: string;
  label: string;
  efforts: readonly Effort[];
  /** How many tokens it can have in view. */
  context: number;
}

/** From `initializationResult().models` of the pinned Claude Code (2.1.321). */
export const CLAUDE_MODELS: readonly ClaudeModel[] = [
  { id: "opus", label: "Opus (latest)", efforts: ALL, context: 1_000_000 },
  { id: "sonnet", label: "Sonnet (latest)", efforts: ALL, context: 1_000_000 },
  { id: "haiku", label: "Haiku (latest)", efforts: ALL, context: 1_000_000 },
  { id: "fable", label: "Fable (latest)", efforts: ALL, context: 1_000_000 },
  { id: "claude-opus-5-5", label: "Opus 5.5", efforts: ALL, context: 1_000_000 },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", efforts: ALL, context: 1_000_000 },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", efforts: ALL, context: 1_000_000 },
  { id: "claude-fable-5-2", label: "Fable 5.2", efforts: ALL, context: 1_000_000 },
  { id: "claude-fable-5-1", label: "Fable 5.1", efforts: ALL, context: 1_000_000 },
  { id: "claude-fable-5", label: "Fable 5", efforts: ALL, context: 1_000_000 },
  { id: "claude-opus-5", label: "Opus 5", efforts: ALL, context: 1_000_000 },
  { id: "claude-sonnet-5", label: "Sonnet 5", efforts: ALL, context: 1_000_000 },
  { id: "claude-opus-4-8", label: "Opus 4.8", efforts: ALL, context: 1_000_000 },
  { id: "claude-opus-4-7", label: "Opus 4.7", efforts: ALL, context: 1_000_000 },
  { id: "claude-opus-4-6", label: "Opus 4.6", efforts: NO_XHIGH, context: 1_000_000 },
  { id: "claude-sonnet-4-6", label: "Sonnet 4.6", efforts: NO_XHIGH, context: 1_000_000 },
  { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5", efforts: [], context: 200_000 },
];

/** Model + effort as Claude Code options. An effort the model does not take is left out, not sent to fail. */
export function compileModel(choice: ModelChoice): { model: string; effort?: Effort } {
  const known = CLAUDE_MODELS.find((m) => m.id === choice.model);
  const effort = (known?.efforts ?? ALL).find((e) => e === choice.effort);
  return effort === undefined ? { model: choice.model } : { model: choice.model, effort };
}
