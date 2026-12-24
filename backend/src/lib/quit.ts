/** One Ctrl-C can arrive twice: from the terminal and again from `node --watch` or pnpm. */
const REPEAT_MS = 1_000;

/**
 * Ctrl-C, a plain kill or a closed terminal: close cleanly, then exit. If that takes too long, a later
 * signal exits at once. Our handlers stay on until the end: without one the signal would end Node on
 * the spot, skipping the exit hook that kills Claude's processes (providers/claude/spawn.ts).
 */
export function quitOnSignals(close: () => Promise<void>): void {
  let since: number | undefined;
  const onSignal = () => {
    if (since === undefined) {
      since = Date.now();
      void quit(close);
    } else if (Date.now() - since > REPEAT_MS) {
      console.error("Z7 Code did not wait for a clean close.");
      process.exit(1);
    }
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, onSignal);
}

async function quit(close: () => Promise<void>): Promise<void> {
  // The terminal may be gone; failing to write to it must not cut the closing short.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  try {
    await close();
    process.exit(0);
  } catch (err) {
    console.error("Z7 Code did not close cleanly.", err);
    process.exit(1);
  }
}
