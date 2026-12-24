import type { ChildProcess } from "node:child_process";

/** Cursor tells its limits only on its own screen, so it gets one: 120 letters wide, as names are cut on a small one. */
export const onScreen = (command: string) => ({
  command: "/bin/sh",
  // `cat`, because `script` takes a pipe and Node gives it a socket.
  args: ["-c", `cat | /usr/bin/script -q /dev/null /bin/sh -c 'stty cols 120 rows 45; exec "$0"' "$0"`, command],
});

/** Colours and moves of the cursor taken out. */
// eslint-disable-next-line no-control-regex
const plain = (said: string) => said.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b.|\r/g, "");

/**
 * Types `/usage` and gives what the screen says then. Return is only pressed when its own list offers that command:
 * else the word would go to a model as a message.
 */
export function askOnScreen(child: ChildProcess, ends: Promise<void>, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = "";
    let from = 0;
    let step: "start" | "typed" | "asked" = "start";
    const type = (keys: string) => {
      from = raw.length;
      child.stdin!.write(keys);
    };
    let again: NodeJS.Timeout | undefined;
    const stop = setTimeout(() => done(() => reject(new Error(`no answer in time (${step}): ${plain(raw).slice(-300)}`))), timeoutMs);
    const done = (how: () => void) => {
      clearTimeout(stop);
      clearInterval(again);
      child.stdout!.off("data", hear);
      how();
    };
    const hear = (d: Buffer) => {
      raw = (raw + d.toString()).slice(0, 1_000_000);
      const said = plain(raw.slice(from));
      if (/not logged in|press any key to (log|sign) in/i.test(said)) return done(() => resolve(said));
      if (step === "start") {
        // The folder is the app's own and empty.
        if (/\[a\] Trust this workspace/.test(said)) return type("a");
        if (/→ \S.*anything/.test(said)) {
          step = "typed";
          // While it still loads it drops what is typed. Ctrl-U empties the line first; it only knows that key when it comes alone.
          again = setInterval(() => {
            type("\x15");
            setTimeout(() => step === "typed" && type("/usage"), 300);
          }, 2_500);
        }
      } else if (step === "typed") {
        if (/→ \/usage\s+Show plan/.test(said)) {
          step = "asked";
          clearInterval(again);
          type("\r");
        }
      } else if (/Esc to close|not available|Failed to load/i.test(said)) done(() => resolve(said));
    };
    child.stdin!.on("error", () => {});
    child.stdout!.on("data", hear);
    void ends.then(() => done(() => reject(new Error(`it ended (${step}): ${plain(raw).slice(-300)}`))));
  });
}
