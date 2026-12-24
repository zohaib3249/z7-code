import type { DoStep, DoView } from "../../../shared/protocol.ts";

/** Above the card. One step says itself what it does. */
export function doTitle({ state, steps }: Pick<DoView, "state" | "steps">): string {
  if (steps.length === 1) return steps[0]!.words;
  const done = steps.filter((s) => s.state === "done").length;
  switch (state) {
    case "asked":
      return `Do these ${steps.length} things, one after the other?`;
    case "running":
      return `${done} of ${steps.length} done`;
    case "done":
      return `All ${steps.length} done`;
    case "failed":
      return done === 0 ? "Nothing was done" : `${done} of ${steps.length} done, then it stopped`;
    default:
      return `${steps.length} things that were not done`;
  }
}
export const yesText = (steps: readonly DoStep[]) => (steps.length === 1 ? steps[0]!.yes : `Do all ${steps.length}`);

/** Under a card that is over, or null. */
export function endText({ state, note, steps }: Pick<DoView, "state" | "note" | "steps">): string | null {
  switch (state) {
    case "refused":
      return "You said no. Nothing was done.";
    case "gone":
      return `${note ?? "Nobody needs this any more."} Nothing was done.`;
    case "failed":
      return steps.some((s) => s.state === "skipped") && steps.some((s) => s.state === "done") ? "What is done stays done. The rest was not tried." : null;
    default:
      return null;
  }
}
export const STEP: Record<DoStep["state"], string> = { next: "To do", now: "Now", done: "Done", failed: "Did not work", skipped: "Not done" };
