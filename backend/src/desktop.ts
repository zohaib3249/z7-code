import { createInterface } from "node:readline";
import { type FromDesktop, LINE, type ToDesktop } from "../../shared/desktop.ts";
import { system } from "./system/index.ts";

// Taken away at once: nothing the backend starts is to think it was started by the app.
const way = process.env.Z7_DESKTOP === "1" && process.send !== undefined ? "ipc" : process.env.Z7_DESKTOP === "lines" ? "lines" : null;
delete process.env.Z7_DESKTOP;
export const inApp = way !== null;

/** Does nothing when no app is there. */
export const tellDesktop = (message: ToDesktop): Promise<void> =>
  new Promise((done) => {
    if (way === "ipc") process.send!(message, () => done());
    else if (way === "lines") process.stdout.write(`${LINE}${JSON.stringify(message)}\n`, () => done());
    else done();
  });

export function answerDesktop({ atWork }: { atWork: () => number }): void {
  // On Windows a signal to itself would end it on the spot, without closing cleanly.
  const close = () => void (system.setup.signals ? process.kill(process.pid, "SIGTERM") : process.emit("SIGTERM"));
  const hear = (asked: FromDesktop) => {
    if (asked === "atWork?") void tellDesktop({ atWork: atWork() });
    else if (asked === "stop") close();
  };
  // The app may be gone without a word: close as with Ctrl-C.
  if (way === "ipc") process.on("message", hear).once("disconnect", close);
  else if (way === "lines") createInterface({ input: process.stdin }).on("line", (line) => hear(line.trim() as FromDesktop)).once("close", close);
}
