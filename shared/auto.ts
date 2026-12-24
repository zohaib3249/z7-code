// Work that goes on by itself from one message to a finished pull request. Types and names for both sides.

import type { HelperLine } from "./helpers.ts";

export const STAGES = ["plan", "code", "test", "review", "pull", "checks"] as const;
export type AutoStage = (typeof STAGES)[number];
export const STAGE_NAMES: Record<AutoStage, string> = { plan: "Plan", code: "Code", test: "Test and fix", review: "Review", pull: "Pull request", checks: "Watch checks" };

/** When it waits for the user although nothing is open: only when needed, for the plan, or before the pull request. */
export const STOPS = ["needed", "plan", "pull"] as const;
export type AutoStop = (typeof STOPS)[number];

export interface AutoStep {
  stage: AutoStage;
  state: "next" | "now" | "asks" | "done" | "failed" | "skipped";
  /** A few words on what came out. */
  words: string | null;
  /** The test command that was run. */
  command: string | null;
  /** Worked on so far, without the time from `since` until now. */
  ms: number;
  since: string | null;
}
/** An agent the team lead started in this round. */
export interface AutoHelper extends HelperLine {
  stage: AutoStage;
}
export interface AutoRound {
  id: string;
  state: "running" | "asking" | "paused" | "done" | "stopped";
  /** Why it is held, or how it ended. */
  why: string | null;
  /** Claude can't be used until then; it goes on by itself. */
  waitsUntil: string | null;
  steps: AutoStep[];
  helpers: AutoHelper[];
  pull: number | null;
  /** `pull` = it wants to open the pull request, `held` = it can't go on by itself. */
  ask: { decisionId: string; what: "pull" | "held"; title: string; text: string; yes: string; no: string; pull: { title: string; text: string } | null } | null;
  /** The plan is written and waits for the user to start it. */
  planReady: boolean;
}
export interface AutoView {
  stop: AutoStop;
  /** Work goes on by itself here. False = another way of working, or an automation started the chat. */
  can: boolean;
  round: AutoRound | null;
}

export interface AutoMethods {
  "auto.get": { params: { threadId: string }; result: AutoView };
  "auto.stopFor": { params: { threadId: string; stop: AutoStop }; result: Record<string, never> };
  "auto.pause": { params: { threadId: string }; result: Record<string, never> };
  /** Twice is once. */
  "auto.goOn": { params: { threadId: string }; result: Record<string, never> };
}

/** Under `auto` in the payload of a `notice` item of the chat: a line about what happened. `end` = the last one of a round. */
export interface AutoLine {
  who: "Planner" | "Coder" | "Tester" | "Reviewer" | "Watcher" | "Team";
  stage: AutoStage;
  bad: boolean;
  end?: { pull: number | null; changed: boolean };
}
