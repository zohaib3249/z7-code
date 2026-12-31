import { parentPort } from "node:worker_threads";
import { endAll, exec } from "./exec.ts";
import type { Ended, Wanted } from "./away.ts";

/** Starts programs for `away.ts`, in a thread of its own. */
parentPort!.on("message", async (m: Wanted | { end: number }) => {
  if ("end" in m) {
    await endAll(m.end);
    return parentPort!.postMessage({ over: true } satisfies Ended);
  }
  parentPort!.postMessage({ id: m.id, result: await exec(m.command, m.args, m.options) } satisfies Ended);
});
