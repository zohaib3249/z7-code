import { randomBytes } from "node:crypto";
import { ALONE, codeFor, FAILED, type Language, NONE, PORT, STARTING, startingAlone, TOOL } from "./helperCode.ts";
import type { Kubectl, Place, Running } from "./kubectl.ts";
import { KubeError, problemOf } from "./problems.ts";

const NOTHING_FITS = "The app reaches this database with a small helper in the pod. It needs Python or Node, and no container of this pod has one of them. In this connection, choose another deployment or pod that uses the same database and has Python or Node.";
/** It can't run in this container. */
class ToolFailed extends Error {}

/** Longer than the 15 seconds the helper itself waits for the database. */
const START_MS = 30_000;
const BEAT_MS = 10_000;
/** Without a sign of life from here for this long, the helper ends. */
const ALONE_S = 40;

/** Why it could not reach the database. Its own words stay here: they can hold an address. */
function networkProblem(said: string): KubeError | null {
  if (/refused/i.test(said)) return new KubeError("database", "The pod reaches the database server, but nothing answers there on this port. Check the port, and that the database is running.");
  if (/timed? ?out|unreachable|no route|EHOSTUNREACH/i.test(said)) return new KubeError("database", "The pod gets no answer from the database server. Check the host and port. If they are right, the database does not let this pod in: ask the person who runs it.");
  if (/gaierror|ENOTFOUND|EAI_AGAIN|resolve|name or service|nodename nor servname|bad address|unknown host|name resolution|not known/i.test(said)) return new KubeError("database", "The pod does not find the database server by its name. Check the host in this connection.");
  return null;
}

export interface Helped {
  pod: string;
  container: string;
  port: number;
  gone: Promise<void>;
}

/** Runs our helper in a pod (see `helperCode.ts`), one at a time. */
export class Helper {
  /** Whoever connects to it has to begin with this. */
  readonly key = randomBytes(24).toString("hex");
  private readonly kubectl: Kubectl;
  private readonly place: Place;
  private readonly to: { host: string; port: number };
  private readonly aloneS: number;
  private readonly beatMs: number;
  private running: Running | null = null;
  private beat: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(kubectl: Kubectl, place: Place, to: { host: string; port: number }, { aloneS = ALONE_S, beatMs = BEAT_MS }: { aloneS?: number; beatMs?: number } = {}) {
    this.kubectl = kubectl;
    this.place = place;
    this.to = to;
    this.aloneS = aloneS;
    this.beatMs = beatMs;
  }

  /** In the first of these places that has a program for it. The one before is ended. */
  async start(places: readonly { pod: string; container: string }[], signal?: AbortSignal): Promise<Helped> {
    await this.end();
    let gone: KubeError | null = null;
    for (const at of places) {
      try {
        const found = await this.startIn(at, signal);
        if (found !== null) return found;
      } catch (err) {
        // This pod just went away; the next one may do.
        if (!(err instanceof KubeError && err.why === "gone")) throw err;
        gone = err;
      }
    }
    throw gone ?? new KubeError("program", NOTHING_FITS);
  }

  /** What it said from now on about a connection to the database that it could not make. */
  watch(): () => KubeError | null {
    const running = this.running;
    const before = running?.said.length ?? 0;
    return () => {
      const said = running?.said.slice(before) ?? "";
      return said.includes(FAILED) ? networkProblem(said) : null;
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.end();
  }

  private async end(): Promise<void> {
    clearInterval(this.beat);
    const { running } = this;
    this.running = null;
    await running?.end();
  }

  /** Null = nothing in this container can run it. */
  private async startIn({ pod, container }: { pod: string; container: string }, signal?: AbortSignal): Promise<Helped | null> {
    try {
      return await this.run(pod, container, STARTING, null, signal);
    } catch (err) {
      if (err instanceof ToolFailed) return null;
      if (!(err instanceof KubeError && err.why === "program")) throw err;
    }
    // No shell. One of these may be there all the same.
    for (const [program, language] of ALONE) {
      try {
        return await this.run(pod, container, startingAlone(program, language), language, signal);
      } catch (err) {
        if (!(err instanceof ToolFailed) && !(err instanceof KubeError && err.why === "program")) throw err;
      }
    }
    return null;
  }

  private async run(pod: string, container: string, command: string[], known: Language | null, signal?: AbortSignal): Promise<Helped> {
    const running = await this.kubectl.start(["exec", "--stdin", pod, `--container=${container}`, "--", ...command], this.place);
    this.running = running;
    const { stdin, stdout } = running.child;
    const stop = () => void running.end();
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted || this.closed) stop();
    const begin = (tool: Language) => stdin!.write(`${codeFor(tool)}${this.to.host} ${this.to.port} ${this.key} ${this.aloneS}\n`);
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let out = "";
        let told = known !== null;
        const timer = setTimeout(() => reject(networkProblem("timed out")!), START_MS);
        // Read on to the end, or it would stop at a full pipe.
        stdout!.setEncoding("utf8").on("data", (text: string) => {
          out = (out + text).slice(-1_000);
          const tool = new RegExp(`${TOOL}(python|node)\\n`).exec(out)?.[1];
          if (!told && tool !== undefined) {
            told = true;
            begin(tool as Language);
          }
          const found = new RegExp(`${PORT}(\\d+)\\n`).exec(out);
          if (found) resolve((clearTimeout(timer), Number(found[1])));
        });
        void running.gone.then(() => {
          clearTimeout(timer);
          if (running.said.includes(FAILED)) return reject(networkProblem(running.said) ?? new ToolFailed("helper"));
          if (out.includes(NONE)) return reject(new ToolFailed("none"));
          const why = running.missing ? running.problem(this.place) : problemOf(running.said, this.place);
          reject(["gone", "denied", "signin", "unreachable", "helper", "context", "missing", "program"].includes(why.why) ? why : new ToolFailed("helper"));
        });
        if (known !== null) begin(known);
      });
      let last = Date.now();
      this.beat = setInterval(() => {
        // This computer slept: the helper has ended by now, and `kubectl` may not know.
        if (Date.now() - last > this.aloneS * 1_000) return void running.end();
        last = Date.now();
        stdin!.write("\n");
      }, this.beatMs).unref();
      return { pod, container, port, gone: running.gone };
    } catch (err) {
      if (this.running === running) this.running = null;
      void running.end();
      throw err;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }
}
