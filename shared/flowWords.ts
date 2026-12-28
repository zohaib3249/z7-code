import type { FlowState } from "./workflows.ts";

const WORDS: Record<FlowState, string> = { waiting: "Waiting", running: "Running", passed: "Passed", partly: "Passed, a part can’t run here", failed: "Failed", stopped: "Stopped", skipped: "Skipped", not_here: "Can’t run here" };
export const flowWords = (state: FlowState): string => WORDS[state];

export const EVENT_WORDS: Record<string, string> = { push: "A push", pull_request: "A pull request", pull_request_target: "A pull request", workflow_dispatch: "Started by hand", schedule: "Its schedule", release: "A new release", merge_group: "A merge", repository_dispatch: "Another service" };
export const eventWords = (event: string): string => EVENT_WORDS[event] ?? event;

export const isOver = (state: FlowState): boolean => state !== "waiting" && state !== "running";
