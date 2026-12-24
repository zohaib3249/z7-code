import { atText } from "../../../shared/limits.ts";
import type { AutoRound, AutoStep, AutoStop } from "../../../shared/auto.ts";
import { STAGE_NAMES } from "../../../shared/auto.ts";

export const STOP_CHOICES: readonly { value: AutoStop; label: string }[] = [
  { value: "needed", label: "Only when needed" },
  { value: "plan", label: "After the plan" },
  { value: "pull", label: "Before the pull request" },
];

/** "40 s", "2 min", "1 h 5 min" */
export function tookText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 > 0 ? ` ${min % 60} min` : ""}`;
}

/** At the right end of a step. */
export function stepTime({ state, ms }: AutoStep, round: Pick<AutoRound, "state" | "waitsUntil">): string {
  if (state === "asks") return "Needs you";
  if (state === "now") return round.state === "paused" ? "Paused" : round.waitsUntil ? "Waits" : "Now";
  return state === "done" && ms > 0 ? tookText(ms) : "";
}

export function roundTitle({ state, why, waitsUntil }: AutoRound): { title: string; about: string | null } {
  if (state === "running") return waitsUntil ? { title: "Waits", about: `A limit is reached. It is over ${atText(waitsUntil, Date.now())}.` } : { title: "Running by itself", about: why };
  if (state === "asking") return { title: "Needs you", about: why };
  if (state === "paused") return { title: "Paused", about: why };
  return { title: state === "done" ? "Finished by itself" : "Stopped", about: why };
}

/** One line for small screens: "Test and fix, step 3 of 6". */
export function nowText(round: AutoRound): string {
  const at = round.steps.findIndex((s) => s.state === "now" || s.state === "asks");
  if (at < 0) return roundTitle(round).title;
  const place = `${STAGE_NAMES[round.steps[at]!.stage]}, step ${at + 1} of ${round.steps.length}`;
  return round.state === "running" ? place : `${roundTitle(round).title}: ${place}`;
}

export const isLive = (round: AutoRound | null | undefined): round is AutoRound => round != null && round.state !== "done" && round.state !== "stopped";

/** "csv.ts", "csv.ts and 2 more" */
export function filesText(files: readonly string[]): string {
  const name = files[0]?.split("/").at(-1) ?? "";
  return files.length > 1 ? `${name} and ${files.length - 1} more` : name;
}
