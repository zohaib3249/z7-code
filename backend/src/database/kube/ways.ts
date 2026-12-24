import { connect, type Socket } from "node:net";
import { AppError } from "../../lib/errors.ts";
import { HERE } from "./door.ts";
import { Helper } from "./helper.ts";
import type { Kubectl, Place, Running } from "./kubectl.ts";
import { KubeError, problemOf, slow } from "./problems.ts";

/** A pod that is ready now, looked up anew. */
export type PickPod = (signal?: AbortSignal) => Promise<{ pod: string; port: number }>;
/** Where the helper could run, best first; also looked up anew. */
export type PickAll = (signal?: AbortSignal) => Promise<{ pod: string; container: string }[]>;

export interface Way {
  start(signal?: AbortSignal): Promise<void>;
  lead(theirs: Socket, mine: Socket): Promise<void>;
  close(): Promise<void>;
}

const FORWARD_MS = 20_000;
/** Until a new pod is ready. */
const TRIES_MS = [300, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000];
/** This pod is no use any more, even when kubectl goes on. A port where nothing answers is another matter. */
const POD_GONE = /lost connection to pod|container not running|is not running|not ?found|sandbox|network namespace/i;

type AtTheEnd = Pick<Helper, "key" | "watch">;

/** The database runs in the pod: kubectl opens a port to it, and is started again when the pod is replaced. */
export class Forward implements Way {
  private readonly kubectl: Kubectl;
  private readonly place: Place;
  private readonly pick: PickPod;
  private readonly onLost: (why: AppError) => void;
  /** What a connection of its own failed with, after it was made. */
  private readonly onProblem: (why: KubeError) => void;
  /** What every connection begins with, and what the other end says about one that failed. */
  private readonly helper: AtTheEnd | null;
  private readonly over = new AbortController();
  private current: Promise<{ running: Running; port: number }> | null = null;
  private running: Running | null = null;

  constructor(kubectl: Kubectl, place: Place, pick: PickPod, onLost: (why: AppError) => void, onProblem: (why: KubeError) => void = () => {}, helper: AtTheEnd | null = null) {
    this.kubectl = kubectl;
    this.place = place;
    this.pick = pick;
    this.onLost = onLost;
    this.onProblem = onProblem;
    this.helper = helper;
  }

  async start(signal?: AbortSignal): Promise<void> {
    this.current = this.open(signal);
    await this.current;
  }

  async lead(theirs: Socket, mine: Socket): Promise<void> {
    const { running, port } = await this.current!;
    const up = connect({ port, host: HERE, noDelay: true });
    const before = running.said.length;
    const failed = this.helper?.watch();
    await new Promise<void>((resolve, reject) => {
      up.once("connect", resolve);
      up.once("error", () => reject(new KubeError("gone", "The way to the pod was just closed, maybe because the pod was replaced. Connect again.")));
    });
    up.on("error", () => {});
    if (this.helper) up.write(this.helper.key);
    theirs.pipe(up);
    up.pipe(theirs, { end: false });
    theirs.once("close", () => up.destroy());
    up.once("close", () => {
      if (up.bytesRead > 0) return void theirs.end();
      // kubectl takes every connection and only then sees that nothing answers in the pod. It says so a moment later.
      setTimeout(() => {
        const said = running.said.slice(before);
        const own = failed?.() ?? null;
        if (said === "" && own === null) return void theirs.end();
        const why = own ?? (/refused/i.test(said) && this.helper ? new KubeError("gone", "The helper in the pod just ended. Connect again.") : /refused/i.test(said) ? new KubeError("port", "Nothing answers on this port in the pod. Check the port, and that the database runs in this pod.") : problemOf(said, this.place));
        if (own === null && this.helper) this.renew();
        this.onProblem(why);
        mine.destroy(why);
      }, 150);
    });
  }

  async close(): Promise<void> {
    this.over.abort();
    this.running?.kill("SIGTERM");
    await Promise.all([this.running?.end(), this.current?.catch(() => {})]);
    await this.running?.end();
  }

  /** The other end is gone: from the start, with a pod that is there now. */
  renew(): void {
    this.running?.kill("SIGTERM");
  }

  private async open(signal?: AbortSignal): Promise<{ running: Running; port: number }> {
    const { pod, port } = await this.pick(signal);
    const running = await this.kubectl.start(["port-forward", "--address=127.0.0.1", `pod/${pod}`, `:${port}`], this.place);
    this.running = running;
    const stop = () => running.kill("SIGTERM");
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted || this.over.signal.aborted) stop();
    try {
      const local = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(slow(this.place.context)), FORWARD_MS);
        let out = "";
        // Read on to the end, or kubectl would stop at a full pipe.
        running.child.stdout!.setEncoding("utf8").on("data", (text: string) => {
          out = (out + text).slice(-1_000);
          const found = /Forwarding from 127\.0\.0\.1:(\d+) ->/.exec(out);
          if (found) resolve((clearTimeout(timer), Number(found[1])));
        });
        void running.gone.then(() => reject((clearTimeout(timer), running.problem(this.place))));
      });
      running.child.stderr!.on("data", (text: string) => {
        if (POD_GONE.test(text) && !/refused/i.test(text)) running.kill("SIGTERM");
      });
      void running.gone.then(() => {
        if (!this.over.signal.aborted) this.reopen();
      });
      return { running, port: local };
    } catch (err) {
      running.kill("SIGKILL");
      throw err;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  private reopen(): void {
    const again = async () => {
      let last: unknown;
      for (const ms of TRIES_MS) {
        await new Promise((r) => {
          const timer = setTimeout(r, ms);
          this.over.signal.addEventListener("abort", () => r(clearTimeout(timer)), { once: true });
        });
        if (this.over.signal.aborted) break;
        try {
          return await this.open(this.over.signal);
        } catch (err) {
          last = err;
          // Waiting changes nothing about these.
          if (err instanceof KubeError && ["signin", "denied", "context", "helper", "missing"].includes(err.why)) break;
        }
      }
      throw last ?? new KubeError("stopped", "This connection was closed.");
    };
    this.current = again();
    this.current.catch((err: unknown) => {
      if (!this.over.signal.aborted) this.onLost(err instanceof AppError ? err : new AppError("internal", "The way to the pod was closed. Connect again."));
    });
  }
}

/**
 * The database is somewhere only the pod can reach: our helper runs in the pod, and one port is forwarded to it. All
 * connections go that way. When either end of it goes, both start again in a pod that is there now.
 */
export class Helped implements Way {
  private readonly helper: Helper;
  private readonly forward: Forward;

  constructor(kubectl: Kubectl, place: Place, pick: PickAll, to: { host: string; port: number }, onLost: (why: AppError) => void, onProblem: (why: KubeError) => void, onHelper: (at: { pod: string; container: string }) => void = () => {}) {
    this.helper = new Helper(kubectl, place, to);
    const pickPod = async (signal?: AbortSignal) => {
      const { pod, container, port, gone } = await this.helper.start(await pick(signal), signal);
      onHelper({ pod, container });
      void gone.then(() => this.forward.renew());
      return { pod, port };
    };
    this.forward = new Forward(kubectl, place, pickPod, onLost, onProblem, this.helper);
  }

  start(signal?: AbortSignal): Promise<void> {
    return this.forward.start(signal);
  }
  lead(theirs: Socket, mine: Socket): Promise<void> {
    return this.forward.lead(theirs, mine);
  }
  async close(): Promise<void> {
    await Promise.all([this.helper.close(), this.forward.close()]);
  }
}
