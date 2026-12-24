import { WITHOUT_REPO } from "./withoutRepo.ts";
import type { ChatMode } from "./work.ts";

/** What the user picks from, in this order. */
export const MODE_NAMES: Record<ChatMode, string> = { auto: "Auto", brainstorm: "Brainstorm", plan: "Detail", investigate: "Investigate", debug: "Debug" };
export const isMode = (v: unknown): v is ChatMode => typeof v === "string" && Object.hasOwn(MODE_NAMES, v);
/** No file changes in these. */
export const looksOnly = (mode: ChatMode | null): boolean => mode === "brainstorm" || mode === "plan" || mode === "investigate";
/** What was kept or sent, as it is called today: Code and UI became a part of Auto. */
export const modeNow = (v: unknown): ChatMode | null => (v === "code" || v === "ui" ? "auto" : isMode(v) ? v : null);

/** The agent a way of working starts with, until the user picks another one: always the team, which gives each step to the right one. */
export const AGENT_OF: Record<ChatMode, string> = { auto: "lead", brainstorm: "lead", plan: "lead", investigate: "lead", debug: "lead" };

/** What the agent is told. Auto and Debug begin once there is a repo: until then it answers, looks things up and offers to connect one. */
export const modeAtWork = ({ mode, projectId, partOf }: { mode: ChatMode | null; projectId: string; partOf: string | null }): ChatMode | null => (projectId === WITHOUT_REPO && partOf === null && !looksOnly(mode) ? null : mode);

/** The answer of a user who leaves a question to Claude. */
export const YOU_DECIDE = "You decide";
