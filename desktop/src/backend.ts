import { type ChildProcess, spawn } from "node:child_process";
import { app } from "electron";
import { closeSync, existsSync, openSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { FromDesktop, ToDesktop } from "../../backend/src/desktop.ts";

/** What stands in the app beside Electron, laid out like the repo. See build.ts. */
export const INSIDE = join(process.resourcesPath, "z7");
const NODE = join(process.resourcesPath, "node");

/** What it was built with (`--data`, `--port`), so an app can open chats that are in another folder. In the app, where no agent can write. */
export function given(): NodeJS.ProcessEnv {
  const file = join(process.resourcesPath, "given.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as NodeJS.ProcessEnv) : {};
}

/** How long it may take to end what agents run, and to write down what they did. */
const CLOSE_MS = 20_000;

/** The same backend `pnpm start` runs, in a Node of its own. */
export class Backend {
  private child: ChildProcess | undefined;
  private closing = false;
  private ready = false;
  /** It ended and nobody asked it to. */
  onGone: () => void = () => {};

  /** Gives its port. Throws with words for the user. */
  async start(env: NodeJS.ProcessEnv, dataDir: string): Promise<number> {
    const log = join(dataDir, "app.log");
    if (existsSync(log)) renameSync(log, `${log}.old`);
    const file = openSync(log, "w", 0o600);
    const child = spawn(NODE, [join(INSIDE, "backend/src/index.ts")], {
      cwd: join(INSIDE, "backend"),
      env: { ...env, Z7_DESKTOP: "1", Z7_VERSION: app.getVersion(), Z7_PAGE: join(INSIDE, "frontend/dist") },
      stdio: ["ignore", file, file, "ipc"],
    });
    closeSync(file);
    this.child = child;
    this.closing = this.ready = false;
    const port = await new Promise<number>((ready, no) => {
      child.on("message", (m: ToDesktop) => ("ready" in m ? ready(m.ready) : "problem" in m ? no(new Error(m.problem)) : undefined));
      child.once("error", () => no(new Error("A part of the app is missing. Build it again.")));
      child.once("exit", () => no(new Error(`It ended while starting. What it said is in ${log}.`)));
    });
    this.ready = true;
    const gone = () => {
      if (!this.closing) this.onGone();
    };
    if (child.exitCode !== null || child.signalCode !== null) gone();
    else child.once("exit", gone);
    return port;
  }

  /** In how many chats an agent is at work; null = it doesn't say. */
  atWork(): Promise<number | null> {
    const child = this.child;
    if (!child?.connected || !this.ready) return Promise.resolve(0);
    return new Promise((done) => {
      const end = (n: number | null) => {
        clearTimeout(timer);
        child.off("message", hear);
        done(n);
      };
      const hear = (m: ToDesktop) => "atWork" in m && end(m.atWork);
      const timer = setTimeout(() => end(null), 3000);
      child.on("message", hear);
      child.send("atWork?" satisfies FromDesktop, (err) => err && end(0));
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.closing = true;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise<true>((done) => child.once("exit", () => done(true)));
    const within = (ms: number) => Promise.race([gone, new Promise<false>((r) => setTimeout(() => r(false), ms))]);
    child.kill("SIGTERM");
    if (await within(CLOSE_MS)) return;
    // The second time it does not wait, but still ends what it started (backend/src/lib/quit.ts).
    child.kill("SIGTERM");
    if (await within(5000)) return;
    child.kill("SIGKILL");
    await gone;
  }
}
