import type { FlowJob, FlowLine, FlowPlace, FlowRun, FlowRunRow, FlowState, FlowStep, Workflow } from "../../../shared/workflows.ts";
import { eventWords, isOver } from "../../../shared/flowWords.ts";
import type { PillTone } from "../ui/bits.tsx";
import type { IconName } from "../ui/icons.tsx";
import { tookText } from "./pull.ts";

/** The same signs as the checks of a pull request. */
export const FLOW: Record<FlowState, { icon: IconName; look: string; tone: PillTone }> = {
  waiting: { icon: "clock", look: "text-quiet", tone: "quiet" },
  running: { icon: "refresh", look: "text-accent", tone: "busy" },
  passed: { icon: "check", look: "text-good", tone: "good" },
  partly: { icon: "check", look: "text-ask", tone: "ask" },
  failed: { icon: "close", look: "text-bad", tone: "bad" },
  stopped: { icon: "stop", look: "text-quiet", tone: "quiet" },
  skipped: { icon: "more", look: "text-quiet", tone: "quiet" },
  not_here: { icon: "more", look: "text-quiet", tone: "quiet" },
};

/** How long it took, or runs already. */
export function lasted({ startedAt, endedAt }: { startedAt: string | null; endedAt: string | null }, now: number): string {
  if (startedAt === null) return "";
  const ms = (endedAt === null ? now : Date.parse(endedAt)) - Date.parse(startedAt);
  return ms < 500 ? "" : tookText(ms);
}

const BY: Record<FlowRunRow["by"], string> = { you: "you", auto: "itself after a commit", agent: "an agent" };
export const byText = ({ by }: Pick<FlowRunRow, "by">): string => `Started by ${BY[by]}`;

/** What starts it, in a row: "A push, a pull request". */
export function startsText(w: Workflow): string {
  if (w.events.length === 0) return "Only used by other workflows";
  const all = [...new Set(w.events.map(eventWords))];
  return all.map((e, i) => (i === 0 ? e : e.charAt(0).toLowerCase() + e.slice(1))).join(", ");
}
export const mayRun = (w: Workflow): boolean => w.problem === null && w.events.length > 0;
/** It wants to know something before it starts. */
export const asksFirst = (w: Workflow): boolean => w.events[0] === "workflow_dispatch" && w.inputs.length > 0;
export const unsavedText = ({ unsaved }: Pick<FlowPlace, "unsaved">): string => (unsaved === 0 ? "" : `, with ${unsaved} ${unsaved === 1 ? "file" : "files"} not committed yet`);
/** One that asks for something first can't start by itself. */
export const mayFollow = (w: Workflow): boolean => mayRun(w) && !(w.events[0] === "workflow_dispatch" && w.inputs.some((i) => i.needed && i.usual === ""));
/** Those that check code: picked when nothing was picked yet. A release is never. */
export const usual = (all: readonly Workflow[]): string[] => all.filter((w) => mayRun(w) && w.jobs.some((j) => j.notHere === null) && (w.events.includes("push") || w.events.includes("pull_request"))).map((w) => w.file);
/** Only Docker is missing for all of it to run. */
export const needsDocker = (w: Workflow): boolean => w.jobs.some((j) => j.docker !== null) && w.jobs.every((j) => j.notHere === null || j.docker !== null);
/** Why less than all of it runs here. */
export function limitText(w: Workflow): string | null {
  const not = w.jobs.filter((j) => j.notHere !== null);
  if (not.length === 0) return null;
  const why = [...new Set(not.map((j) => j.notHere!))].join(" ");
  return not.length === w.jobs.length ? `${needsDocker(w) ? "Can’t run yet." : "Can’t run here."} ${why}` : `${not.map((j) => j.name).join(", ")} can’t run here. ${why}`;
}

/** The job that is looked at when none was picked: one that failed, else one that runs, else the first. */
export const firstJob = (jobs: readonly FlowJob[]): FlowJob | null => jobs.find((j) => j.state === "failed") ?? jobs.find((j) => j.state === "running") ?? jobs[0] ?? null;
/** Open without a press: what runs, and what went wrong. */
export const isOpenStep = ({ state }: FlowStep): boolean => state === "running" || state === "failed";

/** Puts what came last under its step. In place: a log can have some hundred thousand lines. */
export function addLines(of: Map<number, FlowLine[]>, lines: readonly FlowLine[]): void {
  for (const l of lines) {
    const known = of.get(l.step);
    if (known) known.push(l);
    else of.set(l.step, [l]);
  }
}

export type Shown = { kind: "line"; line: FlowLine; n: number } | { kind: "group"; title: string; n: number; lines: Shown[] };
/** The lines of a step with what the workflow put together put together, numbered as they came. */
export function grouped(lines: readonly FlowLine[]): Shown[] {
  const out: Shown[] = [];
  let into = out;
  lines.forEach((line, i) => {
    if (line.kind === "end") into = out;
    else if (line.kind === "group") {
      const group: Shown = { kind: "group", title: line.text, n: i + 1, lines: [] };
      out.push(group);
      into = group.lines;
    } else into.push({ kind: "line", line, n: i + 1 });
  });
  return out;
}

/** What a chat is asked to do about it. */
export function fixText(run: FlowRun): string {
  const failed = run.jobs.filter((j) => j.state === "failed").map((j) => {
    const steps = j.steps.filter((s) => s.state === "failed").map((s) => s.name);
    return `- ${j.name}${steps.length > 0 ? `: ${steps.join(", ")}` : ""}`;
  });
  return [`The workflow “${run.name}” (${run.file}) failed on the branch ${run.branch}, run ${run.number}.`, ...failed, "", "Look at the result of this run, find the cause and fix it. Then run the workflow again until it passes."].join("\n");
}

export const isGoing = (r: { state: FlowState }): boolean => !isOver(r.state);
export const shortSha = (sha: string): string => sha.slice(0, 7);
