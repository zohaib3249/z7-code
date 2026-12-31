import { Worker } from "node:worker_threads";
import { exec, type ExecOptions, type ExecResult } from "./exec.ts";

// To start a program takes some milliseconds in which a thread does nothing else. With several agents at work there are a
// hundred in a second, so the short ones are started in a thread beside the one that answers the user.

export type AwayOptions = Omit<ExecOptions, "signal" | "onStderr">;
export interface Wanted {
  id: number;
  command: string;
  args: readonly string[];
  options: AwayOptions;
}
export type Ended = { id: number; result: ExecResult } | { over: true };

let helper: Worker | null = null;
let next = 0;
/** What is not answered yet, and how it is asked here instead. */
const open = new Map<number, { done: (r: ExecResult) => void; here: () => void }>();
let closing: (() => void) | null = null;
let closed = false;

/** As `exec`, without holding up anything here. */
export function execAway(command: string, args: readonly string[], options: AwayOptions): Promise<ExecResult> {
  if (closed) return exec(command, args, options);
  return new Promise((done) => {
    const id = ++next;
    const to = (helper ??= start());
    open.set(id, { done, here: () => void exec(command, args, options).then(done) });
    // Only while something is asked does it keep the app alive.
    to.ref();
    to.postMessage({ id, command, args, options } satisfies Wanted);
  });
}

function start(): Worker {
  const worker = new Worker(new URL("./helper.ts", import.meta.url));
  worker.on("message", (m: Ended) => {
    if ("over" in m) return closing?.();
    const one = open.get(m.id);
    open.delete(m.id);
    if (open.size === 0) worker.unref();
    one?.done(m.result);
  });
  const lost = (why: unknown) => {
    if (helper !== worker) return;
    console.error("the helper for programs ended", why);
    helper = null;
    closing?.();
    // These only look, or can be done twice: nobody waits for good.
    const left = [...open.values()];
    open.clear();
    for (const one of left) one.here();
  };
  worker.on("error", lost);
  worker.on("exit", lost);
  return worker;
}

/** The app closes: what still runs there ends too. */
export async function endAway(waitMs = 1000): Promise<void> {
  closed = true;
  const worker = helper;
  if (worker === null) return;
  await new Promise<void>((over) => {
    closing = over;
    worker.postMessage({ end: waitMs });
    setTimeout(over, waitMs + 1000).unref();
  });
  helper = null;
  await worker.terminate();
}
