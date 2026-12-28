/** What the Mac app (desktop/src/main.ts) and the backend it starts tell each other. */
export type ToDesktop = { ready: number } | { problem: string } | { atWork: number };
export type FromDesktop = "atWork?";

// Taken away at once: nothing the backend starts is to think it was started by the app.
export const inApp = process.env.Z7_DESKTOP === "1" && process.send !== undefined;
delete process.env.Z7_DESKTOP;

/** Does nothing when no app is there. */
export const tellDesktop = (message: ToDesktop): Promise<void> => new Promise((done) => (inApp ? process.send!(message, () => done()) : done()));

export function answerDesktop({ atWork }: { atWork: () => number }): void {
  if (!inApp) return;
  process.on("message", (asked: FromDesktop) => {
    if (asked === "atWork?") void tellDesktop({ atWork: atWork() });
  });
  // The app is gone without a word: close as with Ctrl-C.
  process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
}
