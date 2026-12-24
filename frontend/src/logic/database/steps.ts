import type { DbConnection, DbStep } from "../../../../shared/database.ts";

/** While it is at it, and once it is done. */
const STEPS: Record<DbStep["id"], [now: string, done: string]> = {
  cluster: ["Sign in to the cluster", "Signed in to the cluster"],
  pod: ["Find the pod", "Pod found"],
  values: ["Read the values", "Values read"],
  helper: ["Start the helper in the pod", "Helper started in the pod"],
  port: ["Open the port on this computer", "Port open on this computer"],
  login: ["Sign in to the database", "Signed in to the database"],
};
export const stepText = ({ id, state }: DbStep): string => STEPS[id][state === "done" ? 1 : 0];
export const portAddress = (port: number): string => `127.0.0.1:${port}`;

/** What there is to say about it in one line of the settings. Null = nothing. */
export function lastFailure({ failed, state }: Pick<DbConnection, "failed" | "state">): string | null {
  if (failed === null || state === "on" || state === "connecting") return null;
  return `The last time it stopped at “${failed.step === null ? "Connect" : STEPS[failed.step][0]}”. ${failed.message}`;
}
/** What is wrong, or what it is at, in one line under its name in the tree. Null = nothing to tell. */
export function stateLine({ state, steps, problem, failed }: DbConnection): { text: string; bad: boolean } | null {
  if (state === "connecting") {
    const now = steps?.find((s) => s.state === "now");
    return { text: now ? `${stepText(now)}…` : "Waiting for an answer…", bad: false };
  }
  const text = state === "failed" ? (problem ?? failed?.message) : state === "off" ? failed?.message : null;
  return text ? { text, bad: true } : null;
}
export const stateWord = ({ state, failed }: DbConnection): string => (state === "on" ? "Connected" : state === "connecting" ? "Connecting…" : state === "failed" || failed ? "Could not connect" : "Not connected");
