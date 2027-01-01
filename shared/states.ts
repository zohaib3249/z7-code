// The word for each state, one for all pages: of a chat, of an agent, of an automation, of a pull request.
import { agentsText } from "./agentNames.ts";
import type { PullSummary } from "../backend/src/github/pullTypes.ts";

export const STATE = { waiting: "Waiting", working: "Working", needs: "Needs you", finished: "Finished", failed: "Failed", stopped: "Stopped" } as const;

/** Before the words of a command an agent waits for; all others it waits for are agents. */
export const COMMAND_MARK = "$ ";
/** "an agent", "2 agents", "a command" */
export function waitedText(waitsFor: readonly string[], one?: string): string {
  const agents = waitsFor.filter((w) => !w.startsWith(COMMAND_MARK));
  if (agents.length > 0) return agents.length === 1 && one !== undefined ? one : agentsText(agents);
  return waitsFor.length === 1 ? "a command" : `${waitsFor.length} commands`;
}
/** What an agent does while its answer runs. `waitsFor` = it only waits for the agents and commands it started. */
export const atWork = (who: string, waitsFor: readonly string[] | undefined): string => (waitsFor?.length ? `${who} is waiting for ${waitedText(waitsFor)}` : `${who} is working`);

export type PullTone = "good" | "ask" | "bad" | "busy" | "quiet";
/** How a pull request stands. Nothing else decides what it is called or whether it is ready. */
export function pullState(p: Pick<PullSummary, "state" | "draft" | "mergeable" | "checks" | "review">): { words: string; tone: PullTone } {
  if (p.state === "merged") return { words: "Merged", tone: "good" };
  if (p.state === "closed") return { words: "Closed", tone: "bad" };
  if (p.draft) return { words: "Draft", tone: "quiet" };
  if (p.mergeable === "conflict") return { words: "Conflict", tone: "bad" };
  if (p.checks === "failed") return { words: "Check failed", tone: "bad" };
  if (p.review === "changes") return { words: "Changes asked", tone: "ask" };
  if (p.checks === "running") return { words: "Checks running", tone: "busy" };
  if (p.review === "needed") return { words: "Needs a review", tone: "ask" };
  return p.mergeable === "yes" ? { words: "Ready to merge", tone: "good" } : { words: "Open", tone: "busy" };
}
export const isReady = (p: Parameters<typeof pullState>[0]): boolean => pullState(p).words === "Ready to merge";
